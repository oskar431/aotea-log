/**
 * Exposure and fetch model.
 *
 * This answers the question that actually decides the day at Aotea: given
 * today's wind and swell, which side of the island is workable?
 *
 * Global forecast models run at roughly 9-11 km. Aotea has a 600 m spine and is
 * about 12 km wide. One or two grid cells cover the whole island, so raw model
 * wind cannot distinguish a flat lee shore from a 25-knot windward one. The fix
 * is not better forecast data — it is geometry. Fetch and aspect are computable
 * from the coastline, and they carry most of the signal.
 *
 * DATA STATUS: the fetch calculator requires a real coastline. LINZ publish
 * one under CC BY 4.0 and it has not been imported yet. Rather than shipping
 * plausible-looking numbers derived from an invented outline, `fetchProfile`
 * throws when no coastline is loaded. Invented geometry would produce wrong
 * answers that look right, which is worse than no answer.
 */
const R_EARTH_KM = 6371;
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
/* ------------------------------------------------------------------ */
/* Geodesy                                                             */
/* ------------------------------------------------------------------ */
/** Great-circle distance in km. */
export function haversineKm(a, b) {
    const dLat = (b[1] - a[1]) * RAD;
    const dLon = (b[0] - a[0]) * RAD;
    const h = Math.sin(dLat / 2) ** 2 +
        Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * R_EARTH_KM * Math.asin(Math.sqrt(h));
}
/** Destination position given a start, initial bearing (deg) and distance (km). */
export function destination(from, bearingDeg, distanceKm) {
    const d = distanceKm / R_EARTH_KM;
    const br = bearingDeg * RAD;
    const lat1 = from[1] * RAD;
    const lon1 = from[0] * RAD;
    const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(br));
    const lon2 = lon1 +
        Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
    return [((lon2 * DEG + 540) % 360) - 180, lat2 * DEG];
}
/** Smallest signed difference between two bearings, degrees in [-180, 180). */
export function bearingDelta(a, b) {
    return ((((a - b) % 360) + 540) % 360) - 180;
}
/* ------------------------------------------------------------------ */
/* Fetch                                                               */
/* ------------------------------------------------------------------ */
/** Segment intersection in planar coordinates, adequate at these scales. */
function segmentIntersection(p1, p2, p3, p4) {
    const d = (p4[1] - p3[1]) * (p2[0] - p1[0]) - (p4[0] - p3[0]) * (p2[1] - p1[1]);
    if (Math.abs(d) < 1e-12)
        return null;
    const ua = ((p4[0] - p3[0]) * (p1[1] - p3[1]) - (p4[1] - p3[1]) * (p1[0] - p3[0])) / d;
    const ub = ((p2[0] - p1[0]) * (p1[1] - p3[1]) - (p2[1] - p1[1]) * (p1[0] - p3[0])) / d;
    if (ua < 0 || ua > 1 || ub < 0 || ub > 1)
        return null;
    return [p1[0] + ua * (p2[0] - p1[0]), p1[1] + ua * (p2[1] - p1[1])];
}
/**
 * Distance of open water on a given bearing, in km, capped at `maxKm`.
 *
 * Returns `maxKm` when no land is struck within the cap — effectively open
 * ocean, which is what Aotea's eastern seaboard sees from the north-east
 * through to the south.
 */
export function fetchOnBearing(origin, bearingDeg, coastline, maxKm = 400) {
    const end = destination(origin, bearingDeg, maxKm);
    let nearest = maxKm;
    for (const ring of coastline.rings) {
        for (let i = 0; i < ring.length - 1; i++) {
            const hit = segmentIntersection(origin, end, ring[i], ring[i + 1]);
            if (!hit)
                continue;
            const d = haversineKm(origin, hit);
            // Ignore hits within 50 m: that is the shore we are standing on.
            if (d > 0.05 && d < nearest)
                nearest = d;
        }
    }
    return nearest;
}
/**
 * Fetch in every direction around a point.
 *
 * @throws if the coastline has no geometry. This is deliberate — see the
 *   DATA STATUS note at the top of this file.
 */
