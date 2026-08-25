/**
 * The map.
 *
 * A fishing app about places with no spatial view was the biggest gap in this
 * thing. A ranked list of names tells you nothing about where they are, how far
 * apart, or which side of the island you would be on.
 *
 * Drawn from the same DOC bathymetry contours the seabed reader uses, fetched
 * once for the whole Aotea area and cached, so it works offline afterwards.
 * Contours give both the shape of the land (the shallowest contour is
 * effectively the coastline) and the shape of the bottom — which for fishing is
 * the more useful half.
 *
 * NOT FOR NAVIGATION.
 */

import { getMeta, setMeta } from './db.js';

const BASE =
  'https://seasketch.doc.govt.nz/arcgis/rest/services/Hauraki/bathymetry_contours/MapServer/0/query';

/** Bounding box covering Aotea and the water you would realistically fish. */
export const AOTEA_BOX = { west: 175.20, east: 175.95, south: -36.60, north: -35.95 };
const CACHE_KEY = 'map:aotea:v1';

/**
 * Fetch and cache contour geometry for the whole area.
 *
 * Simplified on the way in: full-resolution contours are far more detail than a
 * phone-sized map can show, and storing them all would bloat IndexedDB for no
 * visible gain.
 */
export async function loadMapContours({ force = false } = {}) {
  if (!force) {
    const cached = await getMeta(CACHE_KEY);
    if (cached) return cached;
  }

  const { west, south, east, north } = AOTEA_BOX;
  const url =
    `${BASE}?where=1%3D1&geometry=${west}%2C${south}%2C${east}%2C${north}` +
    `&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects` +
    `&outFields=DEPTH&returnGeometry=true&outSR=4326&f=geojson` +
    `&maxAllowableOffset=0.0015&resultRecordCount=2000`;

  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    // A fetch that rejects rather than returning a status is almost always the
    // browser blocking a cross-origin request, not the network being down.
    const e = new Error('blocked-or-offline');
    e.detail = err.message;
    throw e;
  }
  if (!res.ok) { const e = new Error(`service returned ${res.status}`); e.detail = res.statusText; throw e; }
  const json = await res.json();

  const lines = [];
  for (const f of json.features || []) {
    const depth = Math.abs(f.properties?.DEPTH ?? 0);
    const g = f.geometry;
    const parts = g?.type === 'MultiLineString' ? g.coordinates : [g?.coordinates];
    for (const part of parts || []) {
      if (!part || part.length < 2) continue;
      lines.push({ depth, pts: part.map(([lon, lat]) => [Number(lon.toFixed(4)), Number(lat.toFixed(4))]) });
    }
  }
  await setMeta(CACHE_KEY, lines);
  return lines;
}

export const hasMapCache = async () => Boolean(await getMeta(CACHE_KEY));

/* ------------------------------------------------------------------ */

const VW = 360, VH = 420, PAD = 10;

function projector(box) {
  const lonSpan = box.east - box.west;
  const latSpan = box.north - box.south;
  // Aspect correction so the island is not stretched east-west.
  const kx = Math.cos(((box.north + box.south) / 2) * Math.PI / 180);
  const sx = (VW - PAD * 2) / (lonSpan * kx);
  const sy = (VH - PAD * 2) / latSpan;
  const s = Math.min(sx, sy);
  const ox = PAD + ((VW - PAD * 2) - lonSpan * kx * s) / 2;
  const oy = PAD + ((VH - PAD * 2) - latSpan * s) / 2;
  return {
    x: (lon) => ox + (lon - box.west) * kx * s,
    y: (lat) => oy + (box.north - lat) * s,
    scale: s,
    kmPerUnit: 1 / (s * 111.13 / 1000) / 1000,
  };
}

/**
 * Frame the map on the things being shown.
 *
 * With contours we can use the fixed island box. Without them the map is
 * relative — launch site and marks — so it should frame those tightly instead
 * of leaving them clustered in a corner of an empty rectangle.
 */
