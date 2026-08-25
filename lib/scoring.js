/**
 * The scoring engine.
 *
 * Design decisions worth defending:
 *
 * 1. WEIGHTED GEOMETRIC MEAN, not arithmetic. With an arithmetic mean, five
 *    good factors drown out one catastrophic factor and you get a comfortable
 *    7/10 for a spot that is currently unfishable. Geometric means one
 *    near-zero factor sinks the result, which is how fishing actually behaves.
 *
 * 2. NO ABSOLUTE SCORE IS DISPLAYED until personal history exists. The engine
 *    computes a 0-1 number internally, but `band` and `rank` are what the UI
 *    shows. A "9.1/10" on day one would be a claim about the universe of
 *    fishing days that nothing in this system can support.
 *
 * 3. EVERY RESULT CARRIES ITS DRIVERS, positive and negative. Contribution is
 *    computed in log space, consistent with the geometric combination, so the
 *    stated reasons are the actual mathematical reasons rather than a
 *    plausible narrative attached afterwards.
 *
 * 4. A RESULT WITH NO NEGATIVES IS SUSPICIOUS. Where any factor sits below
 *    neutral it is surfaced, even when the overall result is strong.
 */
import { evaluateCurve } from "./species.js";
/**
 * PROVISIONAL band edges.
 *
 * These are guesses, and the demonstration run shows they saturate: on a good
 * summer morning almost everything lands in the top band, which makes the band
 * carry no information. Band edges cannot be chosen a priori — they have to be
 * set from the actual distribution of scores across a full year of real
 * conditions, so that "exceptional" means something like the top few per cent
 * of days rather than "nothing is obviously wrong".
 *
 * That calibration is blocked on Open-Meteo ingestion. Until then, prefer
 * `rank` over `band` in any UI, and treat the band as a rough sort key.
 */
const BAND_EDGES = [
    [0.75, 'exceptional'],
    [0.6, 'strong'],
    [0.45, 'good'],
    [0.28, 'fair'],
];
export function bandFor(score) {
    for (const [edge, band] of BAND_EDGES)
        if (score >= edge)
            return band;
    return 'poor';
}
/** Resolve a profile feature key to a value from the contexts. */
function resolveInput(key, spot, moment) {
    switch (key) {
        case 'depth':
            return spot.depthM;
        case 'slope':
            return spot.slopeDeg;
        case 'seabed':
            return spot.seabed;
        case 'structure':
            return spot.distToStructureM;
        case 'tidalMovement':
            return moment.tidalMovement;
        case 'current':
            return Math.min(1, moment.tidalMovement * (spot.currentAmplification ?? 1));
        case 'lowLight':
            return moment.lowLight;
        case 'sst':
            return moment.sstC;
        case 'windSea':
            return moment.windSeaM;
        case 'pressureTrend':
            return moment.pressureTrend;
        case 'driftControl':
            return moment.driftControl;
        default:
            return undefined;
    }
}
function evaluateGroup(specs, spot, moment) {
    const drivers = [];
    const missing = [];
    let sumW = 0;
    let sumWLn = 0;
    let assumptionWeight = 0;
    for (const [key, spec] of Object.entries(specs)) {
        const raw = resolveInput(key, spot, moment);
        if (raw === undefined || raw === null) {
            missing.push(spec.label);
            continue;
        }
        // Special case: structure distance uses a symmetric trapezoid about zero,
        // so feed it the negated distance to get "closer is better".
        const value = key === 'structure' && typeof raw === 'number' ? -Math.abs(raw) : raw;
        // Floor at a small epsilon so one zero does not annihilate the log.
        const s = Math.max(0.02, evaluateCurve(spec.curve, value));
        sumW += spec.weight;
        sumWLn += spec.weight * Math.log(s);
        if (spec.provenance === 'assumption')
            assumptionWeight += spec.weight;
        drivers.push({
            key,
            label: spec.label,
            suitability: s,
            contribution: 0, // filled below, once the mean is known
            provenance: spec.provenance,
            note: spec.note,
        });
    }
    if (sumW === 0) {
        return { score: 0.5, drivers: [], missing, assumptionWeight: 0, totalWeight: 0 };
    }
    const meanLn = sumWLn / sumW;
    const score = Math.exp(meanLn);
    // Contribution is the weighted log-deviation from the group mean. This is
    // the actual arithmetic of the geometric combination, so the explanation and
    // the score cannot drift apart.
    for (const d of drivers) {
        const spec = specs[d.key];
        d.contribution = (spec.weight / sumW) * (Math.log(d.suitability) - meanLn);
    }
    return { score, drivers, missing, assumptionWeight, totalWeight: sumW };
}
function checkGates(profile, spot, moment) {
    const g = profile.gates;
    if (!g)
        return [];
    const out = [];
    if (g.minSstC !== undefined && moment.sstC !== undefined && moment.sstC < g.minSstC) {
        out.push(`Water at ${moment.sstC.toFixed(1)}C is below the ${g.minSstC}C threshold`);
    }
    if (g.maxSstC !== undefined && moment.sstC !== undefined && moment.sstC > g.maxSstC) {
        out.push(`Water at ${moment.sstC.toFixed(1)}C is above the ${g.maxSstC}C threshold`);
    }
    if (g.minDepthM !== undefined && spot.depthM < g.minDepthM) {
        out.push(`${spot.depthM} m is shallower than this species holds`);
    }
    if (g.maxDepthM !== undefined && spot.depthM > g.maxDepthM) {
        out.push(`${spot.depthM} m is deeper than this species holds`);
    }
    return out;
}
/**
 * Confidence reflects how much the result can be trusted, not how high it is.
 *
 * Deliberately pessimistic while there is no personal catch history: every
 * weight in the model is currently a prior, and priors that have never been
 * tested against outcomes do not earn high confidence however carefully they
 * were chosen.
 */
