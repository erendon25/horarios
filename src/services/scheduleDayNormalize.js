// The server returns a saved day with extra defaults (feriado/holiday/notes,
// all seven days, no blank extra-hour fields). Compare schedules by content so
// a just-saved local copy and the copy read back from the server match.
const NUMERIC_FIELDS = new Set(['extraHours', 'extraHoursPre', 'extraHoursPost', 'extraMinutes', 'extraMinutesPre', 'extraMinutesPost']);
const BASE_FIELDS = ['start', 'end', 'position', 'notes', 'off', 'holiday'];
const stable = value => Array.isArray(value) ? value.map(stable)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;

export function normalizeScheduleDay(day) {
    if (!day || typeof day !== 'object' || Array.isArray(day)) return null;
    const { feriado, holiday, ...rest } = day;
    const out = {};
    for (const [key, value] of Object.entries(rest)) {
        if (value === undefined) continue;
        if (NUMERIC_FIELDS.has(key)) {
            if (value === '' || value === null) continue;
            const number = Number(value);
            out[key] = Number.isFinite(number) ? number : null;
        } else out[key] = value;
    }
    out.start = out.start ?? '';
    out.end = out.end ?? '';
    out.position = out.position ?? '';
    out.notes = out.notes ?? '';
    out.off = Boolean(out.off);
    out.holiday = Boolean(feriado ?? holiday);
    // A day with nothing in it is the same as a missing day.
    const empty = !out.start && !out.end && !out.position && !out.notes && !out.off && !out.holiday
        && Object.keys(out).every(key => BASE_FIELDS.includes(key));
    return empty ? null : stable(out);
}

export const sameScheduleDay = (a, b) => JSON.stringify(normalizeScheduleDay(a)) === JSON.stringify(normalizeScheduleDay(b));
