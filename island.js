/**
 * The island diagram.
 *
 * This replaces both the side list and the downloadable chart. One picture
 * answering the first question — which side can I fish — by showing the island
 * with the weather arriving on it and each coast shaded by how sheltered it is.
 *
 * The outline is SCHEMATIC. It is an approximate silhouette of Aotea drawn to
 * make the shelter picture readable, in the same spirit as the island shapes on
 * a TV weather map. It is not survey geometry and is explicitly not for
 * navigation. Marks and the launch site are plotted at their true positions
 * on top of it.
 *
 * Drawing it ourselves rather than downloading a chart means it always works,
 * offline, with no third-party service to be blocked by.
 */

import { bearingDistance } from './map.js';
import { sideConditions } from './sides.js';

/** Approximate outline of Aotea, clockwise from the north tip. Schematic. */
const OUTLINE = [
  [175.395, -36.045], [175.430, -36.060], [175.470, -36.100], [175.510, -36.140],
  [175.520, -36.190], [175.520, -36.240], [175.510, -36.280], [175.500, -36.320],
  [175.490, -36.380], [175.470, -36.420], [175.430, -36.400], [175.430, -36.350],
  [175.440, -36.300], [175.410, -36.270], [175.390, -36.250], [175.380, -36.220],
  [175.350, -36.190], [175.340, -36.160], [175.330, -36.130], [175.330, -36.100],
  [175.360, -36.070],
];

/** Which outline vertices belong to which coast, for shading. */
const SIDE_SPANS = {
  north: [19, 20, 0, 1],
  east: [1, 2, 3, 4, 5, 6],
  south: [6, 7, 8, 9, 10, 11],
  west: [11, 12, 13, 14, 15, 16, 17, 18, 19],
};

const VW = 360, VH = 430, PAD = 34;

function projector(spots, site) {
  const lons = [...OUTLINE.map((p) => p[0]), ...spots.map((s) => s.lon)];
  const lats = [...OUTLINE.map((p) => p[1]), ...spots.map((s) => s.lat)];
  if (site) { lons.push(site.lon); lats.push(site.lat); }
  const west = Math.min(...lons) - 0.02, east = Math.max(...lons) + 0.02;
  const south = Math.min(...lats) - 0.02, north = Math.max(...lats) + 0.02;
  const kx = Math.cos(((north + south) / 2) * Math.PI / 180);
  const s = Math.min((VW - PAD * 2) / ((east - west) * kx), (VH - PAD * 2) / (north - south));
  const ox = PAD + ((VW - PAD * 2) - (east - west) * kx * s) / 2;
  const oy = PAD + ((VH - PAD * 2) - (north - south) * s) / 2;
  return { x: (lon) => ox + (lon - west) * kx * s, y: (lat) => oy + (north - lat) * s, s };
}

const SHELTER_FILL = {
  3: 'var(--buff)',
  2: '#7FA8C4',
  1: '#E8B06A',
  0: 'var(--caution)',
};

/**
 * Arrow showing where weather is coming FROM, drawn outside the island on that
 * side so it reads as arriving.
 */
function weatherArrow(cx, cy, fromDeg, lengthPx, label, colour, width) {
  if (fromDeg === undefined || fromDeg === null) return '';
  const rad = ((fromDeg - 90) * Math.PI) / 180;
  // Tail sits upwind, head points at the island centre.
  const tx = cx + Math.cos(rad) * lengthPx;
  const ty = cy + Math.sin(rad) * lengthPx;
  const hx = cx + Math.cos(rad) * (lengthPx * 0.42);
  const hy = cy + Math.sin(rad) * (lengthPx * 0.42);
  const a = rad + Math.PI;
  return `<g opacity=".95">
    <line x1="${tx.toFixed(1)}" y1="${ty.toFixed(1)}" x2="${hx.toFixed(1)}" y2="${hy.toFixed(1)}"
      stroke="${colour}" stroke-width="${width}" stroke-linecap="round"/>
    <path d="M${hx.toFixed(1)},${hy.toFixed(1)}
      L${(hx - Math.cos(a - 0.4) * 11).toFixed(1)},${(hy - Math.sin(a - 0.4) * 11).toFixed(1)}
      L${(hx - Math.cos(a + 0.4) * 11).toFixed(1)},${(hy - Math.sin(a + 0.4) * 11).toFixed(1)} Z"
      fill="${colour}"/>
    <text x="${tx.toFixed(1)}" y="${(ty + (Math.sin(rad) > 0 ? 14 : -7)).toFixed(1)}" fill="${colour}"
      font-size="10" font-family="ui-monospace,monospace" text-anchor="middle">${label}</text>
  </g>`;
}

