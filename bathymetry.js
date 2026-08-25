/**
 * Bathymetry — real chart contours.
 *
 * Source: DOC's Hauraki Gulf bathymetry contour service, a public ArcGIS REST
 * endpoint. Its own metadata describes it as built from ENC (Electronic
 * Navigation Charts), fair sheets, LIDAR, QTC VIEW surveys, single-beam and
 * multi-beam data, collated from Auckland Council, Waikato Regional Council,
 * Waikato University, DOC, NIWA and LINZ.
 *
 * This replaces hand-typed guesses with measured seabed. For any position it
 * derives:
 *
 *   depth       nearest contour, distance-weighted
 *   slope       depth change over horizontal distance, in degrees
 *   dropOff     the steepest depth step within the search radius
 *   rugosity    spread of depths nearby — flat sand scores low, broken
 *               reef and pinnacles score high
 *
 * Those are the four terms the species profiles already weight. Kingfish care
 * about slope and structure; snapper about depth band and bottom; hāpuku about
 * the shelf edge. None of it worked while the inputs were invented.
 *
 * NOT FOR NAVIGATION. Contours are a planning aid, not a chart.
 */

import { getMeta, setMeta } from './db.js';

const BASE =
  'https://seasketch.doc.govt.nz/arcgis/rest/services/Hauraki/bathymetry_contours/MapServer/0/query';

/** Rough metres-per-degree at Aotea's latitude. */
const M_PER_DEG_LAT = 111_130;
const M_PER_DEG_LON = 89_900;

const toM = (dLat, dLon) =>
  Math.hypot(dLat * M_PER_DEG_LAT, dLon * M_PER_DEG_LON);

/**
 * Fetch contours in a bounding box, cached by rounded box so nearby spots
 * share one download.
 */
