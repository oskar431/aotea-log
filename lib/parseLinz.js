/**
 * Parser for LINZ daily tide prediction CSV files.
 *
 * Format (confirmed against Marsden Point 2026):
 *
 *   079,Marsden Point,35°50'S,174°30'E
 *   Based on constituent set with reference date:,01-Jan-2016
 *   Local Std or Daylight Time,Tidal heights in metres.
 *   1,Th,1,2026,06:01,2.5,12:06,0.8,18:15,2.5,,
 *   2,Fr,1,2026,00:35,0.6,07:03,2.6,13:08,0.7,19:18,2.6
 *
 * Columns: day, weekday, month, year, then up to four (time, height) pairs.
 * Some days carry only three tides; the trailing pair is empty.
 *
 * TIMES ARE LOCAL CLOCK TIME, already adjusted for New Zealand daylight
 * saving. This matters: the file contains a visible discontinuity at the DST
 * transition, and any secondary-port offset must be applied in absolute time
 * rather than clock time or it will be an hour out across the boundary.
 *
 * HW/LW are not labelled in the file. We infer them by comparing each height
 * with its neighbours across the full sorted sequence, which is unambiguous
 * for a semidiurnal record.
 */
/* ------------------------------------------------------------------ */
/* New Zealand daylight saving                                         */
/* ------------------------------------------------------------------ */
/** Nth (1-based) given weekday of a month, in UTC. 0 = Sunday. */
function nthWeekday(year, month, weekday, n) {
    const first = Date.UTC(year, month, 1);
    const shift = (weekday - new Date(first).getUTCDay() + 7) % 7;
    return Date.UTC(year, month, 1 + shift + (n - 1) * 7);
}
/** Last given weekday of a month, in UTC. */
function lastWeekday(year, month, weekday) {
    const last = Date.UTC(year, month + 1, 0);
    const shift = (new Date(last).getUTCDay() - weekday + 7) % 7;
    return Date.UTC(year, month + 1, 0 - shift);
}
/**
 * UTC offset in minutes for a New Zealand local time.
 *
 * NZDT (UTC+13) runs from 2:00 NZST on the last Sunday in September to
 * 3:00 NZDT on the first Sunday in April. NZST (UTC+12) otherwise.
 *
 * The comparison is made in local clock terms, which is what the LINZ file
 * gives us.
 */
export function nzUtcOffsetMinutes(year, month, // 1-12
day, minutesOfDay) {
    const localMs = Date.UTC(year, month - 1, day) + minutesOfDay * 60_000;
    // DST ends: first Sunday in April at 03:00 local (clocks go back to 02:00).
    const dstEnd = nthWeekday(year, 3, 0, 1) + 3 * 60 * 60_000;
    // DST starts: last Sunday in September at 02:00 local.
    const dstStart = lastWeekday(year, 8, 0) + 2 * 60 * 60_000;
    const inDst = localMs < dstEnd || localMs >= dstStart;
    return inDst ? 13 * 60 : 12 * 60;
}
/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */
function parseHeader(lines) {
    const first = lines[0].replace(/^\uFEFF/, '').split(',');
    if (first.length < 2) {
        throw new SyntaxError('Unrecognised LINZ tide CSV: bad header line');
    }
    const refLine = lines[1]?.split(',') ?? [];
    return {
        portCode: first[0].trim(),
        portName: first[1].trim(),
        constituentReference: (refLine[1] ?? '').trim(),
    };
}
/**
 * Parse a LINZ daily prediction CSV into a sorted, HW/LW-labelled series.
 */
export function parseLinzTideCsv(text) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const { portCode, portName, constituentReference } = parseHeader(lines);
    const raw = [];
    for (const line of lines.slice(3)) {
        const f = line.split(',').map((s) => s.trim());
        const day = Number(f[0]);
        const month = Number(f[2]);
        const year = Number(f[3]);
        if (!Number.isFinite(day) || !Number.isFinite(month) || !Number.isFinite(year)) {
            continue; // not a data row
        }
        for (let i = 4; i + 1 < f.length; i += 2) {
            const hhmm = f[i];
            const h = f[i + 1];
            if (!hhmm || !h)
                continue;
            const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
            if (!m)
                throw new SyntaxError(`Unparseable tide time "${hhmm}" in: ${line}`);
            const minutesOfDay = Number(m[1]) * 60 + Number(m[2]);
            const height = Number(h);
            if (!Number.isFinite(height)) {
                throw new SyntaxError(`Unparseable tide height "${h}" in: ${line}`);
            }
            const offset = nzUtcOffsetMinutes(year, month, day, minutesOfDay);
            const time = Date.UTC(year, month - 1, day) +
                (minutesOfDay - offset) * 60_000;
            raw.push({ time, height });
        }
    }
    if (raw.length < 3) {
        throw new Error('LINZ tide CSV contained too few predictions to label');
    }
    raw.sort((a, b) => a.time - b.time);
    // Label HW/LW by comparison with neighbours. Semidiurnal records alternate,
    // so the interior comparison is unambiguous; endpoints follow their neighbour.
    const extremes = raw.map((r, i) => {
        let kind;
        if (i === 0) {
            kind = r.height > raw[1].height ? 'HW' : 'LW';
        }
        else if (i === raw.length - 1) {
            kind = r.height > raw[i - 1].height ? 'HW' : 'LW';
        }
        else {
            kind =
                r.height >= raw[i - 1].height && r.height >= raw[i + 1].height
                    ? 'HW'
                    : 'LW';
        }
        return { time: r.time, height: r.height, kind };
    });
    return { portCode, portName, constituentReference, extremes };
}
/**
 * Report any place where the HW/LW labelling fails to alternate. LINZ data
 * should alternate everywhere; a run of two indicates either a parsing fault
 * or genuinely unusual (diurnal-tending) predictions worth inspecting.
 */
export function findLabellingAnomalies(extremes) {
    const out = [];
    for (let i = 1; i < extremes.length; i++) {
        if (extremes[i].kind === extremes[i - 1].kind) {
            out.push({ index: i, time: extremes[i].time });
        }
    }
    return out;
}
