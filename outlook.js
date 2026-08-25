/**
 * Outlook — score curves across time.
 *
 * The app's weakest moment was making you reason about the day in your head:
 * pick a chip, read a number, pick another chip, compare. Fishing decisions are
 * continuous — "when today" and "which day this week" — so the model should be
 * sampled continuously and drawn, not queried one instant at a time.
 *
 * Everything here is cached by day and inputs, because scrubbing a timeline
 * re-reads it sixty times a second and recomputing 800 assessments per frame
 * would make it feel broken.
 */

import { planAt } from './planner.js';

const DAY_MS = 86_400_000;
const cache = new Map();

/**
 * Cache key.
 *
 * `stepMin` MUST be part of this. The week strip samples every 40 minutes and
 * the scrubber every 20; without the step in the key the scrubber silently
 * received the coarser week curve — half the resolution, and no error to show
 * for it.
 */
function keyFor(dayStart, mode, species, siteId, wxStamp, stepMin) {
  return `${dayStart}|${mode}|${species}|${siteId}|${wxStamp}|${stepMin}`;
}

/**
 * Score samples across one day.
 *
 * Returns `[{ t, score, speciesId, spotId, spotName, speciesName }]` at
 * `stepMin` intervals — the winning option at each instant, filtered to the
 * chosen species when one is selected.
 */
export function dayCurve(spots, dayStart, wxRows, mode, species, siteId, stepMin = 20) {
  const stamp = wxRows ? wxRows.length : 0;
  const k = keyFor(dayStart, mode, species, siteId, stamp, stepMin);
  if (cache.has(k)) return cache.get(k);

  const step = stepMin * 60_000;
  const out = [];
  for (let t = dayStart; t <= dayStart + DAY_MS; t += step) {
    const ranked = planAt(spots, t, wxRows, mode);
    const hit = species === 'any' ? ranked[0] : ranked.find((r) => r.speciesId === species);
    out.push(hit
      ? { t, score: hit.score, speciesId: hit.speciesId, speciesName: hit.speciesName,
          spotId: hit.spot.id, spotName: hit.spotName }
      : { t, score: 0 });
  }

  cache.set(k, out);
  if (cache.size > 40) cache.delete(cache.keys().next().value);
  return out;
}

/** Peak of a day curve, and when it happens. */
export function peakOf(curve) {
  let best = curve[0];
  for (const p of curve) if (p.score > (best?.score ?? 0)) best = p;
  return best;
}

/**
 * Seven-day outlook: the peak for each day.
 *
 * This is what anchors the score. A 5.7 means nothing on its own; 5.7 when the
 * week's best is 6.1 means today is close to as good as it gets, and 5.7 when
 * Saturday hits 8.9 means wait. Comparison against a real local sample is the
 * only honest calibration available before there is personal catch history.
 */
export function weekOutlook(spots, firstDayStart, wxRows, mode, species, siteId, days = 7) {
  const out = [];
  for (let d = 0; d < days; d++) {
    const start = firstDayStart + d * DAY_MS;
    const curve = dayCurve(spots, start, wxRows, mode, species, siteId, 60);
    const peak = peakOf(curve);
    out.push({ dayStart: start, peak: peak?.score ?? 0, at: peak?.t ?? start,
               speciesName: peak?.speciesName, spotName: peak?.spotName });
  }
  return out;
}

/** Contiguous run around `centre` holding within `frac` of the day's peak. */
export function windowAround(curve, centre, frac = 0.88) {
  if (!curve.length) return null;
  const peak = peakOf(curve);
  if (!peak || peak.score <= 0) return null;
  const cut = peak.score * frac;

  let i = 0, bestGap = Infinity;
  curve.forEach((p, idx) => {
    if (p.score >= cut && Math.abs(p.t - centre) < bestGap) { bestGap = Math.abs(p.t - centre); i = idx; }
  });
  if (curve[i].score < cut) return null;

  let lo = i, hi = i;
  while (lo > 0 && curve[lo - 1].score >= cut) lo--;
  while (hi < curve.length - 1 && curve[hi + 1].score >= cut) hi++;
  const step = curve.length > 1 ? curve[1].t - curve[0].t : 0;
  return { start: curve[lo].t, end: curve[hi].t + step, peak: peak.score, peakAt: peak.t };
}

/** Value of the curve at an arbitrary instant, linearly interpolated. */
export function scoreAt(curve, t) {
  if (!curve.length) return 0;
  if (t <= curve[0].t) return curve[0].score;
  if (t >= curve[curve.length - 1].t) return curve[curve.length - 1].score;
  const step = curve[1].t - curve[0].t;
  const i = Math.floor((t - curve[0].t) / step);
  const a = curve[i], b = curve[Math.min(i + 1, curve.length - 1)];
  const f = (t - a.t) / (b.t - a.t || 1);
  return a.score + (b.score - a.score) * f;
}

export function clearOutlookCache() { cache.clear(); }
