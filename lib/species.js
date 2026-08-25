/**
 * Species profiles and suitability curves.
 *
 * Every parameter carries a `provenance` tag. This is the single most
 * important convention in the file. It records whether a number came from
 * published research, from local fishing knowledge, or from a guess — which
 * means the model can be audited, and the Bayesian layer later knows which
 * priors to hold loosely and which to defend.
 *
 * A parameter tagged `assumption` that survives 200 sessions unchanged is a
 * parameter nobody ever checked. Tagging makes that visible instead of letting
 * invented numbers acquire authority through repetition.
 */
/** Evaluate a curve, returning suitability in [0, 1]. */
export function evaluateCurve(curve, x) {
    if (curve.kind === 'categorical') {
        return curve.weights[String(x)] ?? 0.3;
    }
    const v = typeof x === 'number' ? x : Number(x);
    if (!Number.isFinite(v))
        return 0.5; // unknown input is neutral, not zero
    switch (curve.kind) {
        case 'trapezoid': {
            const { a, b, c, d } = curve;
            if (v <= a || v >= d)
                return 0;
            if (v >= b && v <= c)
                return 1;
            if (v < b)
                return (v - a) / (b - a);
            return (d - v) / (d - c);
        }
        case 'gaussian': {
            const z = (v - curve.centre) / curve.width;
            return Math.exp(-0.5 * z * z);
        }
        case 'ramp': {
            const rise = 1 / (1 + Math.exp(-curve.k * (v - curve.x50)));
            if (curve.ceiling === undefined)
                return rise;
            const fall = v <= curve.ceiling
                ? 1
                : Math.max(0, 1 - (v - curve.ceiling) / (curve.ceiling * 0.25));
            return rise * fall;
        }
        case 'penaltyAbove':
            return v <= curve.threshold
                ? 1
                : Math.max(0, 1 - (v - curve.threshold) * curve.slope);
        case 'linear': {
            const t = (v - curve.min) / (curve.max - curve.min);
            return Math.min(1, Math.max(0, t));
        }
    }
}
/* ------------------------------------------------------------------ */
/* Profiles                                                            */
/* ------------------------------------------------------------------ */
export const SNAPPER = {
    id: 'snapper',
    name: 'Snapper',
    maoriName: 'Tāmure',
    version: '1.0',
    mode: 'inshore',
    typicalDepthM: [15, 45],
    habitat: {
        depth: {
            curve: { kind: 'trapezoid', a: 5, b: 15, c: 45, d: 80 },
            weight: 1.0,
            provenance: 'localKnowledge',
            label: 'Depth',
        },
        seabed: {
            curve: {
                kind: 'categorical',
                weights: { reefEdge: 1.0, foul: 0.9, sand: 0.75, mud: 0.65, reef: 0.85 },
            },
            weight: 0.8,
            provenance: 'localKnowledge',
            label: 'Bottom type',
        },
    },
    conditions: {
        sst: {
            curve: { kind: 'ramp', x50: 16.5, k: 0.8, ceiling: 23 },
            weight: 0.8,
            provenance: 'literature',
            label: 'Water temperature',
            note: 'Feeding declines below 20C and ceases below 10C (Parsons et al. 2014 review)',
        },
        tidalMovement: {
            curve: { kind: 'trapezoid', a: 0.1, b: 0.4, c: 1.0, d: 1.01 },
            weight: 0.9,
            provenance: 'localKnowledge',
            label: 'Tidal flow',
        },
        lowLight: {
            curve: { kind: 'linear', min: 0, max: 1 },
            weight: 0.7,
            provenance: 'localKnowledge',
            label: 'Low light',
        },
        windSea: {
            curve: { kind: 'penaltyAbove', threshold: 0.8, slope: 0.5 },
            weight: 0.5,
            provenance: 'assumption',
            label: 'Sea state',
            note: 'Presentation and boat control, not fish behaviour',
        },
        pressureTrend: {
            curve: { kind: 'gaussian', centre: 0, width: 4 },
            weight: 0.1,
            provenance: 'assumption',
            label: 'Pressure trend',
            note: 'Weather-regime proxy only. Low weight by design — no evidence of direct effect.',
        },
    },
    monthMultiplier: [1.0, 1.0, 0.95, 0.85, 0.7, 0.55, 0.5, 0.55, 0.75, 0.95, 1.0, 1.0],
    gates: { minSstC: 11, maxDepthM: 90 },
    excluded: {
        moonPhase: 'Mechanism is tidal range, already captured by springNeapIndex',
        solunar: 'No measured effect on CPUE (Springer Nature 2023)',
    },
    methods: ['Soft plastics on the drift', 'Stray-line with berley', 'Slow-jig'],
};
export const KINGFISH = {
    id: 'kingfish',
    name: 'Kingfish',
    maoriName: 'Haku',
    version: '1.0',
    mode: 'inshore',
    typicalDepthM: [15, 50],
    habitat: {
        depth: {
            // Widened deep: winter fish hold deeper on the same structure rather
            // than leaving it. Shallow end kept, because summer fish still come up.
            curve: { kind: 'trapezoid', a: 5, b: 12, c: 55, d: 90 },
            weight: 0.7,
            provenance: 'localKnowledge',
            label: 'Depth',
        },
        structure: {
            // Symmetric about zero: the scoring layer feeds this the NEGATED distance
            // so that closer is better. Bounds must therefore run -400 -> +400, not
            // 400 -> 400, which evaluates to zero everywhere including on the mark.
            curve: { kind: 'trapezoid', a: -400, b: 0, c: 0, d: 400 },
            weight: 1.0,
            provenance: 'localKnowledge',
            label: 'Proximity to structure',
            note: 'Headlands, pinnacles, reef edges. Distance in metres.',
        },
        slope: {
            curve: { kind: 'ramp', x50: 8, k: 0.3 },
            weight: 0.8,
            provenance: 'localKnowledge',
            label: 'Bottom slope',
        },
    },
    conditions: {
        current: {
            curve: { kind: 'trapezoid', a: 0.25, b: 0.6, c: 1.0, d: 1.01 },
            weight: 1.0,
            provenance: 'localKnowledge',
            label: 'Current on structure',
            note: 'The dominant variable. Kingfish will feed at midday if the current is right.',
        },
        sst: {
            // Corrected from local observation at Aotea: kingfish are caught here
            // year round. The original curve came from range-extent literature
            // ("present in NZ waters through the summer months"), which describes
            // where the species reaches in summer, NOT when it is catchable at a
            // given place. Those are different claims and I conflated them.
            //
            // Warm water still helps — the fish are more active and higher in the
            // column — so temperature keeps a real but much gentler influence.
            curve: { kind: 'ramp', x50: 15.0, k: 0.45 },
            weight: 0.5,
            provenance: 'localKnowledge',
            label: 'Water temperature',
            note: 'Warmer water means more active fish, not the difference between present and absent',
        },
        lowLight: {
            curve: { kind: 'linear', min: 0, max: 1 },
            weight: 0.4,
            provenance: 'localKnowledge',
            label: 'Low light',
            note: 'Weighted well below snapper — current matters more than light',
        },
        windSea: {
            curve: { kind: 'penaltyAbove', threshold: 1.0, slope: 0.4 },
            weight: 0.4,
            provenance: 'assumption',
            label: 'Sea state',
        },
    },
    // Year round at Aotea. Winter is harder and the fish sit deeper, but they
    // are there — so the curve dips rather than collapsing. A multiplier near
    // zero says "do not bother", which is a claim this model has no business
    // making about a resident species.
    monthMultiplier: [1.0, 1.0, 0.97, 0.9, 0.8, 0.7, 0.65, 0.68, 0.75, 0.85, 0.95, 1.0],
    // No temperature gate. A gate means impossible, not harder. The old 15.5C
    // floor sat right on Aotea's winter sea temperature and silently deleted
    // kingfish from half the year.
    gates: undefined,
    excluded: {
        moonPhase: 'Mechanism is tidal range, already captured by springNeapIndex',
        solunar: 'No measured effect on CPUE',
    },
    methods: ['Live bait', 'Slow-trolled kahawai', 'Topwater stickbait', 'Mechanical jig'],
};
/**
 * Deep species share a structure: depth and bottom dominate, light and tide
 * barely matter, and the binding constraint is whether you can hold a drift.
 */