function boxFor(spots, site) {
  const lats = spots.map((s) => s.lat), lons = spots.map((s) => s.lon);
  if (site) { lats.push(site.lat); lons.push(site.lon); }
  if (!lats.length) return AOTEA_BOX;

  let west = Math.min(...lons), east = Math.max(...lons);
  let south = Math.min(...lats), north = Math.max(...lats);

  // Never zoom past a sensible minimum — two marks a mile apart should not
  // fill the screen as though they were the whole island.
  const MIN_SPAN = 0.16;
  const midLon = (west + east) / 2, midLat = (south + north) / 2;
  const spanLon = Math.max(east - west, MIN_SPAN), spanLat = Math.max(north - south, MIN_SPAN);
  const pad = 1.18;
  return {
    west: midLon - (spanLon * pad) / 2, east: midLon + (spanLon * pad) / 2,
    south: midLat - (spanLat * pad) / 2, north: midLat + (spanLat * pad) / 2,
  };
}

/** Metres per SVG unit, for the distance rings. */
function unitsPerNm(p) {
  // 1 nm = 1/60 degree of latitude.
  return (1 / 60) * p.scale;
}

/**
 * Render the map.
 *
 * @param lines    contour geometry from loadMapContours
 * @param spots    spots to plot
 * @param opts     { site, selectedId, box }
 */
