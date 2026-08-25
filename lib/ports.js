/**
 * Port data transcribed from the LINZ Secondary Ports Table 2026-27.
 *
 * Source: NZNA_Secondary-ports-2026-27.csv
 *   https://www.linz.govt.nz/products-services/tides-and-tidal-streams/tide-predictions
 * Licence: Creative Commons Attribution 4.0 (LINZ Data Service / LINZ).
 *
 * IMPORTANT — the Great Barrier Island / Aotea secondary ports are referenced
 * to MARSDEN POINT, not to Auckland. They appear under the Marsden Point block
 * of the secondary ports table. This is verified in the test suite by
 * recomputing each published range ratio from the tabulated levels: the values
 * reproduce against Marsden Point and do not reproduce against Auckland.
 *
 * Assuming Auckland would introduce an error of roughly 20-50 minutes in every
 * tide time at Aotea, plus a height error, with no obvious symptom.
 *
 * These are not official tide tables as specified in Maritime Rules Part 25.
 * Not for navigation.
 */
/** Parse the LINZ 'hhmm' signed offset notation, e.g. '-0035', to minutes. */
export function parseOffset(hhmm) {
    const m = /^([+-]?)(\d{2})(\d{2})$/.exec(hhmm.trim());
    if (!m)
        throw new SyntaxError(`Unparseable LINZ time offset: "${hhmm}"`);
    const sign = m[1] === '-' ? -1 : 1;
    return sign * (Number(m[2]) * 60 + Number(m[3]));
}
export const MARSDEN_POINT = {
    id: '6394',
    name: 'Marsden Point',
    lat: -(35 + 50 / 60),
    lon: 174 + 30 / 60,
    levels: { mhws: 2.7, mhwn: 2.3, mlwn: 0.9, mlws: 0.5, msl: 1.63 },
};
/**
 * Included only so the test suite can demonstrate that Auckland is the wrong
 * standard port for Aotea. Auckland remains correct for the inner Gulf.
 */
