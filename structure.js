/**
 * The structure finder.
 *
 * Instead of ranking eight marks somebody typed from a map, this reads the
 * actual seabed across everything in range and surfaces the ground that looks
 * worth sounding — especially ground you have never fished.
 *
 * THE APPROACH. Contour lines are not a picture of the seabed, they ARE the
 * structure: where contours bunch together there is a drop-off, where one
 * closes on itself in deeper water there is a pinnacle or a foul patch, and
 * where they run sparse and parallel there is featureless bottom. So rather
 * than scanning a grid of a hundred thousand points, we examine the geometry
 * that is already there. Cheaper, and far more precise about where the edge
 * actually is.
 *
 * WHAT IT CANNOT DO. It finds ground, not fish. Some of what it surfaces will
 * be dead. Treat it as a shortlist of places worth putting the sounder over —
 * which is how you would use a paper chart, with the searching already done.
 *
 * NOT FOR NAVIGATION.
 */

import { getMeta, setMeta } from './db.js';
import { loadMapContours } from './map.js';

const M_PER_DEG_LAT = 111_130;
const M_PER_DEG_LON = 89_900;
const CACHE_KEY = 'structure:v1';

const distM = (aLat, aLon, bLat, bLon) =>
  Math.hypot((aLat - bLat) * M_PER_DEG_LAT, (aLon - bLon) * M_PER_DEG_LON);

/* ------------------------------------------------------------------ */
/* Spatial index                                                       */
/* ------------------------------------------------------------------ */