function confidenceFor(missingCount, assumptionShare, personalSessions) {
    if (missingCount >= 3 || assumptionShare > 0.4)
        return 'low';
    if (personalSessions >= 30 && missingCount === 0 && assumptionShare < 0.2) {
        return 'high';
    }
    if (personalSessions >= 8 && missingCount <= 1)
        return 'medium';
    return 'low';
}
export function assess(profile, spot, moment, options = {}) {
    const { personalSessions = 0, maxDrivers = 4 } = options;
    const gatedBy = checkGates(profile, spot, moment);
    const habitat = evaluateGroup(profile.habitat, spot, moment);
    const conditions = evaluateGroup(profile.conditions, spot, moment);
    const seasonal = profile.monthMultiplier[moment.month - 1] ?? 1;
    // Habitat is the slower-moving term, conditions the faster one, so
    // conditions carry more of the weight for a "should I go today" question.
    const raw = Math.pow(habitat.score, 0.4) * Math.pow(conditions.score, 0.6) * seasonal;
    const score = gatedBy.length ? 0 : Math.min(1, raw);
    const allDrivers = [...habitat.drivers, ...conditions.drivers];
    const positives = allDrivers
        .filter((d) => d.contribution > 0.001)
        .sort((a, b) => b.contribution - a.contribution)
        .slice(0, maxDrivers);
    const negatives = allDrivers
        .filter((d) => d.contribution < -0.001)
        .sort((a, b) => a.contribution - b.contribution)
        .slice(0, maxDrivers);
    const totalWeight = habitat.totalWeight + conditions.totalWeight;
    const assumptionShare = totalWeight === 0
        ? 1
        : (habitat.assumptionWeight + conditions.assumptionWeight) / totalWeight;
    const missingInputs = [...habitat.missing, ...conditions.missing];
    // A seasonal multiplier well below 1 is a real negative and belongs in the
    // explanation, not buried in the arithmetic.
    if (seasonal < 0.75) {
        negatives.push({
            key: 'season',
            label: 'Season',
            suitability: seasonal,
            contribution: Math.log(seasonal),
            provenance: 'localKnowledge',
            note: 'Outside this species\' strongest months',
        });
        negatives.sort((a, b) => a.contribution - b.contribution);
    }
    return {
        speciesId: profile.id,
        speciesName: profile.name,
        spotId: spot.id,
        spotName: spot.name,
        score,
        band: gatedBy.length ? 'poor' : bandFor(score),
        confidence: confidenceFor(missingInputs.length, assumptionShare, personalSessions),
        positives,
        negatives: negatives.slice(0, maxDrivers),
        gatedBy,
        suggestedMethods: profile.methods,
        depthRangeM: profile.typicalDepthM,
        assumptionShare,
        missingInputs,
    };
}
/**
 * Rank species and spots for a single trip mode.
 *
 * CROSS-MODE RANKING IS A CATEGORY ERROR and this function will not do it.
 * "Bluenose at the shelf edge" and "snapper on the inshore reef" are not
 * competing options on a given morning — they are different trips, different
 * fuel, different gear, different weather thresholds. Scoring them against each
 * other produces a number with no decision attached to it.
 *
 * It also produces a structural bias. Deep species have few condition factors
 * and most sit near 1 whenever you can physically get there, so they win a
 * combined ranking almost every day while telling you nothing. The fix is not
 * to reweight them — it is to stop asking the wrong question.
 *
 * Choose the mode first (which is a decision about the day, not the fish),
 * then rank within it.
 */
export function rankOptions(profiles, spots, moment, mode, options = {}) {
    const out = [];
    for (const p of profiles) {
        if (p.mode !== mode)
            continue;
        for (const s of spots) {
            const a = assess(p, s, moment, options);
            if (!a.gatedBy.length)
                out.push(a);
        }
    }
    return out.sort((a, b) => b.score - a.score);
}
/**
 * Rank every mode separately, which is what a home screen actually needs.
 */
export function rankByMode(profiles, spots, moment, options = {}) {
    return {
        inshore: rankOptions(profiles, spots, moment, 'inshore', options),
        deep: rankOptions(profiles, spots, moment, 'deep', options),
        game: rankOptions(profiles, spots, moment, 'game', options),
    };
}
/** Human-readable one-liner. Deliberately avoids stating a numeric score. */
export function summarise(a) {
    const cap = a.band[0].toUpperCase() + a.band.slice(1);
    return `${a.speciesName} at ${a.spotName} — ${cap} (confidence: ${a.confidence})`;
}
