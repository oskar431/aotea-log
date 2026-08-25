/**
 * The catch and session data model.
 *
 * This schema encodes four decisions that are expensive to change later,
 * because every record written under the wrong shape inherits the mistake.
 *
 * 1. THE SESSION IS THE UNIT, NOT THE CATCH. A catch cannot exist without a
 *    parent session. This is the structural difference between this log and
 *    every social fishing app: those record successes, which is pure
 *    survivorship bias. A blank session is a complete, valid, valuable record.
 *
 * 2. EFFORT IS MANDATORY AND SEGMENTED. "I caught nothing" is uninterpretable
 *    without "I fished 40 minutes in the wrong place" versus "I worked it hard
 *    for four hours". Effort is recorded in segments, each with its own target
 *    species, so catch-per-hour has the correct denominator. If you spend three
 *    hours on kingfish and one on snapper, snapper CPUE divides by one hour.
 *
 * 3. CONDITIONS ARE SNAPSHOTTED, AND THE SNAPSHOT KNOWS WHERE IT CAME FROM.
 *    A value observed live at the moment of capture is stronger evidence than
 *    one backfilled from a forecast archive afterwards. The learning layer must
 *    be able to tell them apart, so `source` is not optional.
 *
 * 4. EVERY RECORD IS VERSIONED. Profiles and derived fields will change. Raw
 *    observations must survive that intact, which means never overwriting a
 *    logged value with a recomputed one.
 */
export const SCHEMA_VERSION = 1;
/** Plausibility bounds. Warnings, not errors — records of unusual fish exist. */
const LENGTH_BOUNDS = {
    snapper: [15, 110],
    kingfish: [40, 180],
    hapuku: [40, 180],
    bass: [50, 200],
    bluenose: [30, 140],
};
export function validateCatch(c, session) {
    const issues = [];
    if (c.sessionId !== session.id) {
        issues.push({ severity: 'error', field: 'sessionId', message: 'Catch belongs to a different session' });
    }
    if (!session.segments.some((s) => s.id === c.segmentId)) {
        issues.push({ severity: 'error', field: 'segmentId', message: 'Catch references an unknown effort segment' });
    }
    if (c.time < session.startTime) {
        issues.push({ severity: 'error', field: 'time', message: 'Catch recorded before the session started' });
    }
    if (session.endTime !== undefined && c.time > session.endTime) {
        issues.push({ severity: 'error', field: 'time', message: 'Catch recorded after the session ended' });
    }
    const bounds = LENGTH_BOUNDS[c.speciesId];
    if (c.lengthCm !== undefined && bounds) {
        if (c.lengthCm < bounds[0] || c.lengthCm > bounds[1]) {
            issues.push({
                severity: 'warning',
                field: 'lengthCm',
                message: `${c.lengthCm} cm is outside the usual ${bounds[0]}-${bounds[1]} cm range for ${c.speciesId}`,
            });
        }
    }
    if (c.weightKg !== undefined && c.lengthCm !== undefined) {
        // Very loose condition-factor check; catches transposed digits.
        const implied = (c.weightKg * 100_000) / c.lengthCm ** 3;
        if (implied < 0.5 || implied > 5) {
            issues.push({
                severity: 'warning',
                field: 'weightKg',
                message: 'Weight and length are inconsistent — check for a typo',
            });
        }
    }
    return issues;
}
export function validateSession(s) {
    const issues = [];
    if (s.segments.length === 0) {
        issues.push({
            severity: 'error',
            field: 'segments',
            message: 'A session must have at least one effort segment — effort is what makes a blank interpretable',
        });
    }
    if (s.endTime !== undefined && s.endTime < s.startTime) {
        issues.push({ severity: 'error', field: 'endTime', message: 'Session ends before it starts' });
    }
    const sorted = [...s.segments].sort((a, b) => a.startTime - b.startTime);
    for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        if (prev.endTime !== undefined && sorted[i].startTime < prev.endTime) {
            issues.push({
                severity: 'warning',
                field: 'segments',
                message: 'Effort segments overlap — hours will be double-counted',
            });
            break;
        }
    }
    return issues;
}