export function mapSvg(lines, spots, opts = {}) {
  // THE BUG THIS FIXES: framing on the spots while drawing island-wide contours
  // blew the map up to many times its frame. If contours are present the box
  // must cover them; only a spots-only map may frame tightly.
  const box = opts.box || (lines?.length ? AOTEA_BOX : boxFor(spots, opts.site));
  const p = projector(box);
  const site = opts.site;

  // Contours: shallow ones define the shore, deeper ones give the bottom shape.
  // Only a few bands, or the map turns to mud on a phone screen.
  const bands = [
    { max: 5, stroke: 'var(--buff)', w: 1.1, op: 0.85 },
    { max: 30, stroke: 'var(--line)', w: 0.7, op: 0.9 },
    { max: 80, stroke: 'var(--line)', w: 0.6, op: 0.6 },
    { max: 1e9, stroke: 'var(--line)', w: 0.5, op: 0.35 },
  ];
  const paths = !lines?.length ? '' : bands.map((b, i) => {
    const min = i === 0 ? -1 : bands[i - 1].max;
    const d = lines
      .filter((l) => l.depth > min && l.depth <= b.max)
      .map((l) => l.pts.map(([lon, lat], j) =>
        `${j ? 'L' : 'M'}${p.x(lon).toFixed(1)},${p.y(lat).toFixed(1)}`).join(''))
      .join('');
    return d ? `<path d="${d}" fill="none" stroke="${b.stroke}" stroke-width="${b.w}" opacity="${b.op}"/>` : '';
  }).join('');

  // Bearing spokes from the launch site to each mark. Without contours these
  // carry the geography on their own: how far, and which way.
  let spokes = '';
  if (site) {
    for (const sp of spots) {
      spokes += `<line x1="${p.x(site.lon).toFixed(1)}" y1="${p.y(site.lat).toFixed(1)}"
        x2="${p.x(sp.lon).toFixed(1)}" y2="${p.y(sp.lat).toFixed(1)}"
        stroke="var(--line)" stroke-width="0.6" opacity="${sp.id === opts.selectedId ? '.9' : '.35'}"/>`;
    }
  }

  // Distance rings from the launch site — answers "how far is that, really".
  let rings = '';
  if (site) {
    const cx = p.x(site.lon), cy = p.y(site.lat);
    for (const nm of [5, 10, 20]) {
      const r = nm * unitsPerNm(p);
      // Skip rings that would fall entirely outside the frame.
      if (r > VW * 1.2) continue;
      rings += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}"
        fill="none" stroke="var(--dim)" stroke-width="0.5" stroke-dasharray="2 4" opacity=".45"/>
        <text x="${cx.toFixed(1)}" y="${(cy - r - 3).toFixed(1)}" fill="var(--dim)" font-size="7"
          font-family="ui-monospace,monospace" text-anchor="middle" opacity=".65">${nm} nm</text>`;
    }
    rings += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4" fill="var(--caution)"/>
      <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="7" fill="none" stroke="var(--caution)" stroke-width="1" opacity=".6"/>
      <text x="${cx.toFixed(1)}" y="${(cy + 18).toFixed(1)}" fill="var(--caution)" font-size="8"
        font-family="ui-monospace,monospace" text-anchor="middle">${site.name.split(' ')[0]}</text>`;
  }

  const marks = spots.map((sp) => {
    const x = p.x(sp.lon), y = p.y(sp.lat);
    const on = sp.id === opts.selectedId;
    return `<g class="mk ${on ? 'on' : ''}" data-spot="${sp.id}" tabindex="0" role="button"
        aria-label="${sp.name}, ${sp.depthM} metres">
      <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${on ? 6 : 3.5}"
        fill="${on ? 'var(--buff)' : 'var(--deep)'}" stroke="var(--buff)" stroke-width="${on ? 1.5 : 1}"/>
      ${on ? '' : `<text x="${(x + 6).toFixed(1)}" y="${(y + 3).toFixed(1)}" fill="var(--dim)"
        font-size="8" font-family="ui-monospace,monospace">${sp.name}</text>`}
      ${on ? `<text x="${x.toFixed(1)}" y="${(y - 11).toFixed(1)}" fill="var(--paper)" font-size="10"
          font-family="Georgia,serif" font-style="italic" text-anchor="middle">${sp.name}</text>
        ${site ? (() => { const bd = bearingDistance(site, sp);
          return `<text x="${x.toFixed(1)}" y="${(y + 15).toFixed(1)}" fill="var(--buff)" font-size="8"
            font-family="ui-monospace,monospace" text-anchor="middle">${bd.nm.toFixed(1)} nm ${bd.compass}</text>`; })() : ''}` : ''}
    </g>`;
  }).join('');

  const northArrow = `<g opacity=".6" transform="translate(${VW - 24},26)">
    <path d="M0,-10 L4,6 L0,2 L-4,6 Z" fill="var(--dim)"/>
    <text y="17" fill="var(--dim)" font-size="8" font-family="ui-monospace,monospace" text-anchor="middle">N</text></g>`;

  const note = lines?.length ? '' :
    `<text x="${PAD}" y="${VH - 6}" fill="var(--dim)" font-size="8" font-family="ui-monospace,monospace"
      opacity=".8">Relative positions — chart contours not loaded</text>`;

  // Everything is clipped to the frame. Without this a stray contour or a
  // distance ring escapes the box and bleeds across the rest of the screen.
  return `<svg viewBox="0 0 ${VW} ${VH}" class="mapSvg" role="img"
      aria-label="Map of fishing areas around Aotea">
    <defs><clipPath id="mapClip"><rect x="0" y="0" width="${VW}" height="${VH}"/></clipPath></defs>
    <g clip-path="url(#mapClip)">${paths}${spokes}${rings}${marks}</g>
    ${northArrow}${note}</svg>`;
}

/** Bearing and distance from launch site to a spot. */
export function bearingDistance(site, spot) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLon = rad(spot.lon - site.lon);
  const y = Math.sin(dLon) * Math.cos(rad(spot.lat));
  const x = Math.cos(rad(site.lat)) * Math.sin(rad(spot.lat)) -
            Math.sin(rad(site.lat)) * Math.cos(rad(spot.lat)) * Math.cos(dLon);
  const brg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  const R = 6371;
  const dLat = rad(spot.lat - site.lat);
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(rad(site.lat)) * Math.cos(rad(spot.lat)) * Math.sin(dLon / 2) ** 2;
  const km = 2 * R * Math.asin(Math.sqrt(a));
  return { bearing: Math.round(brg), nm: km / 1.852, compass: compassOf(brg) };
}

export function compassOf(deg) {
  const pts = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
  return pts[Math.round(deg / 22.5) % 16];
}