/** Bucket vertices into ~250 m cells so neighbour lookups stay cheap. */
function buildIndex(lines, cellDeg = 0.0025) {
  const cells = new Map();
  const key = (lat, lon) => `${Math.floor(lat / cellDeg)}:${Math.floor(lon / cellDeg)}`;
  for (const line of lines) {
    for (const [lon, lat] of line.pts) {
      const k = key(lat, lon);
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push({ lat, lon, depth: line.depth });
    }
  }
  return {
    cellDeg,
    near(lat, lon, radiusM) {
      const rLat = radiusM / M_PER_DEG_LAT;
      const rLon = radiusM / M_PER_DEG_LON;
      const out = [];
      const i0 = Math.floor((lat - rLat) / cellDeg), i1 = Math.floor((lat + rLat) / cellDeg);
      const j0 = Math.floor((lon - rLon) / cellDeg), j1 = Math.floor((lon + rLon) / cellDeg);
      for (let i = i0; i <= i1; i++) {
        for (let j = j0; j <= j1; j++) {
          const c = cells.get(`${i}:${j}`);
          if (!c) continue;
          for (const p of c) {
            const d = distM(lat, lon, p.lat, p.lon);
            if (d <= radiusM) out.push({ ...p, dist: Math.max(d, 1) });
          }
        }
      }
      return out;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Feature analysis                                                    */
/* ------------------------------------------------------------------ */

/**
 * Character of the seabed at a candidate point.
 *
 * `relief` — the depth range within the search radius — is the single most
 * useful number here. Flat ground has almost none; a pinnacle or a hard edge
 * has a lot. It is what separates ground worth a look from ground that is not.
 */
function characterAt(index, lat, lon, radiusM = 320) {
  const near = index.near(lat, lon, radiusM);
  if (near.length < 10) return null;

  near.sort((a, b) => a.dist - b.dist);
  const k = near.slice(0, 40);

  let wsum = 0, dsum = 0;
  for (const p of k) { const w = 1 / (p.dist * p.dist); wsum += w; dsum += w * p.depth; }
  const depthM = dsum / wsum;

  const depths = near.map((p) => p.depth);
  const minD = Math.min(...depths), maxD = Math.max(...depths);
  const relief = maxD - minD;

  // Steepest gradient between any two nearby vertices at different depths.
  let maxGrad = 0;
  for (let i = 0; i < k.length; i++) {
    for (let j = i + 1; j < k.length; j++) {
      const dz = Math.abs(k[i].depth - k[j].depth);
      if (dz < 1) continue;
      const dx = distM(k[i].lat, k[i].lon, k[j].lat, k[j].lon);
      if (dx < 25) continue;
      const g = dz / dx;
      if (g > maxGrad) maxGrad = g;
    }
  }
  const slopeDeg = Math.atan(maxGrad) * (180 / Math.PI);

  // Is the shallow water at the centre, or off to one side?
  const shallow = near.filter((p) => p.depth <= minD + Math.max(1, relief * 0.25));
  const meanShallowDist = shallow.reduce((a, p) => a + p.dist, 0) / Math.max(1, shallow.length);
  const centrality = 1 - Math.min(1, meanShallowDist / radiusM);

  // SURROUND — how many directions get deeper as you move away.
  //
  // Two earlier attempts failed. Mean distance to shallow water was fooled by
  // drop-offs, where the shallow contour runs through the sample point. The
  // circular spread of deep bearings was fooled by long linear edges, whose
  // deep side spans a wide arc when you are close to it.
  //
  // This asks the question directly: split the neighbourhood into eight
  // sectors and check each one. A rise gets deeper in every direction. An edge
  // gets deeper in roughly half of them and shallower in the rest. That is
  // exactly the distinction, and it survives coarse contours and odd shapes.
  const sectors = Array.from({ length: 8 }, () => []);
  for (const p of near) {
    if (p.dist < radiusM * 0.25) continue;   // ignore the immediate centre
    const a = Math.atan2((p.lon - lon) * M_PER_DEG_LON, (p.lat - lat) * M_PER_DEG_LAT);
    const idx = Math.floor((((a * 180) / Math.PI + 360) % 360) / 45);
    sectors[idx].push(p.depth);
  }
  let deeperCount = 0, filled = 0;
  for (const sec of sectors) {
    if (!sec.length) continue;
    filled++;
    const mean = sec.reduce((x, y) => x + y, 0) / sec.length;
    if (mean > depthM + Math.max(0.5, relief * 0.08)) deeperCount++;
  }
  const surround = filled ? deeperCount / filled : 0;
  // How many of the eight directions we actually observed. Near the coast, or
  // at the edge of the surveyed area, several sectors are empty — and a slope
  // with no data on its shallow side looks exactly like a rise if you do not
  // check this. You cannot claim "deeper in every direction" having looked in
  // three.
  const filledSectors = filled;

  return { depthM, relief, slopeDeg, centrality, surround, filledSectors,
           sampleCount: near.length, minDepthM: minD };
}

/**
 * Look at two scales and keep the stronger feature.
 *
 * A tight pinnacle and a broad hill are both worth finding, and a single
 * search radius can only see one of them: too small and the hill's flanks fall
 * outside the window, too large and the pinnacle is averaged into its
 * surroundings.
 */
function characterMultiScale(index, lat, lon) {
  const a = characterAt(index, lat, lon, 320);
  const b = characterAt(index, lat, lon, 750);
  if (!a) return b;
  if (!b) return a;
  return b.relief > a.relief * 1.4 ? b : a;
}

/**
 * Classify by SHAPE first, steepness second.
 *
 * An earlier version demanded steep slopes and found nothing but "broken
 * ground", because published chart contours are coarse — often 5, 10, 20, 30,
 * 50 m — so the computed gradient across them is modest even over real
 * structure. A 20 m rise over 500 m is a gentle slope on paper and a very
 * fishable hill in practice.
 *
 * `centrality` is the discriminator that matters: it says whether the shallow
 * water sits in the middle of the search radius (a rise) or off to one side
 * (an edge). That distinction survives coarse contours; slope does not.
 */
function classify(c) {
  // A genuine rise gets deeper in nearly EVERY direction. Measured values:
  // a true pinnacle scores 0.9-1.0 here, while a drop-off scores around 0.55
  // because only the seaward sectors deepen. 0.72 sits cleanly between them.
  if (c.relief >= 8 && c.surround >= 0.72 && c.filledSectors >= 6) return 'pinnacle';
  // Deeper on one side only: an edge.
  if (c.relief >= 9 && c.slopeDeg > 4) return 'dropOff';
  if (c.slopeDeg > 5 && c.relief >= 6) return 'reefEdge';
  if (c.relief >= 5) return 'brokenGround';
  return 'flat';
}

export const FEATURE_LABEL = {
  pinnacle: 'Pinnacle',
  dropOff: 'Drop-off',
  reefEdge: 'Reef edge',
  brokenGround: 'Broken ground',
  flat: 'Flat',
};

/**
 * How interesting is this piece of ground.
 *
 * Relief and slope carry most of it, with a depth-band preference: shallow
 * enough to fish comfortably, deep enough to hold something. A rise in the
 * middle of nowhere scores above an edge of the same relief, because isolated
 * structure concentrates fish far more than continuous structure does.
 */
function scoreFeature(c, type) {
  const reliefScore = Math.min(1, c.relief / 30);
  const slopeScore = Math.min(1, c.slopeDeg / 25);
  const depthScore =
    c.depthM < 8 ? 0.2 :
    c.depthM <= 60 ? 1 :
    c.depthM <= 120 ? 0.7 : 0.45;
  const isolation = type === 'pinnacle' ? 1.15 : type === 'dropOff' ? 1.0 : 0.85;
  return Math.min(1, (reliefScore * 0.45 + slopeScore * 0.35 + depthScore * 0.2) * isolation);
}

/* ------------------------------------------------------------------ */
/* The scan                                                            */
/* ------------------------------------------------------------------ */

/**
 * Find structure across the whole contour set.
 *
 * Candidates are taken from the contour vertices themselves — that is where
 * the interesting bathymetry is by definition — then thinned so a single reef
 * does not return two hundred nearly identical hits.
 */
export async function scanStructure({ force = false, onProgress, lines: supplied } = {}) {
  if (!force && !supplied) {
    const cached = await getMeta(CACHE_KEY);
    if (cached) return cached;
  }

  // `lines` may be supplied directly, which keeps the analysis testable
  // against geometry with known answers instead of only against live data.
  const lines = supplied ?? await loadMapContours();
  if (!lines?.length) throw new Error('no contour data');

  const index = buildIndex(lines);

  // Sample along each contour rather than every vertex; adjacent vertices
  // describe the same piece of ground.
  const candidates = [];
  for (const line of lines) {
    const stride = Math.max(1, Math.floor(line.pts.length / 8));
    for (let i = 0; i < line.pts.length; i += stride) {
      const [lon, lat] = line.pts[i];
      candidates.push({ lat, lon });
    }
  }

  const found = [];
  let done = 0;
  for (const cand of candidates) {
    const c = characterMultiScale(index, cand.lat, cand.lon);
    done++;
    if (onProgress && done % 400 === 0) onProgress(done, candidates.length);
    if (!c) continue;
    const type = classify(c);
    if (type === 'flat') continue;
    found.push({
      lat: Number(cand.lat.toFixed(5)),
      lon: Number(cand.lon.toFixed(5)),
      depthM: Math.round(c.depthM),
      minDepthM: Math.round(c.minDepthM),
      relief: Math.round(c.relief),
      slopeDeg: Number(c.slopeDeg.toFixed(1)),
      type,
      score: Number(scoreFeature(c, type).toFixed(3)),
    });
  }

  // Thin: keep the best feature per ~500 m cell.
  const best = new Map();
  for (const f of found) {
    const k = `${Math.round(f.lat / 0.0045)}:${Math.round(f.lon / 0.0045)}`;
    const cur = best.get(k);
    if (!cur || f.score > cur.score) best.set(k, f);
  }

  const result = [...best.values()].sort((a, b) => b.score - a.score).slice(0, 400);
  if (!supplied) await setMeta(CACHE_KEY, result);
  return result;
}

export const hasStructureCache = async () => Boolean(await getMeta(CACHE_KEY));

/* ------------------------------------------------------------------ */
/* Filtering for the moment                                            */
/* ------------------------------------------------------------------ */

const bearingTo = (aLat, aLon, bLat, bLon) => {
  const rad = (d) => (d * Math.PI) / 180;
  const dLon = rad(bLon - aLon);
  const y = Math.sin(dLon) * Math.cos(rad(bLat));
  const x = Math.cos(rad(aLat)) * Math.sin(rad(bLat)) -
            Math.sin(rad(aLat)) * Math.cos(rad(bLat)) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
};

/** Which coast a position sits off, so the shelter answer applies to it. */
export function sideOf(lat, lon, islandLon = 175.43) {
  if (lat > -36.09) return 'north';
  if (lat < -36.38) return 'south';
  return lon > islandLon ? 'east' : 'west';
}

/**
 * Features worth looking at, given where you are launching and what you have
 * already fished.
 *
 * `fished` marks ground within 400 m of a saved spot or a logged catch — the
 * point of this tool is the ground you have NOT worked, so those are labelled
 * and can be filtered out.
 */
export function shortlist(features, {
  site, maxNm = 20, sideId = null, minDepthM = 0, maxDepthM = 200,
  knownPoints = [], hideFished = true, limit = 12,
} = {}) {
  const out = [];
  for (const f of features) {
    if (f.depthM < minDepthM || f.depthM > maxDepthM) continue;
    if (sideId && sideOf(f.lat, f.lon) !== sideId) continue;

    const nm = distM(site.lat, site.lon, f.lat, f.lon) / 1852;
    if (nm > maxNm) continue;

    let fishedDist = Infinity;
    for (const k of knownPoints) {
      const d = distM(f.lat, f.lon, k.lat, k.lon);
      if (d < fishedDist) fishedDist = d;
    }
    const fished = fishedDist < 400;
    if (fished && hideFished) continue;

    out.push({
      ...f, nm,
      bearing: Math.round(bearingTo(site.lat, site.lon, f.lat, f.lon)),
      side: sideOf(f.lat, f.lon),
      fished,
    });
  }
  // Favour good ground that is close, without letting distance dominate.
  return out
    .sort((a, b) => (b.score - b.nm / 90) - (a.score - a.nm / 90))
    .slice(0, limit);
}

/** Features near a straight line out to a destination — things to pass over. */
export function alongTrack(features, site, destination, corridorNm = 1.5, limit = 8) {
  const out = [];
  for (const f of features) {
    const t = projectOnSegment(site, destination, f);
    if (t.alongFrac < -0.05 || t.alongFrac > 1.05) continue;
    const offNm = t.offsetM / 1852;
    if (offNm > corridorNm) continue;
    out.push({ ...f, offTrackNm: offNm, alongFrac: t.alongFrac,
      nm: distM(site.lat, site.lon, f.lat, f.lon) / 1852,
      bearing: Math.round(bearingTo(site.lat, site.lon, f.lat, f.lon)),
      side: sideOf(f.lat, f.lon) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

function projectOnSegment(a, b, p) {
  const ax = 0, ay = 0;
  const bx = (b.lon - a.lon) * M_PER_DEG_LON, by = (b.lat - a.lat) * M_PER_DEG_LAT;
  const px = (p.lon - a.lon) * M_PER_DEG_LON, py = (p.lat - a.lat) * M_PER_DEG_LAT;
  const len2 = bx * bx + by * by;
  const tRaw = len2 === 0 ? 0 : (px * bx + py * by) / len2;
  const cx = ax + bx * tRaw, cy = ay + by * tRaw;
  return { alongFrac: tRaw, offsetM: Math.hypot(px - cx, py - cy) };
}

/** Plain description of a feature. */
export function describeFeature(f) {
  const bits = [`${FEATURE_LABEL[f.type]}`];
  if (f.type === 'pinnacle') bits.push(`rises to ${f.minDepthM} m from ${f.depthM} m`);
  else if (f.type === 'dropOff') bits.push(`${f.relief} m of relief, ${f.slopeDeg}° face`);
  else bits.push(`${f.depthM} m, ${f.relief} m relief`);
  return bits.join(' · ');
}
