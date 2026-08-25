/**
 * Implementation of the tidal methods published in the New Zealand Nautical
 * Almanac 2026-27 (Toitu Te Whenua / LINZ), which are in turn reproduced with
 * permission from the Australian Hydrographic Service.
 *
 * Two methods are implemented:
 *
 *   1. "Method to Find Times or Heights OF High and Low Waters" — deriving
 *      secondary port extremes from a designated standard port.
 *
 *   2. "Method to Find Times or Heights BETWEEN High and Low Waters" — cosine
 *      interpolation between consecutive extremes.
 *
 * LINZ state that method 2 gives acceptable results provided the duration of
 * rise or fall is between 5 and 7 hours. `withinTolerance` exposes this.
 *
 * Source: https://www.linz.govt.nz/guidance/marine-information/tide-prediction-guidance/how-calculate-tide-times-and-heights
 */
const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;
/**
 * Height of tide at an intermediate time, by cosine interpolation.
 *
 *   h = h1 + (h2 - h1) * (cos A + 1) / 2
 *   A = pi * ((t - t1) / (t2 - t1) + 1)
 *
 * @param t  time of interest, decimal hours
 * @param t1 time of the preceding extreme, decimal hours
 * @param h1 height of the preceding extreme, metres
 * @param t2 time of the following extreme, decimal hours
 * @param h2 height of the following extreme, metres
 */
export function heightBetween(t, t1, h1, t2, h2) {
    if (t2 === t1)
        throw new RangeError('Consecutive extremes share a time');
    const A = Math.PI * ((t - t1) / (t2 - t1) + 1);
    return h1 + (h2 - h1) * ((Math.cos(A) + 1) / 2);
}
/**
 * Analytic derivative of `heightBetween`, in metres per hour.
 *
 *   dh/dt = -(h2 - h1) * sin(A) * pi / (2 * (t2 - t1))
 *
 * Zero at both extremes (slack), maximum magnitude at mid-tide. This is the
 * term that stands in for water movement, and it is deliberately derived
 * rather than approximated from the height curve numerically.
 */
export function rateBetween(t, t1, h1, t2, h2) {
    if (t2 === t1)
        throw new RangeError('Consecutive extremes share a time');
    const A = Math.PI * ((t - t1) / (t2 - t1) + 1);
    return (-(h2 - h1) * Math.sin(A) * Math.PI) / (2 * (t2 - t1));
}
/** Peak |rate| of a rise or fall segment, metres per hour. */
export function peakRate(t1, h1, t2, h2) {
    return (Math.abs(h2 - h1) * Math.PI) / (2 * Math.abs(t2 - t1));
}
/**
 * Time at which a given intermediate height occurs, decimal hours.
 *
 *   t = t1 + (t2 - t1) * (A / pi - 1)
 *   A = 2*pi - acos(2 * (h - h1) / (h2 - h1) - 1)
 *
 * Returns null when the height lies outside the segment.
 */
export function timeBetween(h, t1, h1, t2, h2) {
    if (h2 === h1)
        return null;
    const x = (2 * (h - h1)) / (h2 - h1) - 1;
    if (x < -1 || x > 1)
        return null;
    const A = 2 * Math.PI - Math.acos(x);
    return t1 + (t2 - t1) * (A / Math.PI - 1);
}
/**
 * LINZ tolerance note: the cosine method is stated to give acceptable results
 * provided the duration of rise or fall is between 5 and 7 hours.
 */
export function withinTolerance(durationHours) {
    const d = Math.abs(durationHours);
    return d >= 5 && d <= 7;
}
/**
 * Derive secondary port extremes from standard port extremes.
 *
 * Times: add the tabulated mean time difference (HW difference to high waters,
 * LW difference to low waters).
 *
 * Heights: subtract the standard port MSL, multiply by the range ratio, then
 * add the secondary port MSL. Seasonal variations are already present in the
 * standard port predictions and must not be applied again.
 */
export function deriveSecondaryExtremes(standardExtremes, standardPort, secondaryPort) {
    if (secondaryPort.standardPortId !== standardPort.id) {
        throw new Error(`${secondaryPort.name} is referenced to standard port ` +
            `${secondaryPort.standardPortId}, but ${standardPort.name} ` +
            `(${standardPort.id}) was supplied. Using the wrong standard port is ` +
            `a silent and substantial error.`);
    }
    const stdMsl = standardPort.levels.msl;
    const secMsl = secondaryPort.levels.msl;
    const ratio = secondaryPort.rangeRatio;
    return standardExtremes.map((e) => {
        const offsetMin = e.kind === 'HW' ? secondaryPort.hwOffsetMin : secondaryPort.lwOffsetMin;
        return {
            time: e.time + offsetMin * MS_PER_MINUTE,
            height: secMsl + (e.height - stdMsl) * ratio,
            kind: e.kind,
        };
    });
}
/**
 * Recompute a port's range ratio from its tabulated levels, for validation.
 * LINZ publish this rounded to 2dp; a mismatch means the wrong standard port
 * has been assigned.
 */
export function impliedRangeRatio(secondary, standard) {
    const secRange = secondary.levels.mhws - secondary.levels.mlws;
    const stdRange = standard.levels.mhws - standard.levels.mlws;
    return secRange / stdRange;
}
/** Convert epoch milliseconds to decimal hours since the Unix epoch. */
export function toDecimalHours(ms) {
    return ms / MS_PER_HOUR;
}
