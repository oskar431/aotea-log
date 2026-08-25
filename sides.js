/**
 * Sides of the island.
 *
 * This is the decision as it actually gets made: wind and swell decide which
 * side you can fish, the side and the season decide what is worth targeting,
 * and only then does the exact mark matter. Ranking marks first — which is what
 * this app did until now — inverts that and hands you a list of places you
 * might not be able to reach.
 *
 * Fetch distances below are approximate open-water distances from each coast on
 * each bearing, read off the geography: Aotea's east side faces open Pacific,
 * its west side looks across the Hauraki Gulf to Coromandel and the mainland,
 * and the island's own 600 m spine shelters whichever side is downwind.
 *
 * They are honest approximations, not survey measurements, and the shelter
 * verdict is a planning aid rather than a safety call. Look out the window.
 */

import { windSeaHeightM, swellExposureFactor } from './lib/exposure.js';

const OPEN = 400; // effectively unlimited fetch, km

/**
 * Fetch by compass bearing (the direction weather comes FROM), in km.
 * Order: N, NE, E, SE, S, SW, W, NW.
 */
export const SIDES = [
  {
    id: 'east', name: 'East coast', aspect: 90,
    blurb: 'Open Pacific. Big water, best in a westerly.',
    fetch: { N: 200, NE: OPEN, E: OPEN, SE: OPEN, S: 150, SW: 4, W: 4, NW: 5 },
  },
  {
    id: 'west', name: 'West coast', aspect: 270,
    blurb: 'Looks across the Gulf. Sheltered from anything easterly.',
    fetch: { N: 60, NE: 18, E: 4, SE: 8, S: 35, SW: 40, W: 90, NW: 75 },
  },
  {
    id: 'north', name: 'North end', aspect: 0,
    blurb: 'Exposed but the current runs. Needles and the northern reefs.',
    fetch: { N: OPEN, NE: OPEN, E: 220, SE: 20, S: 5, SW: 12, W: 110, NW: OPEN },
  },
  {
    id: 'south', name: 'South end', aspect: 180,
    blurb: 'Cape Barrier and the Colville side. Shelter depends on the swing.',
    fetch: { N: 5, NE: 10, E: 160, SE: 200, S: 35, SW: 45, W: 55, NW: 10 },
  },
];

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/** Fetch on an arbitrary bearing, interpolated between the eight points. */
export function fetchOn(side, bearingDeg) {
  if (bearingDeg === undefined || bearingDeg === null) return 50;
  const x = (((bearingDeg % 360) + 360) % 360) / 45;
  const i = Math.floor(x) % 8;
  const j = (i + 1) % 8;
  const f = x - Math.floor(x);
  return side.fetch[POINTS[i]] * (1 - f) + side.fetch[POINTS[j]] * f;
}

/**
 * Sea state on a side, given the forecast.
 *
 * Returns null when there is no weather — better to say "no forecast" than to
 * rate shelter from nothing.
 */
export function sideConditions(side, wx) {
  if (!wx || wx.windSpeedKt === undefined) return null;
  // Allow a bare {id, aspect} — the island diagram passes one — by looking the
  // full definition up rather than silently scoring against an empty profile.
  const full = side.fetch && Object.keys(side.fetch).length
    ? side : (SIDES.find((x) => x.id === side.id) || side);

  const windFetch = fetchOn(full, wx.windFromDeg);
  const swellFetch = fetchOn(full, wx.swellFromDeg);

  const windSeaM = windSeaHeightM(wx.windSpeedKt, windFetch);
  const swellExposure = swellExposureFactor(swellFetch, wx.swellPeriodS ?? 8);
  const effectiveSwellM = (wx.swellHeightM ?? 0) * swellExposure;
  const combinedSeaM = Math.sqrt(windSeaM ** 2 + effectiveSwellM ** 2);

  // Is the wind blowing onto this coast or off it?
  const delta = Math.abs((((wx.windFromDeg - full.aspect) % 360) + 540) % 360 - 180);
  const onshore = delta < 60;
  const offshore = delta > 120;

  return {
    windFetchKm: Math.round(windFetch),
    swellFetchKm: Math.round(swellFetch),
    windSeaM: Number(windSeaM.toFixed(2)),
    effectiveSwellM: Number(effectiveSwellM.toFixed(2)),
    combinedSeaM: Number(combinedSeaM.toFixed(2)),
    onshore, offshore,
    shelter: shelterVerdict(combinedSeaM, wx.windSpeedKt, offshore),
  };
}

function shelterVerdict(seaM, windKt, offshore) {
  if (seaM <= 0.5 && windKt <= 18) return { level: 3, label: 'Sheltered' };
  if (seaM <= 1.0 && windKt <= 22) return { level: 2, label: offshore ? 'Workable' : 'Choppy' };
  if (seaM <= 1.6) return { level: 1, label: 'Lumpy' };
  return { level: 0, label: 'Blown out' };
}

/** Rank the sides, calmest first. Sides without a forecast sort last. */
export function rankSides(wx) {
  return SIDES
    .map((side) => ({ side, cond: sideConditions(side, wx) }))
    .sort((a, b) => {
      if (!a.cond) return 1;
      if (!b.cond) return -1;
      return a.cond.combinedSeaM - b.cond.combinedSeaM;
    });
}

/**
 * Plain description of why a side is or is not on today.
 */
export function sideReason(side, cond, wx) {
  if (!cond) return 'No forecast yet';
  const bits = [];
  if (cond.offshore) bits.push('wind off the land');
  else if (cond.onshore) bits.push('wind straight onto it');
  if (cond.effectiveSwellM > 0.8) bits.push(`${cond.effectiveSwellM.toFixed(1)} m of swell getting in`);
  else if (cond.effectiveSwellM < 0.3) bits.push('swell blocked');
  if (cond.windSeaM > 0.7) bits.push(`${cond.windSeaM.toFixed(1)} m wind chop`);
  return bits.length ? bits.join(', ') : `about ${cond.combinedSeaM.toFixed(1)} m`;
}

/** Spots belonging to a side. */
export const spotsOnSide = (spots, sideId) => spots.filter((s) => s.coast === sideId);
