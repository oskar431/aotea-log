/**
 * The shelter rose.
 *
 * "Which side is fishable" is a spatial question and was being answered with a
 * list of buttons. This draws it instead: the island in the middle, the four
 * coasts as arcs around it shaded by how workable each one is, and the wind and
 * swell shown as arrows coming in from the direction they actually come from.
 *
 * You can read it without reading anything — the sheltered coast is the bright
 * arc on the far side from the arrows. Tapping an arc picks that side.
 *
 * The island shape is a deliberate SCHEMATIC, not a chart: Aotea's real
 * long axis runs roughly NNW-SSE and that orientation is what makes the
 * shelter behaviour legible, so the outline conveys orientation and nothing
 * more. Precise coastline needs the chart contours.
 */

const CX = 170, CY = 168, R_IN = 74, R_OUT = 118;

const SHELTER_FILL = {
  3: 'var(--buff)',      // sheltered
  2: '#7FA8C4',          // workable
  1: '#E8B06A',          // lumpy
  0: 'var(--caution)',   // blown out
};
const SHELTER_OPACITY = { 3: 0.92, 2: 0.6, 1: 0.55, 0: 0.5 };

const polar = (deg, r) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
};

/** Annular sector between two bearings. */
function sector(a0, a1, rIn, rOut) {
  const [x0, y0] = polar(a0, rOut);
  const [x1, y1] = polar(a1, rOut);
  const [x2, y2] = polar(a1, rIn);
  const [x3, y3] = polar(a0, rIn);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0.toFixed(1)},${y0.toFixed(1)}
          A${rOut},${rOut} 0 ${large} 1 ${x1.toFixed(1)},${y1.toFixed(1)}
          L${x2.toFixed(1)},${y2.toFixed(1)}
          A${rIn},${rIn} 0 ${large} 0 ${x3.toFixed(1)},${y3.toFixed(1)} Z`;
}

/** An arrow pointing inward from `bearing` (the direction weather comes FROM). */
function inwardArrow(bearing, { colour, dashed, label, radius = 152 }) {
  const [x0, y0] = polar(bearing, radius);
  const [x1, y1] = polar(bearing, R_OUT + 9);
  const [hx, hy] = polar(bearing, R_OUT + 9);
  const left = polar(bearing + 7, R_OUT + 24);
  const right = polar(bearing - 7, R_OUT + 24);
  const [lx, ly] = polar(bearing, radius + 13);
  return `
    <line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"
      stroke="${colour}" stroke-width="2" ${dashed ? 'stroke-dasharray="4 3"' : ''} opacity=".95"/>
    <path d="M${hx.toFixed(1)},${hy.toFixed(1)} L${left[0].toFixed(1)},${left[1].toFixed(1)}
             L${right[0].toFixed(1)},${right[1].toFixed(1)} Z" fill="${colour}"/>
    <text x="${lx.toFixed(1)}" y="${(ly + 3).toFixed(1)}" fill="${colour}" font-size="9"
      font-family="ui-monospace,monospace" text-anchor="middle">${label}</text>`;
}

/**
 * @param ranked  [{ side, cond }] from rankSides
 * @param opts    { selectedId, wx }
 */
export function shelterRose(ranked, opts = {}) {
  const { selectedId, wx } = opts;

  const arcs = ranked.map(({ side, cond }) => {
    const lvl = cond ? cond.shelter.level : 2;
    const on = side.id === selectedId;
    const a0 = side.aspect - 44, a1 = side.aspect + 44;
    const [tx, ty] = polar(side.aspect, (R_IN + R_OUT) / 2);
    const short = { north: 'N', east: 'E', south: 'S', west: 'W' }[side.id] ?? '';
    return `<g class="rs ${on ? 'on' : ''}" data-side="${side.id}" tabindex="0" role="button"
        aria-label="${side.name}, ${cond ? cond.shelter.label : 'no forecast'}">
      <path d="${sector(a0, a1, R_IN, R_OUT)}" fill="${SHELTER_FILL[lvl]}"
        opacity="${on ? Math.min(1, SHELTER_OPACITY[lvl] + 0.15) : SHELTER_OPACITY[lvl] * 0.55}"
        stroke="${on ? 'var(--paper)' : 'transparent'}" stroke-width="1.5"/>
      <text x="${tx.toFixed(1)}" y="${(ty - 3).toFixed(1)}" text-anchor="middle"
        font-size="15" font-weight="700" font-family="ui-monospace,monospace"
        fill="${lvl >= 2 ? '#08121C' : 'var(--paper)'}">${short}</text>
      <text x="${tx.toFixed(1)}" y="${(ty + 12).toFixed(1)}" text-anchor="middle"
        font-size="10" font-family="ui-monospace,monospace"
        fill="${lvl >= 2 ? '#08121C' : 'var(--paper)'}" opacity=".85">${
          cond ? cond.combinedSeaM.toFixed(1) + 'm' : '—'}</text>
    </g>`;
  }).join('');

  // Aotea, schematically: long axis NNW-SSE.
  const island = `<g transform="translate(${CX},${CY}) rotate(-22)">
    <ellipse rx="20" ry="46" fill="var(--shoal)" stroke="var(--buff)" stroke-width="1.4" opacity=".95"/>
    <ellipse rx="20" ry="46" fill="none" stroke="var(--buff)" stroke-width="0.5" opacity=".4"
      transform="scale(1.18)"/>
  </g>
  <text x="${CX}" y="${CY + 4}" text-anchor="middle" font-size="9" fill="var(--buff)"
    font-family="ui-monospace,monospace" opacity=".9" transform="rotate(-22 ${CX} ${CY})">AOTEA</text>`;

  const arrows = wx
    ? (wx.windFromDeg !== undefined
        ? inwardArrow(wx.windFromDeg, {
            colour: 'var(--caution)',
            label: `${Math.round(wx.windSpeedKt ?? 0)}kt`,
          })
        : '') +
      (wx.swellFromDeg !== undefined && (wx.swellHeightM ?? 0) > 0.15
        ? inwardArrow(wx.swellFromDeg, {
            colour: 'var(--dim)', dashed: true, radius: 138,
            label: `${(wx.swellHeightM ?? 0).toFixed(1)}m`,
          })
        : '')
    : '';

  const compass = ['N', 'E', 'S', 'W'].map((c, i) => {
    const [x, y] = polar(i * 90, 160);
    return `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="middle" font-size="9"
      fill="var(--dim)" font-family="ui-monospace,monospace" opacity=".5">${c}</text>`;
  }).join('');

  return `<svg viewBox="0 0 340 336" class="roseSvg" role="group" aria-label="Shelter by coast">
    ${compass}${arcs}${island}${arrows}</svg>`;
}
