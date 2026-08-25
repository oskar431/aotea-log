/**
 * Session lifecycle and derived metrics.
 *
 * The central function here is `cpueBySpecies`, and it is the reason the whole
 * schema is shaped the way it is.
 *
 * Naive catch-per-hour divides every species by total session time. That is
 * wrong and it is wrong in a direction that flatters you: if you spend three
 * hours on kingfish and one hour on snapper and take two snapper, naive CPUE
 * says 0.5 snapper/hour when the truth is 2.0. Every subsequent inference
 * about what conditions suit snapper is then built on a number that is four
 * times too small, and biased by how you happened to split your day.
 *
 * Segmenting effort by target fixes the denominator. It is the single most
 * important correctness property in the logging layer.
 */
import { SCHEMA_VERSION } from "./types.js";
const HOUR = 3_600_000;
let counter = 0;
/** Monotonic, collision-free within a device. Replace with UUIDv7 in the app. */
export function newId(prefix) {
    counter += 1;
    return `${prefix}_${Date.now().toString(36)}_${counter.toString(36)}`;
}
/**
 * START FISHING.
 *
 * Opens a session with one implicit effort segment, so a blank session is a
 * complete record from the first tap without any further input.
 */
export function startSession(input = {}) {
    const time = input.time ?? Date.now();
    return {
        id: newId('ses'),
        schemaVersion: SCHEMA_VERSION,
        startTime: time,
        launchSiteId: input.launchSiteId,
        segments: [
            {
                id: newId('seg'),
                startTime: time,
                targetSpeciesIds: input.targetSpeciesIds ?? [],
                method: input.method,
                spotId: input.spotId,
                intensity: input.intensity ?? 'normal',
            },
        ],
        observations: [],
    };
}
/** The segment currently accepting catches. */
export function activeSegment(session) {
    const open = session.segments.filter((s) => s.endTime === undefined);
    if (open.length === 0) {
        throw new Error('Session has no open effort segment — has it already ended?');
    }
    return open[open.length - 1];
}
/**
 * Close the current segment and open a new one.
 *
 * Called when the target species, spot or method changes. The UI should invoke
 * this automatically on those changes rather than asking, so correct
 * denominators cost the angler nothing.
 */
export function switchEffort(session, change, time = Date.now()) {
    const current = activeSegment(session);
    const segments = session.segments.map((s) => s.id === current.id ? { ...s, endTime: time } : s);
    segments.push({
        id: newId('seg'),
        startTime: time,
        targetSpeciesIds: change.targetSpeciesIds ?? current.targetSpeciesIds,
        method: change.method ?? current.method,
        spotId: change.spotId ?? current.spotId,
        position: change.position ?? current.position,
        intensity: change.intensity ?? current.intensity,
        depthM: change.depthM ?? current.depthM,
    });
    return { ...session, segments };
}
/** Pause fishing without ending the session — steaming between spots, lunch. */
export function pauseEffort(session, time = Date.now()) {
    const current = activeSegment(session);
    return {
        ...session,
        segments: session.segments.map((s) => s.id === current.id ? { ...s, endTime: time } : s),
    };
}
export function resumeEffort(session, from = {}, time = Date.now()) {
    const last = session.segments[session.segments.length - 1];
    return {
        ...session,
        segments: [
            ...session.segments,
            {
                id: newId('seg'),
                startTime: time,
                targetSpeciesIds: from.targetSpeciesIds ?? last?.targetSpeciesIds ?? [],
                method: from.method ?? last?.method,
                spotId: from.spotId ?? last?.spotId,
                intensity: from.intensity ?? last?.intensity ?? 'normal',
                depthM: from.depthM ?? last?.depthM,
            },
        ],
    };
}
/** END SESSION. Closes any open segment. */
export function endSession(session, time = Date.now()) {
    return {
        ...session,
        endTime: time,
        segments: session.segments.map((s) => s.endTime === undefined ? { ...s, endTime: time } : s),
    };
}
export function addObservation(session, obs) {
    return {
        ...session,
        observations: [...session.observations, { ...obs, id: newId('obs') }],
    };
}
/* ------------------------------------------------------------------ */
/* Effort                                                              */
/* ------------------------------------------------------------------ */
/** Intensity weighting. Two hours picking at it is not two hours working it. */
const INTENSITY_WEIGHT = {
    casual: 0.5,
    normal: 1.0,
    hard: 1.3,
};
export function segmentHours(seg, now = Date.now()) {
    return Math.max(0, ((seg.endTime ?? now) - seg.startTime) / HOUR);
}
/** Total hours with a rod actually in the water, excluding pauses. */
export function totalEffortHours(session, now = Date.now()) {
    return session.segments.reduce((sum, s) => sum + segmentHours(s, now), 0);
}
/** Effort hours weighted by how hard it was fished. */
export function weightedEffortHours(session, now = Date.now()) {
    return session.segments.reduce((sum, s) => sum + segmentHours(s, now) * INTENSITY_WEIGHT[s.intensity], 0);
}
/**
 * Hours of effort directed at a species.
 *
 * A segment with no declared target counts as opportunistic and contributes to
 * every species at a reduced rate: you were fishing, and would have kept a
 * snapper had one turned up, but you were not working for it.
 */