export function fetchProfile(origin, coastline, stepDeg = 10, maxKm = 400) {
    if (!coastline.rings.length) {
        throw new Error('Cannot compute fetch: no coastline geometry loaded. Import the LINZ ' +
            'coastline (CC BY 4.0) rather than substituting an approximate outline — ' +
            'fabricated geometry yields wrong exposure that looks plausible.');
    }
    const fetchKm = [];
    for (let b = 0; b < 360; b += stepDeg) {
        fetchKm.push(fetchOnBearing(origin, b, coastline, maxKm));
    }
    return { origin, stepDeg, fetchKm, maxKm };
}
/** Fetch on an arbitrary bearing, interpolated from a precomputed profile. */
export function fetchAt(profile, bearingDeg) {
    const n = profile.fetchKm.length;
    const x = (((bearingDeg % 360) + 360) % 360) / profile.stepDeg;
    const i = Math.floor(x) % n;
    const j = (i + 1) % n;
    const f = x - Math.floor(x);
    return profile.fetchKm[i] * (1 - f) + profile.fetchKm[j] * f;
}
const G = 9.81;
/**
 * Fetch-limited wind sea height (m), from the deep-water SMB/CERC relation
 *
 *   Hs = (U^2/g) * 0.0016 * sqrt(g*F/U^2)  =  0.0016 * U * sqrt(F/g)
 *
 * with U in m/s and F in metres, capped by the Pierson-Moskowitz fully
 * developed sea Hs = 0.21 * U^2 / g.
 *
 * Deliberately simple. The purpose is to rank one side of the island against
 * the other, not to produce an operational wave forecast. Sanity anchors:
 * 25 kt over 1 km of fetch gives about 0.2 m; the same wind over 200 km gives
 * about 2.9 m.
 */
export function windSeaHeightM(windSpeedKt, fetchKm) {
    const u = windSpeedKt * 0.514444;
    const f = Math.max(0, fetchKm) * 1000;
    const fetchLimited = (0.0016 * u * Math.sqrt(f)) / Math.sqrt(G);
    const fullyDeveloped = (0.21 * u * u) / G;
    return Math.min(fetchLimited, fullyDeveloped);
}
/**
 * How much of an incoming swell survives to this point.
 *
 * Long-period swell refracts around headlands far more effectively than short
 * wind swell, so a site sheltered from 8-second chop can still receive a
 * meaningful 14-second groundswell from a blocked direction. Period is
 * therefore part of the shelter calculation, not just the wave height.
 */
export function swellExposureFactor(swellFetchKm, periodS) {
    // Fully exposed beyond ~50 km of open water on the swell bearing.
    const openness = Math.min(1, swellFetchKm / 50);
    // Refraction bonus: negligible at 6 s, substantial by 16 s.
    const refraction = Math.min(0.45, Math.max(0, (periodS - 6) / 22));
    return Math.min(1, openness + refraction * (1 - openness));
}
export function exposureAt(profile, input) {
    const windFetchKm = fetchAt(profile, input.windFromDeg);
    const swellFetchKm = fetchAt(profile, input.swellFromDeg);
    const windSeaM = windSeaHeightM(input.windSpeedKt, windFetchKm);
    const swellExposure = swellExposureFactor(swellFetchKm, input.swellPeriodS);
    const effectiveSwellM = input.swellHeightM * swellExposure;
    return {
        windFetchKm,
        swellFetchKm,
        windSeaM,
        swellExposure,
        effectiveSwellM,
        // Independent seas combine in quadrature.
        combinedSeaM: Math.sqrt(windSeaM ** 2 + effectiveSwellM ** 2),
    };
}
/**
 * Rough breaking-wave estimate for a beach launch.
 *
 * A surf launch is gated by what breaks at the shore, not by offshore
 * significant wave height, and the two are not the same number. Shoaling
 * amplifies long-period swell far more than short-period wind chop, so a
 * 1.2 m 14-second groundswell can break considerably larger than a 1.2 m
 * 7-second sea. Period is the variable most often ignored and most likely to
 * catch someone out.
 *
 * This is a first-order model flagged as uncalibrated. It exists so the
 * product asks the right question, not because the number is trustworthy yet.
 */
export function assessSurfLaunch(exposure, swellPeriodS, windSpeedKt) {
    // Green's law shoaling gain, normalised so an 8 s sea gains nothing.
    const shoalingGain = Math.max(1, Math.sqrt(swellPeriodS / 8));
    const breakerHeightM = exposure.effectiveSwellM * shoalingGain * 1.28;
    const reasons = [];
    let verdict = 'good';
    if (breakerHeightM > 1.0) {
        verdict = 'no';
        reasons.push(`Estimated shore break ${breakerHeightM.toFixed(1)} m`);
    }
    else if (breakerHeightM > 0.6) {
        verdict = 'marginal';
        reasons.push(`Estimated shore break ${breakerHeightM.toFixed(1)} m`);
    }
    if (swellPeriodS >= 12 && exposure.effectiveSwellM > 0.5) {
        reasons.push(`${swellPeriodS.toFixed(0)} s groundswell — breaks larger than the ` +
            `offshore height suggests`);
        if (verdict === 'good')
            verdict = 'marginal';
    }
    if (windSpeedKt > 20) {
        reasons.push(`${windSpeedKt.toFixed(0)} kt wind — difficult beach handling`);
        if (verdict === 'good')
            verdict = 'marginal';
    }
    if (reasons.length === 0)
        reasons.push('Small shore break, light wind');
    return { breakerHeightM, verdict, reasons, calibrated: false };
}
