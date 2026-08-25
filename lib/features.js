/**
 * Tidal feature extraction.
 *
 * This is the layer the fishing scoring engine consumes. The important design
 * decision here is that `rateNormalised` — not tide height, and not "hours from
 * high water" — is the primary tidal term.
 *
 * Anglers describe tide in terms of height and phase ("first half of the
 * run-in"), but the mechanism that concentrates bait and triggers feeding is
 * water movement. Movement peaks at mid-tide and is zero at both extremes.
 * Deriving it analytically means the model tracks the mechanism directly rather
 * than a proxy for it, and it falls out of the almanac curve for free.
 */
import { heightBetween, peakRate, rateBetween, toDecimalHours, withinTolerance, } from "./almanac.js";
import { timingUncertaintyMin } from "./ports.js";
/** Find the extremes immediately before and after `time`. */
function bracket(extremes, time) {
    for (let i = 0; i < extremes.length - 1; i++) {
        if (extremes[i].time <= time && time <= extremes[i + 1].time) {
            return [extremes[i], extremes[i + 1]];
        }
    }
    throw new RangeError('Time falls outside the supplied tide predictions. Extend the range by at ' +
        'least one extreme either side of the window of interest.');
}
/**
 * Signed hours to the nearest high water. Negative before HW, positive after.
 */
function hoursFromNearestHW(extremes, time) {
    let best = Infinity;
    for (const e of extremes) {
        if (e.kind !== 'HW')
            continue;
        const delta = (time - e.time) / 3_600_000;
        if (Math.abs(delta) < Math.abs(best))
            best = delta;
    }
    if (!Number.isFinite(best)) {
        throw new RangeError('No high water in the supplied predictions');
    }
    return best;
}
/**
 * Spring/neap position derived from the port's own tabulated levels rather
 * than from moon phase. 0 at mean neap range, 1 at mean spring range.
 *
 * Using the local range rather than lunar phase avoids double-counting: the
 * moon's influence on fishing is mediated by water movement, which this and
 * `rateNormalised` already capture.
 */
function springNeapIndex(port, segmentRange) {
    const springRange = port.levels.mhws - port.levels.mlws;
    const neapRange = port.levels.mhwn - port.levels.mlwn;
    if (springRange === neapRange)
        return 0.5;
    const idx = (segmentRange - neapRange) / (springRange - neapRange);
    return Math.min(1, Math.max(0, idx));
}
/**
 * Compute tidal features at an instant.
 *
 * @param extremes Predicted extremes for the port, spanning `time` with at
 *                 least one extreme either side.
 * @param port     The port the extremes belong to, for spring/neap scaling.
 * @param time     Epoch milliseconds.
 */
export function tideFeaturesAt(extremes, port, time) {
    const [prev, next] = bracket(extremes, time);
    const t = toDecimalHours(time);
    const t1 = toDecimalHours(prev.time);
    const t2 = toDecimalHours(next.time);
    const h1 = prev.height;
    const h2 = next.height;
    const height = heightBetween(t, t1, h1, t2, h2);
    const rate = rateBetween(t, t1, h1, t2, h2);
    const maxRate = peakRate(t1, h1, t2, h2);
    const segmentRange = Math.abs(h2 - h1);
    const rising = h2 > h1;
    const lowH = rising ? h1 : h2;
    // Propagate the port's published offset spread into a height uncertainty.
    // |dh/dt| * dt is the first-order error: largest at mid-tide where the water
    // is moving fastest, near zero at slack. This is why a window stated to the
    // minute is overconfident at Tryphena but defensible at Korotiti Bay.
    const uncertaintyMin = timingUncertaintyMin(port);
    const heightUncertaintyM = Math.abs(rate) * (uncertaintyMin / 60);
    return {
        time,
        height,
        rate,
        rateNormalised: maxRate === 0 ? 0 : Math.min(1, Math.abs(rate) / maxRate),
        direction: rising ? 'flood' : 'ebb',
        segmentProgress: t2 === t1 ? 0 : (t - t1) / (t2 - t1),
        pctOfRange: segmentRange === 0 ? 0 : (height - lowH) / segmentRange,
        hoursFromHW: hoursFromNearestHW(extremes, time),
        segmentRange,
        springNeapIndex: springNeapIndex(port, segmentRange),
        withinAlmanacTolerance: withinTolerance(t2 - t1),
        timingUncertaintyMin: uncertaintyMin,
        heightUncertaintyM,
    };
}
/**
 * Sample features across a window, for the conditions timeline and for finding
 * fishing windows.
 *
 * @param stepMinutes Sampling interval. 10 minutes matches the finest interval
 *                    LINZ themselves publish and is well inside the accuracy of
 *                    the underlying predictions.
 */
export function tideSeries(extremes, port, from, to, stepMinutes = 10) {
    const step = stepMinutes * 60_000;
    const out = [];
    for (let t = from; t <= to; t += step) {
        out.push(tideFeaturesAt(extremes, port, t));
    }
    return out;
}