export function targetedHours(session, speciesId, opportunisticWeight = 0.4, now = Date.now()) {
    return session.segments.reduce((sum, s) => {
        const h = segmentHours(s, now) * INTENSITY_WEIGHT[s.intensity];
        if (s.targetSpeciesIds.length === 0)
            return sum + h * opportunisticWeight;
        return s.targetSpeciesIds.includes(speciesId) ? sum + h : sum;
    }, 0);
}
export function cpueBySpecies(session, catches, now = Date.now()) {
    const mine = catches.filter((c) => c.sessionId === session.id);
    const total = weightedEffortHours(session, now);
    const speciesIds = new Set(mine.map((c) => c.speciesId));
    for (const s of session.segments) {
        for (const t of s.targetSpeciesIds)
            speciesIds.add(t);
    }
    return [...speciesIds].map((speciesId) => {
        const rows = mine.filter((c) => c.speciesId === speciesId);
        const hours = targetedHours(session, speciesId, 0.4, now);
        const lengths = rows
            .map((c) => c.lengthCm)
            .filter((x) => typeof x === 'number');
        return {
            speciesId,
            count: rows.length,
            kept: rows.filter((c) => c.kept).length,
            released: rows.filter((c) => !c.kept).length,
            targetedHours: hours,
            cpue: hours > 0 ? rows.length / hours : 0,
            naiveCpue: total > 0 ? rows.length / total : 0,
            meanLengthCm: lengths.length
                ? lengths.reduce((a, b) => a + b, 0) / lengths.length
                : undefined,
            maxLengthCm: lengths.length ? Math.max(...lengths) : undefined,
        };
    });
}
export function summariseSession(session, catches, now = Date.now()) {
    const mine = catches.filter((c) => c.sessionId === session.id);
    const end = session.endTime ?? now;
    const observationCounts = {};
    for (const o of session.observations) {
        observationCounts[o.kind] = (observationCounts[o.kind] ?? 0) + 1;
    }
    const contactKinds = ['follow', 'workup', 'baitSchool', 'birdsWorking'];
    const hadContact = session.observations.some((o) => contactKinds.includes(o.kind));
    return {
        sessionId: session.id,
        startTime: session.startTime,
        endTime: session.endTime,
        durationHours: (end - session.startTime) / HOUR,
        effortHours: totalEffortHours(session, now),
        weightedEffortHours: weightedEffortHours(session, now),
        segmentCount: session.segments.length,
        totalCatches: mine.length,
        species: cpueBySpecies(session, mine, now),
        observationCounts,
        isBlank: mine.length === 0,
        blankWithContact: mine.length === 0 && hadContact,
    };
}