export const AUCKLAND = {
    id: '6400',
    name: 'Auckland',
    lat: -(36 + 51 / 60),
    lon: 174 + 46 / 60,
    levels: { mhws: 3.3, mhwn: 2.8, mlwn: 1.0, mlws: 0.5, msl: 1.94 },
};
export const STANDARD_PORTS = {
    [MARSDEN_POINT.id]: MARSDEN_POINT,
    [AUCKLAND.id]: AUCKLAND,
};
/** Great Barrier Island / Aotea. All referenced to Marsden Point. */
export const TRYPHENA = {
    id: '6407',
    name: 'Tryphena',
    lat: -(36 + 19 / 60),
    lon: 175 + 29 / 60,
    standardPortId: '6394',
    hwOffsetMin: parseOffset('-0029'),
    lwOffsetMin: parseOffset('-0025'),
    hwOffsetRangeMin: [parseOffset('-0054'), parseOffset('-0004')],
    lwOffsetRangeMin: [parseOffset('-0048'), parseOffset('-0002')],
    levels: { mhws: 2.6, mhwn: 2.2, mlwn: 0.9, mlws: 0.4, msl: 1.5 },
    rangeRatio: 1.0,
};
export const NAGLE_COVE = {
    id: '6406',
    name: 'Nagle Cove',
    lat: -(36 + 9 / 60),
    lon: 175 + 19 / 60,
    standardPortId: '6394',
    hwOffsetMin: parseOffset('-0031'),
    lwOffsetMin: parseOffset('-0027'),
    hwOffsetRangeMin: [parseOffset('-0058'), parseOffset('-0011')],
    lwOffsetRangeMin: [parseOffset('-0053'), parseOffset('-0005')],
    levels: { mhws: 2.6, mhwn: 2.1, mlwn: 0.9, mlws: 0.4, msl: 1.5 },
    rangeRatio: 1.0,
};
export const KOROTITI_BAY = {
    id: '6407a',
    name: 'Korotiti Bay',
    lat: -(36 + 11 / 60),
    lon: 175 + 29 / 60,
    standardPortId: '6394',
    hwOffsetMin: parseOffset('-0035'),
    lwOffsetMin: parseOffset('-0030'),
    hwOffsetRangeMin: [parseOffset('-0042'), parseOffset('-0024')],
    lwOffsetRangeMin: [parseOffset('-0037'), parseOffset('-0022')],
    levels: { mhws: 2.4, mhwn: 2.1, mlwn: 0.9, mlws: 0.5, msl: 1.5 },
    rangeRatio: 0.86,
};
/** Relevant to the Colville Channel crossing, also Marsden Point referenced. */
export const PORT_CHARLES = {
    id: '6409',
    name: 'Port Charles',
    lat: -(36 + 31 / 60),
    lon: 175 + 28 / 60,
    standardPortId: '6394',
    hwOffsetMin: parseOffset('-0039'),
    lwOffsetMin: parseOffset('-0035'),
    hwOffsetRangeMin: [parseOffset('-0059'), parseOffset('-0026')],
    lwOffsetRangeMin: [parseOffset('-0055'), parseOffset('-0021')],
    levels: { mhws: 2.3, mhwn: 1.9, mlwn: 0.6, mlws: 0.2, msl: 1.3 },
    rangeRatio: 0.95,
};
export const PORT_JACKSON = {
    id: '6408',
    name: 'Port Jackson',
    lat: -(36 + 29 / 60),
    lon: 175 + 20 / 60,
    standardPortId: '6394',
    hwOffsetMin: parseOffset('-0037'),
    lwOffsetMin: parseOffset('-0032'),
    hwOffsetRangeMin: [parseOffset('-0057'), parseOffset('-0020')],
    lwOffsetRangeMin: [parseOffset('-0053'), parseOffset('-0015')],
    levels: { mhws: 2.7, mhwn: 2.0, mlwn: 0.9, mlws: 0.1, msl: 1.4 },
    rangeRatio: 1.18,
};
/** Offshore reference to the north, useful for the outer gamefish grounds. */
export const BURGESS_ISLAND = {
    id: '6396',
    name: 'Burgess Island (Pokohinu)',
    lat: -(35 + 54 / 60),
    lon: 175 + 7 / 60,
    standardPortId: '6394',
    hwOffsetMin: parseOffset('-0024'),
    lwOffsetMin: parseOffset('-0020'),
    hwOffsetRangeMin: [parseOffset('-0054'), parseOffset('0000')],
    lwOffsetRangeMin: [parseOffset('-0051'), parseOffset('+0002')],
    levels: { mhws: 2.4, mhwn: 2.0, mlwn: 0.9, mlws: 0.4, msl: 1.4 },
    rangeRatio: 0.91,
};
export const AOTEA_PORTS = [
    TRYPHENA,
    NAGLE_COVE,
    KOROTITI_BAY,
    PORT_CHARLES,
    PORT_JACKSON,
    BURGESS_ISLAND,
];
/** Nearest tide reference for an arbitrary position, by great-circle distance. */
export function nearestPort(lat, lon, ports = AOTEA_PORTS) {
    const R = 6371;
    const rad = (d) => (d * Math.PI) / 180;
    let best = ports[0];
    let bestD = Infinity;
    for (const p of ports) {
        const dLat = rad(p.lat - lat);
        const dLon = rad(p.lon - lon);
        const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(rad(lat)) * Math.cos(rad(p.lat)) * Math.sin(dLon / 2) ** 2;
        const d = 2 * R * Math.asin(Math.sqrt(a));
        if (d < bestD) {
            bestD = d;
            best = p;
        }
    }
    return best;
}
/** Half-width of the published high water offset spread, in minutes. */
export function timingUncertaintyMin(port) {
    const [lo, hi] = port.hwOffsetRangeMin;
    return (hi - lo) / 2;
}
/**
 * The most timing-reliable reference near a position.
 *
 * Nearest is not always best: Korotiti Bay's offset spread is +/-9 minutes
 * against Tryphena's +/-25, so for timing-critical windows on the northern
 * half of the island Korotiti is the better reference despite Tryphena being
 * the obvious choice.
 */
export function mostReliablePort(ports = AOTEA_PORTS) {
    return [...ports].sort((a, b) => timingUncertaintyMin(a) - timingUncertaintyMin(b))[0];
}
