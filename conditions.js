/**
 * Conditions capture.
 *
 * The important property here: tide and light require NO NETWORK. Tide comes
 * from a bundled LINZ CSV plus arithmetic; light comes from astronomy. Both are
 * exact and offline.
 *
 * That means every session logged from day one carries real tidal state and
 * real light state, even in a dead spot at Miners Head with no reception. Only
 * weather is missing, and weather backfills cleanly later because every
 * snapshot records its own `source`.
 *
 * The practical consequence is that logging can start now and lose nothing.
 */

import { deriveSecondaryExtremes } from './lib/almanac.js';
import { lightFeaturesAt } from './lib/astro.js';
import { tideFeaturesAt } from './lib/features.js';
import { parseLinzTideCsv } from './lib/parseLinz.js';
import {
  KOROTITI_BAY,
  MARSDEN_POINT,
  NAGLE_COVE,
  timingUncertaintyMin,
} from './lib/ports.js';

const SITES = {
  medlands: {
    id: 'medlands',
    name: 'Medlands Beach',
    lat: -36.2667,
    lon: 175.4833,
    port: KOROTITI_BAY,
  },
  'blind-bay': {
    id: 'blind-bay',
    name: 'Blind Bay',
    lat: -36.19,
    lon: 175.36,
    port: NAGLE_COVE,
  },
};

export const LAUNCH_SITES = Object.values(SITES);

let standardExtremes = null;
const derivedCache = new Map();

/** Load and parse the bundled LINZ standard port predictions once. */
export async function initTide() {
  if (standardExtremes) return;
  const res = await fetch('./data/marsden-point-2026.csv');
  if (!res.ok) throw new Error('Could not load bundled tide data');
  standardExtremes = parseLinzTideCsv(await res.text()).extremes;
}

function extremesFor(port) {
  if (!derivedCache.has(port.id)) {
    derivedCache.set(
      port.id,
      deriveSecondaryExtremes(standardExtremes, MARSDEN_POINT, port),
    );
  }
  return derivedCache.get(port.id);
}

export function siteById(id) {
  return SITES[id] ?? SITES.medlands;
}

/**
 * Build a conditions snapshot for a moment at a site.
 *
 * Marked `source: 'live'` because tide and light are resolved at the time of
 * capture from exact data. Weather fields are left undefined and listed in
 * `missing`, so a later backfill pass knows exactly what to fill and the
 * learning layer knows these were never observed.
 */
export function captureConditions(siteId, time = Date.now()) {
  const site = siteById(siteId);
  const snapshot = { capturedAt: Date.now(), source: 'live', missing: [] };

  try {
    const tf = tideFeaturesAt(extremesFor(site.port), site.port, time);
    snapshot.tideHeightM = round(tf.height, 2);
    snapshot.tidalMovement = round(tf.rateNormalised, 3);
    snapshot.tidalDirection = tf.direction;
    snapshot.springNeapIndex = round(tf.springNeapIndex, 3);
    snapshot.hoursFromHW = round(tf.hoursFromHW, 2);
    snapshot.tideTimingUncertaintyMin = timingUncertaintyMin(site.port);
  } catch {
    snapshot.missing.push('tide');
  }

  try {
    const lf = lightFeaturesAt(time, site.lat, site.lon);
    snapshot.sunAltitudeDeg = round(lf.sunAltitude, 2);
    snapshot.lowLightScore = round(lf.lowLightScore, 3);
    snapshot.moonFraction = round(lf.moonFraction, 3);
    snapshot.moonUp = lf.moonUp;
  } catch {
    snapshot.missing.push('light');
  }

  // Weather is not available offline and is deliberately not guessed.
  snapshot.missing.push(
    'sstC',
    'windSpeedKt',
    'windFromDeg',
    'swellHeightM',
    'pressureHpa',
  );

  return snapshot;
}

/** Short human-readable line for the live readout. */
export function describeConditions(s) {
  const bits = [];
  if (s.tideHeightM !== undefined) {
    bits.push(
      `${s.tideHeightM.toFixed(2)}m ${s.tidalDirection} · flow ${Math.round(
        (s.tidalMovement ?? 0) * 100,
      )}%`,
    );
  }
  if (s.sunAltitudeDeg !== undefined) {
    bits.push(`sun ${s.sunAltitudeDeg.toFixed(0)}°`);
  }
  if (s.lowLightScore !== undefined) {
    bits.push(`light window ${Math.round(s.lowLightScore * 100)}%`);
  }
  return bits.join('  ·  ');
}

const round = (x, n) => (typeof x === 'number' ? Number(x.toFixed(n)) : x);

/** Best-effort GPS. Never blocks logging — a catch without a fix still counts. */
export function currentPosition(timeoutMs = 8000) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(undefined);
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({
          lat: p.coords.latitude,
          lon: p.coords.longitude,
          accuracyM: p.coords.accuracy,
          precision: 'exact',
        }),
      () => resolve(undefined),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30_000 },
    );
  });
}
