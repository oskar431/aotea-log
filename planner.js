/**
 * The planner — the part that answers "where do I go and when".
 *
 * Assembles a MomentContext for any instant by combining three layers:
 *   tide     — exact, offline, from bundled LINZ data
 *   light    — exact, offline, computed astronomy
 *   weather  — Open-Meteo, cached, may be absent
 *
 * Then runs the scoring engine over every spot and species, and scans forward
 * to find the windows worth getting up for.
 *
 * A window is a run of consecutive half-hours where the same species and spot
 * stays near its own local peak. That is deliberately relative: the question
 * is "when today is best", not "is today good in absolute terms", because the
 * absolute scale is not yet calibrated against a real distribution of days.
 */

import { deriveSecondaryExtremes } from './lib/almanac.js';
import { lightFeaturesAt } from './lib/astro.js';
import { tideFeaturesAt } from './lib/features.js';
import { parseLinzTideCsv } from './lib/parseLinz.js';
import { KOROTITI_BAY, MARSDEN_POINT, NAGLE_COVE } from './lib/ports.js';
import { assess, rankOptions } from './lib/scoring.js';
import { ALL_SPECIES } from './lib/species.js';
import { pressureTrend, weatherAt } from './weather.js';

let standard = null;
const derived = new Map();

export async function initTide() {
  if (standard) return;
  const res = await fetch('./data/marsden-point-2026.csv');
  if (!res.ok) throw new Error('bundled tide data missing');
  standard = parseLinzTideCsv(await res.text()).extremes;
}

/** East and south of the island reference Korotiti Bay; west references Nagle Cove. */
export function portForCoast(coast) {
  return coast === 'west' ? NAGLE_COVE : KOROTITI_BAY;
}

function extremesFor(port) {
  if (!derived.has(port.id)) {
    derived.set(port.id, deriveSecondaryExtremes(standard, MARSDEN_POINT, port));
  }
  return derived.get(port.id);
}

export function tideAt(coast, time) {
  const port = portForCoast(coast);
  try {
    return { port, features: tideFeaturesAt(extremesFor(port), port, time) };
  } catch {
    return { port, features: null };
  }
}

/**
 * Build the context the scoring engine consumes.
 *
 * Missing weather is left undefined rather than guessed. The engine treats an
 * absent input as neutral and reports it in `missingInputs`, so the UI can say
 * what it did not know instead of quietly pretending it did.
 */
export function momentFor(spot, time, wxRows) {
  const { features: tf } = tideAt(spot.coast, time);
  const lf = lightFeaturesAt(time, spot.lat, spot.lon);
  const w = weatherAt(wxRows, time);

  const moment = {
    time,
    month: new Date(time).getMonth() + 1,
    tidalMovement: tf ? tf.rateNormalised : 0.5,
    springNeapIndex: tf ? tf.springNeapIndex : 0.5,
    lowLight: lf.lowLightScore,
  };

  if (w) {
    if (w.sstC !== undefined) moment.sstC = w.sstC;
    if (w.windSpeedKt !== undefined) moment.windSpeedKt = w.windSpeedKt;
    if (w.swellHeightM !== undefined) moment.windSeaM = w.swellHeightM;
    const pt = pressureTrend(wxRows, time);
    if (pt !== undefined) moment.pressureTrend = pt;
    // Drift control degrades with wind over deep water.
    if (w.windSpeedKt !== undefined) {
      moment.driftControl = Math.max(0, Math.min(1, 1 - (w.windSpeedKt - 5) / 25));
    }
  }

  return { moment, tide: tf, light: lf, weather: w };
}

/** Rank species and spots for one mode at one instant. */
export function planAt(spots, time, wxRows, mode) {
  const results = [];
  for (const spot of spots) {
    const { moment } = momentFor(spot, time, wxRows);
    for (const profile of ALL_SPECIES) {
      if (profile.mode !== mode) continue;
      const a = assess(profile, spot, moment);
      if (!a.gatedBy.length) results.push({ ...a, spot, time });
    }
  }
  return results.sort((a, b) => b.score - a.score);
}

/**
 * Scan forward and find the runs worth fishing.
 *
 * Samples every 30 minutes, keeps the best species/spot pairing at each step,
 * then groups consecutive steps that share a winner and sit within 85% of the
 * best score found in the scan.
 */
export function findWindows(spots, fromTime, hours, wxRows, mode, stepMin = 30) {
  const step = stepMin * 60_000;
  const samples = [];

  for (let t = fromTime; t <= fromTime + hours * 3_600_000; t += step) {
    const top = planAt(spots, t, wxRows, mode)[0];
    if (top) samples.push({ t, top });
  }
  if (!samples.length) return [];

  const peak = Math.max(...samples.map((s) => s.top.score));
  const cutoff = peak * 0.85;

  const windows = [];
  let cur = null;
  for (const s of samples) {
    const good = s.top.score >= cutoff;
    const sameKey = cur && cur.speciesId === s.top.speciesId && cur.spotId === s.top.spot.id;
    if (good && sameKey) {
      cur.end = s.t + step;
      if (s.top.score > cur.score) {
        cur.score = s.top.score;
        cur.best = s.top;
      }
    } else if (good) {
      if (cur) windows.push(cur);
      cur = {
        start: s.t,
        end: s.t + step,
        speciesId: s.top.speciesId,
        speciesName: s.top.speciesName,
        spotId: s.top.spot.id,
        spotName: s.top.spot.name,
        spot: s.top.spot,
        score: s.top.score,
        best: s.top,
      };
    } else if (cur) {
      windows.push(cur);
      cur = null;
    }
  }
  if (cur) windows.push(cur);

  // Drop anything under an hour — not worth launching for.
  return windows
    .filter((w) => w.end - w.start >= 3_600_000)
    .sort((a, b) => b.score - a.score);
}

/** Spots reachable given a coast preference — used to filter by launch site. */
export function spotsForSite(spots, siteId) {
  if (siteId === 'blind-bay') return spots.filter((s) => s.coast !== 'east' || s.depthM > 100);
  return spots;
}
