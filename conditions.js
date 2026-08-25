/**
 * Conditions.
 *
 * A deliberate narrowing. Everything here is either measured, forecast by
 * someone who does it properly, or arithmetic on those two — no claim about
 * what fish will do.
 *
 * The one thing computed rather than looked up is SHELTER: which coast is
 * protected given today's wind and swell. That is the piece no general weather
 * app can do, because it needs the island's geometry, and it is the piece
 * genuinely worth having.
 *
 * The "best window" here is a CONDITIONS window — light, water movement and
 * shelter lining up. Not a bite prediction. Those are different claims and
 * only one of them is defensible right now.
 */

import { lightFeaturesAt, sunTimes } from './lib/astro.js';
import { tideAt, tideCurve, portForCoast } from './planner.js';
import { rankSides, sideConditions } from './sides.js';
import { weatherAt, pressureTrend } from './weather.js';

const HOUR = 3_600_000;

/** Everything worth knowing at one instant, in one object. */
export function snapshot(time, site, wxRows, sideId = 'east') {
  const wx = weatherAt(wxRows, time);
  const tide = tideAt(sideId, time).features;
  const light = lightFeaturesAt(time, site.lat, site.lon);
  const ranked = rankSides(wx);
  const here = ranked.find((r) => r.side.id === sideId);

  return {
    time,
    wind: wx ? { kt: wx.windSpeedKt, gustKt: wx.windGustKt, fromDeg: wx.windFromDeg } : null,
    swell: wx ? { m: wx.swellHeightM, fromDeg: wx.swellFromDeg, periodS: wx.swellPeriodS } : null,
    sstC: wx?.sstC,
    pressure: wx ? { hpa: wx.pressureHpa, trend3h: pressureTrend(wxRows, time) } : null,
    cloudPct: wx?.cloudPct,
    rainMm: wx?.rainMm,
    tide,
    light,
    shelter: here?.cond ?? null,
    sides: ranked,
  };
}

/** High and low waters for a local day, in order. */
export function tidesForDay(sideId, dayStart) {
  const pts = tideCurve(sideId, dayStart);
  const out = [];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1].h, b = pts[i].h, c = pts[i + 1].h;
    if (b >= a && b >= c) out.push({ kind: 'HW', time: pts[i].t, height: b });
    else if (b <= a && b <= c) out.push({ kind: 'LW', time: pts[i].t, height: b });
  }
  // Collapse plateaus produced by the sampling interval.
  return out.filter((x, i) => i === 0 || x.time - out[i - 1].time > 90 * 60_000);
}

/**
 * Hourly strip for the day: the numbers other apps show, in one row each.
 */
export function dayStrip(dayStart, site, wxRows, sideId, stepH = 2) {
  const rows = [];
  for (let h = 0; h < 24; h += stepH) {
    const t = dayStart + h * HOUR;
    const wx = weatherAt(wxRows, t);
    const tide = tideAt(sideId, t).features;
    const light = lightFeaturesAt(t, site.lat, site.lon);
    const cond = wx ? sideConditions({ ...sideFor(sideId) }, wx) : null;
    rows.push({
      t,
      windKt: wx?.windSpeedKt,
      windFromDeg: wx?.windFromDeg,
      swellM: wx?.swellHeightM,
      seaM: cond?.combinedSeaM,
      tideH: tide?.height,
      flow: tide?.rateNormalised,
      dark: light.sunAltitude < -6,
      lowLight: light.lowLightScore,
    });
  }
  return rows;
}

function sideFor(id) {
  return rankSides(null).find((r) => r.side.id === id)?.side
    ?? { id, aspect: 90, fetch: {} };
}

/**
 * Best conditions window of the day.
 *
 * Three things, weighted equally and stated plainly: is it sheltered, is the
 * water moving, is the light low. No species, no priors, nothing invented.
 */
export function conditionsWindow(dayStart, site, wxRows, sideId) {
  const step = 30 * 60_000;
  const samples = [];
  for (let t = dayStart; t < dayStart + 24 * HOUR; t += step) {
    const wx = weatherAt(wxRows, t);
    const tide = tideAt(sideId, t).features;
    const light = lightFeaturesAt(t, site.lat, site.lon);
    const cond = wx ? sideConditions(sideFor(sideId), wx) : null;

    // Shelter: 1 when flat, falling away past about 1.5 m of sea.
    const shelterScore = cond ? Math.max(0, Math.min(1, 1 - cond.combinedSeaM / 1.5)) : 0.5;
    const flowScore = tide ? tide.rateNormalised : 0.5;
    const lightScore = light.lowLightScore;

    samples.push({
      t,
      score: (shelterScore + flowScore + lightScore) / 3,
      shelterScore, flowScore, lightScore,
    });
  }

  const peak = samples.reduce((a, b) => (b.score > a.score ? b : a), samples[0]);
  if (!peak || peak.score <= 0) return null;
  const cut = peak.score * 0.85;

  let i = samples.indexOf(peak), lo = i, hi = i;
  while (lo > 0 && samples[lo - 1].score >= cut) lo--;
  while (hi < samples.length - 1 && samples[hi + 1].score >= cut) hi++;

  return {
    start: samples[lo].t, end: samples[hi].t + step,
    peakAt: peak.t, peak: peak.score,
    shelter: peak.shelterScore, flow: peak.flowScore, light: peak.lightScore,
  };
}

/**
 * What is around at this time of year.
 *
 * A CALENDAR, not a forecast — plain local seasonality, presented as
 * information rather than a score, because that is all it honestly is.
 */
const SEASON = {
  Snapper:   [3, 3, 3, 2, 2, 1, 1, 1, 2, 3, 3, 3],
  Kingfish:  [3, 3, 3, 2, 2, 1, 1, 1, 2, 2, 3, 3],
  Trevally:  [3, 3, 3, 2, 2, 1, 1, 1, 1, 2, 2, 3],
  Kahawai:   [3, 3, 3, 3, 2, 2, 2, 2, 2, 3, 3, 3],
  'John dory':[2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
  Gurnard:   [2, 2, 2, 3, 3, 3, 3, 3, 3, 2, 2, 2],
  Tarakihi:  [2, 2, 3, 3, 3, 3, 3, 3, 2, 2, 2, 2],
  'Hāpuku / bass': [2, 2, 3, 3, 3, 3, 3, 3, 3, 2, 2, 2],
  Marlin:    [3, 3, 3, 2, 1, 0, 0, 0, 0, 0, 0, 2],
  Tuna:      [3, 3, 3, 3, 2, 1, 1, 1, 1, 1, 2, 2],
};

export function inSeason(month) {
  return Object.entries(SEASON)
    .map(([name, arr]) => ({ name, level: arr[month - 1] }))
    .filter((x) => x.level > 0)
    .sort((a, b) => b.level - a.level);
}