/**
 * @param spots     marks to plot
 * @param opts      { site, wx, selectedSideId, selectedSpotId }
 */
export function islandSvg(spots, opts = {}) {
  const { site, wx, selectedSideId, selectedSpotId } = opts;
  const p = projector(spots, site);
  const path = OUTLINE.map(([lon, lat], i) => `${i ? 'L' : 'M'}${p.x(lon).toFixed(1)},${p.y(lat).toFixed(1)}`).join('') + 'Z';

  const cx = p.x(175.43), cy = p.y(-36.23);

  // Coast segments shaded by shelter.
  const coasts = Object.entries(SIDE_SPANS).map(([id, idx]) => {
    const cond = wx ? sideConditions({ id, aspect: { north: 0, east: 90, south: 180, west: 270 }[id], fetch: {} }, wx) : null;
    const lvl = cond ? cond.shelter.level : null;
    const d = idx.map((i, k) => {
      const [lon, lat] = OUTLINE[i];
      return `${k ? 'L' : 'M'}${p.x(lon).toFixed(1)},${p.y(lat).toFixed(1)}`;
    }).join('');
    const on = id === selectedSideId;
    return `<path d="${d}" fill="none" stroke="${lvl === null ? 'var(--line)' : SHELTER_FILL[lvl]}"
      stroke-width="${on ? 7 : 4.5}" stroke-linecap="round" opacity="${on ? 1 : 0.55}"
      data-side="${id}" class="coast" style="cursor:pointer"/>`;
  }).join('');

  const marks = spots.map((sp) => {
    const x = p.x(sp.lon), y = p.y(sp.lat);
    const on = sp.id === selectedSpotId;
    const bd = site ? bearingDistance(site, sp) : null;
    return `<g data-spot="${sp.id}" style="cursor:pointer">
      <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${on ? 7 : 4}"
        fill="${on ? 'var(--paper)' : 'var(--shoal)'}" stroke="var(--paper)" stroke-width="${on ? 0 : 1.2}"/>
      ${on ? `<text x="${x.toFixed(1)}" y="${(y - 12).toFixed(1)}" fill="var(--paper)" font-size="11.5"
          font-family="Georgia,serif" font-style="italic" text-anchor="middle">${sp.name}</text>
        ${bd ? `<text x="${x.toFixed(1)}" y="${(y + 18).toFixed(1)}" fill="var(--buff)" font-size="9"
          font-family="ui-monospace,monospace" text-anchor="middle">${bd.nm.toFixed(1)} nm ${bd.compass}</text>` : ''}` : ''}
    </g>`;
  }).join('');

  const siteMark = site ? `<g>
    <path d="M${p.x(site.lon).toFixed(1)},${(p.y(site.lat) - 9).toFixed(1)}
      l5,9 l-5,9 l-5,-9 Z" fill="var(--caution)"/>
    <text x="${p.x(site.lon).toFixed(1)}" y="${(p.y(site.lat) + 22).toFixed(1)}" fill="var(--caution)"
      font-size="9" font-family="ui-monospace,monospace" text-anchor="middle">${site.name.split(' ')[0]}</text>
  </g>` : '';

  const arrows = wx
    ? weatherArrow(cx, cy, wx.windFromDeg, 150, `${Math.round(wx.windSpeedKt ?? 0)} kt`, 'var(--paper)', 2.5)
      + weatherArrow(cx, cy, wx.swellFromDeg, 118, `${(wx.swellHeightM ?? 0).toFixed(1)} m`, '#7FA8C4', 5)
    : '';

  const north = `<g opacity=".5" transform="translate(20,26)">
    <path d="M0,-9 L4,6 L0,2 L-4,6 Z" fill="var(--dim)"/>
    <text y="16" fill="var(--dim)" font-size="8" font-family="ui-monospace,monospace" text-anchor="middle">N</text></g>`;

  return `<svg viewBox="0 0 ${VW} ${VH}" class="islandSvg" role="img"
      aria-label="Aotea with wind and swell, coasts shaded by shelter">
    <path d="${path}" fill="var(--shoal)" stroke="none" opacity=".85"/>
    ${coasts}${arrows}${marks}${siteMark}${north}
    <text x="${VW - 8}" y="${VH - 6}" fill="var(--dim)" font-size="7.5" opacity=".65"
      font-family="ui-monospace,monospace" text-anchor="end">schematic — not for navigation</text>
  </svg>`;
}
