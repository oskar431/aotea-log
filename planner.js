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

/**
 * Calendar month in New Zealand, 1-12.
 *
 * Species seasonality is keyed on this. Reading it from the device's own
 * calendar puts the whole seasonal model a day out whenever the phone is on a
 * different date to Aotea — which, at UTC+12/13, is most of the day for
 * anywhere in the Americas or Europe. It only bites at a month boundary, and
 * it bites silently.
 */
export function nzMonth(ms) {
  return Number(new Intl.DateTimeFormat('en-NZ', {
    timeZone: 'Pacific/Auckland', month: 'numeric',
  }).format(new Date(ms)));
}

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
    month: nzMonth(time),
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

/**
 * The window around a specific species/spot pairing.
 *
 * Scans the day either side of `centre` and returns the run where this exact
 * pairing holds within 88% of its own daily peak. This is the "fish 5:45-8:15"
 * answer, and it is computed for the pick being shown rather than lifted from
 * a general list — otherwise the headline and the window can disagree.
 */
export function windowFor(spot, speciesId, centre, wxRows, mode) {
  const step = 15 * 60_000;
  const from = centre - 8 * 3_600_000;
  const to = centre + 8 * 3_600_000;
  const samples = [];
  for (let t = from; t <= to; t += step) {
    const hit = planAt([spot], t, wxRows, mode).find((r) => r.speciesId === speciesId);
    samples.push({ t, score: hit ? hit.score : 0 });
  }
  const peak = Math.max(...samples.map((s) => s.score));
  if (peak <= 0) return null;
  const cut = peak * 0.88;

  // Take the run containing the sample nearest `centre` that clears the cut,
  // falling back to the run containing the global peak.
  let anchor = samples.reduce((best, s) =>
    s.score >= cut && Math.abs(s.t - centre) < Math.abs(best.t - centre) ? s : best,
    samples.reduce((a, b) => (b.score > a.score ? b : a)));

  let i = samples.indexOf(anchor);
  let lo = i; let hi = i;
  while (lo > 0 && samples[lo - 1].score >= cut) lo--;
  while (hi < samples.length - 1 && samples[hi + 1].score >= cut) hi++;

  return { start: samples[lo].t, end: samples[hi].t + step, peak, peakAt: anchor.t };
}

/**
 * When to walk out the door.
 *
 * Drive time to the ramp, plus launch, plus steaming to the mark at a working
 * 20 knots. Rounded down to the nearest five minutes because nobody leaves at
 * 05:23.
 */
export function leaveTimeFor(site, spot, windowStart) {
  const driveMin = site.id === 'blind-bay' ? 20 : 5;
  const launchMin = 15;
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(spot.lat - site.lat), dLon = rad(spot.lon - site.lon);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(site.lat)) * Math.cos(rad(spot.lat)) * Math.sin(dLon / 2) ** 2;
  const km = 2 * R * Math.asin(Math.sqrt(a));
  const steamMin = (km / 1.852 / 20) * 60;
  const total = driveMin + launchMin + steamMin;
  const t = windowStart - total * 60_000;
  return { time: Math.floor(t / 300_000) * 300_000, driveMin, launchMin, steamMin: Math.round(steamMin), nm: km / 1.852 };
}

/** Tide height samples across a local day, for the curve. */
export function tideCurve(coast, dayStart) {
  const pts = [];
  for (let t = dayStart; t <= dayStart + 86_400_000; t += 15 * 60_000) {
    const f = tideAt(coast, t).features;
    if (f) pts.push({ t, h: f.height, rate: f.rateNormalised });
  }
  return pts;
}

/** Spots reachable given a coast preference — used to filter by launch site. */
export function spotsForSite(spots, siteId) {
  if (siteId === 'blind-bay') return spots.filter((s) => s.coast !== 'east' || s.depthM > 100);
  return spots;
}