export async function fetchContours(lat, lon, radiusM = 1500) {
  const dLat = radiusM / M_PER_DEG_LAT;
  const dLon = radiusM / M_PER_DEG_LON;
  const box = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((v) => v.toFixed(4));
  const key = `bathy:${box.join(',')}`;

  const cached = await getMeta(key);
  if (cached) return cached;

  const url =
    `${BASE}?where=1%3D1&geometry=${box.join('%2C')}` +
    `&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects` +
    `&outFields=DEPTH&returnGeometry=true&outSR=4326&f=geojson&resultRecordCount=2000`;

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Bathymetry service returned ${res.status}`);
  const json = await res.json();
  if (!json.features) throw new Error('No contour data returned');

  // Flatten to (lat, lon, depth) vertices — all we need for the derivations.
  const pts = [];
  for (const f of json.features) {
    const d = f.properties?.DEPTH;
    if (typeof d !== 'number') continue;
    const g = f.geometry;
    const lines = g?.type === 'MultiLineString' ? g.coordinates : [g?.coordinates];
    for (const line of lines || []) {
      for (const c of line || []) {
        if (Array.isArray(c) && c.length >= 2) pts.push({ lon: c[0], lat: c[1], depth: Math.abs(d) });
      }
    }
  }
  await setMeta(key, pts);
  return pts;
}

/**
 * Derive seabed character at a position from nearby contour vertices.
 *
 * Returns null when there is too little data to say anything, rather than a
 * confident-looking number built from two points.
 */
export function seabedAt(pts, lat, lon, radiusM = 800) {
  if (!pts?.length) return null;

  const near = [];
  for (const p of pts) {
    const d = toM(p.lat - lat, p.lon - lon);
    if (d <= radiusM) near.push({ ...p, dist: Math.max(d, 1) });
  }
  if (near.length < 8) return null;

  near.sort((a, b) => a.dist - b.dist);

  // Depth: inverse-distance weighted over the closest vertices.
  const k = near.slice(0, 25);
  let wsum = 0, dsum = 0;
  for (const p of k) { const w = 1 / (p.dist * p.dist); wsum += w; dsum += w * p.depth; }
  const depthM = dsum / wsum;

  // Slope: steepest depth change per horizontal metre between nearby pairs.
  let maxGrad = 0, dropOffM = 0;
  for (let i = 0; i < k.length; i++) {
    for (let j = i + 1; j < k.length; j++) {
      const dz = Math.abs(k[i].depth - k[j].depth);
      if (dz === 0) continue;
      const dx = toM(k[i].lat - k[j].lat, k[i].lon - k[j].lon);
      if (dx < 20) continue;
      const grad = dz / dx;
      if (grad > maxGrad) { maxGrad = grad; dropOffM = dz; }
    }
  }
  const slopeDeg = Math.atan(maxGrad) * (180 / Math.PI);

  // Rugosity: roughness AFTER removing the overall gradient.
  //
  // Raw depth spread conflates two very different bottoms: a smooth ramp and a
  // field of pinnacles can have identical spread while fishing nothing alike.
  // Fitting a plane through the neighbourhood and measuring the scatter around
  // it separates "steep but clean" from "broken and foul", which is exactly the
  // distinction that decides whether you jig it or drift a bait over it.
  const rugosity = detrendedRoughness(near, lat, lon);

  // Distance to the nearest strong depth change — a proxy for "structure".
  let distToStructureM = radiusM;
  for (const p of near) {
    if (Math.abs(p.depth - depthM) >= Math.max(5, depthM * 0.25)) {
      distToStructureM = Math.round(p.dist);
      break;
    }
  }

  return {
    depthM: Math.round(depthM),
    slopeDeg: Number(slopeDeg.toFixed(1)),
    dropOffM: Math.round(dropOffM),
    rugosity: Number(rugosity.toFixed(2)),
    distToStructureM,
    seabed: inferSeabed(slopeDeg, rugosity),
    sampleCount: near.length,
    source: 'chart',
  };
}

/** Least-squares plane fit; returns normalised scatter of the residuals. */
function detrendedRoughness(near, lat, lon) {
  const n = near.length;
  if (n < 6) return 0;
  // Local metres east/north, so the fit is in sensible units.
  const rows = near.map((p) => ({
    x: (p.lon - lon) * M_PER_DEG_LON,
    y: (p.lat - lat) * M_PER_DEG_LAT,
    z: p.depth,
  }));
  let sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0;
  for (const r of rows) {
    sx += r.x; sy += r.y; sz += r.z;
    sxx += r.x * r.x; syy += r.y * r.y; sxy += r.x * r.y;
    sxz += r.x * r.z; syz += r.y * r.z;
  }
  const cxx = sxx - (sx * sx) / n, cyy = syy - (sy * sy) / n, cxy = sxy - (sx * sy) / n;
  const cxz = sxz - (sx * sz) / n, cyz = syz - (sy * sz) / n;
  const det = cxx * cyy - cxy * cxy;
  let a = 0, b = 0;
  if (Math.abs(det) > 1e-9) {
    a = (cxz * cyy - cyz * cxy) / det;
    b = (cyz * cxx - cxz * cxy) / det;
  }
  const c = (sz - a * sx - b * sy) / n;
  let ss = 0;
  for (const r of rows) ss += (r.z - (a * r.x + b * r.y + c)) ** 2;
  const residualSd = Math.sqrt(ss / n);
  const meanDepth = sz / n;
  return Number(Math.min(1, residualSd / Math.max(4, meanDepth * 0.2)).toFixed(2));
}

/**
 * Infer bottom type from shape alone.
 *
 * This is an INFERENCE, not a survey. Contours tell us the shape of the
 * seabed, not what it is made of. Steep and broken almost always means reef or
 * foul; flat and smooth almost always means sand or mud. Where you know
 * better, your value wins — the app never overwrites a bottom type you set.
 */
function inferSeabed(slopeDeg, rugosity) {
  if (slopeDeg > 14 && rugosity > 0.5) return 'foul';
  if (slopeDeg > 8) return 'reefEdge';
  if (slopeDeg > 3.5 || rugosity > 0.35) return 'reef';
  if (rugosity < 0.12) return 'mud';
  return 'sand';
}

/**
 * Current amplification estimate.
 *
 * Flow accelerates over steep, shallow structure and slackens in deep flat
 * water. A coarse geometric proxy, and clearly worse than your own knowledge
 * of a place — but better than assuming 1.0 everywhere.
 */
export function currentEstimate(sea) {
  if (!sea) return 1.0;
  const steep = Math.min(1, sea.slopeDeg / 20);
  const shallow = Math.min(1, Math.max(0, (60 - sea.depthM) / 55));
  return Number((0.7 + steep * 0.8 + shallow * 0.4).toFixed(1));
}

/** Everything at once, for the "read from chart" button. */
export async function readChart(lat, lon) {
  const pts = await fetchContours(lat, lon);
  const sea = seabedAt(pts, lat, lon);
  if (!sea) return null;
  return { ...sea, currentAmplification: currentEstimate(sea) };
}