function deepProfile(id, name, depth, months, maoriName) {
    return {
        id,
        name,
        maoriName,
        version: '1.0',
        mode: 'deep',
        typicalDepthM: [depth[1], depth[2]],
        habitat: {
            depth: {
                curve: { kind: 'trapezoid', a: depth[0], b: depth[1], c: depth[2], d: depth[3] },
                weight: 1.0,
                provenance: 'localKnowledge',
                label: 'Depth',
            },
            slope: {
                curve: { kind: 'ramp', x50: 12, k: 0.25 },
                weight: 0.9,
                provenance: 'localKnowledge',
                label: 'Bottom slope',
                note: 'Shelf edge, pinnacles and deep foul',
            },
            seabed: {
                curve: {
                    kind: 'categorical',
                    weights: { foul: 1.0, reef: 0.95, reefEdge: 0.85, sand: 0.3, mud: 0.25 },
                },
                weight: 0.9,
                provenance: 'localKnowledge',
                label: 'Bottom type',
            },
        },
        conditions: {
            driftControl: {
                curve: { kind: 'linear', min: 0, max: 1 },
                weight: 1.0,
                provenance: 'localKnowledge',
                label: 'Drift control',
                note: 'Wind against current over deep water. The binding constraint on deep drops.',
            },
            windSea: {
                curve: { kind: 'penaltyAbove', threshold: 1.2, slope: 0.35 },
                weight: 0.7,
                provenance: 'assumption',
                label: 'Sea state',
            },
            tidalMovement: {
                curve: { kind: 'gaussian', centre: 0.5, width: 0.45 },
                weight: 0.3,
                provenance: 'assumption',
                label: 'Tidal flow',
                note: 'Weak preference for moderate flow — too much makes the drop unworkable',
            },
        },
        monthMultiplier: months,
        gates: { minDepthM: depth[0] },
        excluded: {
            lowLight: 'Negligible at these depths — no meaningful surface light penetration',
            moonPhase: 'No plausible mechanism at depth',
            solunar: 'No measured effect on CPUE',
        },
        methods: ['Dropper rig with large baits', 'Deep jig', 'Electric reel'],
    };
}
export const HAPUKU = deepProfile('hapuku', 'Hāpuku', [80, 120, 300, 450], [0.8, 0.8, 0.9, 1.0, 1.0, 1.0, 1.0, 1.0, 0.95, 0.9, 0.85, 0.8], 'Whāpuku');
export const BASS = deepProfile('bass', 'Bass', [150, 200, 400, 550], [0.85, 0.85, 0.9, 1.0, 1.0, 1.0, 1.0, 1.0, 0.95, 0.9, 0.85, 0.85]);
export const BLUENOSE = deepProfile('bluenose', 'Bluenose', [200, 250, 500, 700], [0.9, 0.9, 0.95, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 0.95, 0.9, 0.9], 'Matiri');
export const ALL_SPECIES = [
    SNAPPER,
    KINGFISH,
    HAPUKU,
    BASS,
    BLUENOSE,
];
/**
 * Gamefish are deliberately absent.
 *
 * Marlin and tuna are hunted on temperature fronts and current edges, which
 * requires sea surface temperature as a spatial GRADIENT across an area, not a
 * point value. Open-Meteo gives a point; Copernicus gives the field. Until that
 * ingestion exists, a gamefish score would be a seasonal calendar dressed up as
 * a forecast, which is exactly the failure mode this engine is built to avoid.
 */
export const GAMEFISH_PENDING = 'Requires SST gradient data (Copernicus) — not yet ingested';
export function speciesById(id) {
    const s = ALL_SPECIES.find((x) => x.id === id);
    if (!s)
        throw new Error(`Unknown species: ${id}`);
    return s;
}
