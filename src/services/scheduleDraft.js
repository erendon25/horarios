// Local drafts are scoped to an account, store and week. Only edited days are
// persisted; loading a server version that still matches the draft never
// writes to it.
//
// Each edited day also keeps the server value it started from ("baseline").
// When the week loads and the server no longer matches that baseline, someone
// published that day from another browser: the published value wins and the
// local edit is set aside ("stale") for review instead of hiding it.
import { sameScheduleDay } from './scheduleDayNormalize.js';

export const DRAFT_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = value => JSON.parse(JSON.stringify(value));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const scheduleDraftKey = ({ userId, storeId, weekKey }) =>
    `schedule_draft_v2:${encodeURIComponent(userId)}:${encodeURIComponent(storeId)}:${encodeURIComponent(weekKey)}`;

const mergeDays = (base, changes) => {
    const result = { ...base };
    for (const [id, days] of Object.entries(changes)) result[id] = { ...result[id], ...days };
    return result;
};

function validChanges(changes) {
    return isObject(changes) && Object.values(changes).every(days => isObject(days)
        && Object.entries(days).every(([day, value]) => DRAFT_DAYS.includes(day) && isObject(value)));
}
// Baselines may be null: the server had nothing for that day.
const validBaselines = baselines => isObject(baselines) && Object.values(baselines).every(days => isObject(days)
    && Object.entries(days).every(([day, value]) => DRAFT_DAYS.includes(day) && (value === null || isObject(value))));
const dayOf = (schedules, id, day) => schedules[id]?.[day] ?? null;
const setDay = (target, id, day, value) => ({ ...target, [id]: { ...target[id], [day]: value } });
const hasDay = (target, id, day) => Boolean(target[id] && Object.hasOwn(target[id], day));
function withoutDay(target, id, day) {
    if (!hasDay(target, id, day)) return target;
    const { [day]: _removed, ...days } = target[id];
    const result = { ...target };
    if (Object.keys(days).length) result[id] = days; else delete result[id];
    return result;
}
const onlyChangedDays = (baselines, changes) => Object.fromEntries(Object.entries(changes)
    .map(([id, days]) => [id, Object.fromEntries(Object.keys(days).filter(day => hasDay(baselines, id, day)).map(day => [day, baselines[id][day]]))])
    .filter(([, days]) => Object.keys(days).length));

export function createScheduleDraft(scope, getStorage = () => window.localStorage) {
    const key = scheduleDraftKey(scope);
    const enabled = Boolean(scope.userId && scope.storeId && scope.weekKey);
    const listeners = new Set();
    let base = {};
    let changes = {};
    // A completed save must also win over an older in-flight server response.
    let sessionOverrides = {};
    let hasScopedDraft = false;
    let draftEditedAt = null;
    let past = [], future = [], group = null;
    let baselines = {};
    let stale = {};
    // Days edited in this session before the server loaded: their baseline is
    // taken from the first load instead of being treated as unknown.
    const unbased = new Set();
    let state = { schedules: {}, dirtyStaff: new Set(), ready: false, updatedAt: null,
        recovered: false, persistenceError: '', loadError: '', legacyChanges: {}, staleChanges: {} };
    const serverSchedules = () => mergeDays(base, sessionOverrides);

    function parse(raw) {
        const data = JSON.parse(raw);
        if (data?.version !== 2 || data.userId !== scope.userId || data.storeId !== scope.storeId
            || data.weekKey !== scope.weekKey || !validChanges(data.changes)) throw new Error('Invalid draft');
        return data;
    }
    if (enabled) {
        try {
            const storage = getStorage();
            const raw = storage.getItem(key);
            hasScopedDraft = raw !== null;
            let restored;
            if (raw !== null) {
                try { restored = parse(raw); }
                catch {
                    const backup = storage.getItem(`${key}:backup`);
                    if (!backup) throw new Error('Invalid draft');
                    restored = parse(backup);
                    state.persistenceError = 'Se recuperó la copia de respaldo porque el borrador principal no se pudo leer. Revisa los horarios antes de guardar.';
                }
            }
            if (restored) {
                changes = restored.changes;
                baselines = validBaselines(restored.baselines) ? restored.baselines : {};
                stale = validChanges(restored.stale) ? restored.stale : {};
                state.updatedAt = restored.updatedAt;
                draftEditedAt = restored.updatedAt;
                state.recovered = Object.keys(changes).length > 0;
            }
        } catch {
            state.persistenceError = 'No se pudo leer el borrador local. No borres los datos del navegador; conserva una copia en Excel antes de salir.';
        }
    }
    state = { ...state, schedules: mergeDays(base, changes), dirtyStaff: new Set(Object.keys(changes)), staleChanges: stale };

    function emit(patch = {}) {
        state = { ...state, ...patch, schedules: mergeDays(serverSchedules(), changes),
            dirtyStaff: new Set(Object.keys(changes)), staleChanges: stale, canUndo: past.length > 0, canRedo: future.length > 0 };
        listeners.forEach(listener => listener());
    }
    function persist() {
        try {
            const storage = getStorage();
            const previous = storage.getItem(key);
            // Keep a second copy, but never back up malformed content or let a
            // full backup quota prevent writing the primary draft.
            if (previous) {
                try { parse(previous); storage.setItem(`${key}:backup`, previous); } catch { /* best effort */ }
            }
            const updatedAt = new Date().toISOString();
            storage.setItem(key, JSON.stringify({ version: 2, ...scope, updatedAt, changes,
                baselines: onlyChangedDays(baselines, changes), stale }));
            hasScopedDraft = true;
            draftEditedAt = updatedAt;
            return { updatedAt, persistenceError: '' };
        } catch {
            return { persistenceError: 'No se pudo proteger el último cambio en este navegador. No actualices ni cierres la página: guarda en el servidor o descarga un Excel de respaldo.' };
        }
    }
    return {
        key,
        getSnapshot: () => state,
        subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
        hydrate(remote, allowedStaffIds = Object.keys(remote)) {
            if (!enabled) return;
            base = remote;
            const server = serverSchedules();
            let moved = false;
            let kept = {};
            // A person's week is edited as a whole (rest days, quotas), so one
            // conflicting day sets aside that person's whole draft.
            const conflicted = new Set(Object.entries(changes).filter(([id, days]) => Object.entries(days).some(([day, value]) => {
                const published = dayOf(server, id, day);
                if (unbased.has(`${id}|${day}`) || sameScheduleDay(value, published)) return false;
                if (hasDay(baselines, id, day)) return !sameScheduleDay(baselines[id][day], published);
                // Drafts from before baselines existed: outdated only when the
                // server saved this week after the draft's last edit.
                const savedAt = Date.parse(remote[id]?.updatedAt ?? ''), editedAt = Date.parse(draftEditedAt ?? '');
                return Number.isFinite(savedAt) && Number.isFinite(editedAt) && savedAt > editedAt;
            })).map(([id]) => id));
            for (const [id, days] of Object.entries(changes)) {
                for (const [day, value] of Object.entries(days)) {
                    const published = dayOf(server, id, day);
                    const editKey = `${id}|${day}`;
                    if (sameScheduleDay(value, published)) {
                        // Already published; nothing pending for this day.
                        unbased.delete(editKey);
                        baselines = withoutDay(baselines, id, day);
                        moved = true;
                    } else if (conflicted.has(id)) {
                        // Published from elsewhere after this edit started, or an
                        // older draft without a baseline: the server wins.
                        unbased.delete(editKey);
                        stale = setDay(stale, id, day, value);
                        baselines = withoutDay(baselines, id, day);
                        moved = true;
                    } else if (unbased.has(editKey)) {
                        unbased.delete(editKey);
                        baselines = setDay(baselines, id, day, clone(published));
                        kept = setDay(kept, id, day, value);
                        moved = true;
                    } else {
                        kept = setDay(kept, id, day, value);
                    }
                }
            }
            for (const [id, days] of Object.entries(stale)) {
                for (const [day, value] of Object.entries(days)) {
                    if (sameScheduleDay(value, dayOf(server, id, day))) { stale = withoutDay(stale, id, day); moved = true; }
                }
            }
            changes = kept;
            if (moved) { past = []; future = []; group = null; }
            const legacyChanges = {};
            if (!hasScopedDraft) {
                try {
                    const legacy = JSON.parse(getStorage().getItem(`draft_schedule_${scope.weekKey}`));
                    // The old format had no account/store namespace. Never apply
                    // it automatically or expose staff outside this loaded store.
                    for (const id of allowedStaffIds) {
                        const schedule = legacy?.[id];
                        if (!isObject(schedule) || (schedule.storeId && schedule.storeId !== scope.storeId)) continue;
                        for (const day of DRAFT_DAYS) {
                            if (isObject(schedule[day]) && !sameScheduleDay(schedule[day], remote[id]?.[day])) {
                                legacyChanges[id] = { ...legacyChanges[id], [day]: schedule[day] };
                            }
                        }
                    }
                } catch { /* Leave the original legacy key untouched for recovery. */ }
            }
            emit({ ready: true, loadError: '', legacyChanges,
                recovered: state.recovered && Object.keys(changes).length > 0, ...(moved ? persist() : {}) });
        },
        failLoad() {
            emit({ loadError: 'No se pudo completar la carga del servidor. Tu borrador se conserva; reintenta antes de guardar.', ready: false });
        },
        edit(producer) {
            if (!enabled) return;
            const before = clone(changes);
            const current = state.schedules;
            const next = producer(current);
            const server = serverSchedules();
            let edited = false;
            for (const [id, schedule] of Object.entries(next)) {
                for (const day of DRAFT_DAYS) {
                    if (isObject(schedule[day]) && !equal(schedule[day], current[id]?.[day])) {
                        changes = { ...changes, [id]: { ...changes[id], [day]: clone(schedule[day]) } };
                        if (!hasDay(baselines, id, day)) {
                            if (state.ready) baselines = setDay(baselines, id, day, clone(dayOf(server, id, day)));
                            else unbased.add(`${id}|${day}`);
                        }
                        edited = true;
                    }
                }
            }
            // Synchronous storage inside the user action, not a delayed effect.
            if (edited) {
                if (!group || !group.recorded) {
                    past = [...past.slice(-99), before];
                    if (group) group.recorded = true;
                }
                future = [];
                emit(persist());
            }
        },
        beginHistoryGroup() { group = { recorded: false }; },
        finishHistoryGroup() { group = null; },
        undo() {
            group = null;
            if (!past.length || !state.ready) return false;
            future.push(clone(changes)); changes = past.pop(); emit(persist()); return true;
        },
        redo() {
            group = null;
            if (!future.length || !state.ready) return false;
            past.push(clone(changes)); changes = future.pop(); emit(persist()); return true;
        },
        restoreLegacy() {
            // Current edits always take precedence over an explicitly recovered
            // legacy copy. Keep that original file in storage for inspection.
            const server = serverSchedules();
            for (const [id, days] of Object.entries(state.legacyChanges)) {
                for (const day of Object.keys(days)) {
                    if (!hasDay(changes, id, day)) baselines = setDay(baselines, id, day, clone(dayOf(server, id, day)));
                }
            }
            changes = mergeDays(state.legacyChanges, changes);
            emit({ ...persist(), recovered: true, legacyChanges: {} });
        },
        restoreStale() {
            // Explicitly chosen over the published version; current edits still win.
            if (!state.ready) return;
            const server = serverSchedules();
            for (const [id, days] of Object.entries(stale)) {
                for (const [day, value] of Object.entries(days)) {
                    if (hasDay(changes, id, day)) continue;
                    changes = setDay(changes, id, day, clone(value));
                    baselines = setDay(baselines, id, day, clone(dayOf(server, id, day)));
                }
            }
            stale = {}; past = []; future = []; group = null;
            emit({ ...persist(), recovered: true });
        },
        discardStale() {
            stale = {};
            emit(persist());
        },
        beginSave() {
            if (!state.ready) return null;
            return { changes: clone(changes), schedules: clone(Object.fromEntries(
                Object.keys(changes).map(id => [id, state.schedules[id]])
            )) };
        },
        acknowledgeSave(saved, published = null) {
            // The server checkpoint is a new boundary; never undo a completed save.
            // `published` is the saved weeks read back from the server, when
            // available, so the local copy matches what other browsers load.
            past = []; future = []; group = null;
            const confirmed = Object.fromEntries(Object.keys(saved.schedules).map(id => [id, isObject(published?.[id]) ? published[id] : saved.schedules[id]]));
            base = { ...base, ...confirmed };
            sessionOverrides = mergeDays(sessionOverrides, Object.fromEntries(Object.entries(saved.changes).map(([id, days]) => [id,
                Object.fromEntries(Object.entries(days).map(([day, value]) => [day, isObject(confirmed[id]?.[day]) ? confirmed[id][day] : value]))])));
            const remaining = clone(changes);
            for (const [id, days] of Object.entries(saved.changes)) {
                for (const [day, value] of Object.entries(days)) {
                    // Publishing a day supersedes any local copy set aside for it.
                    stale = withoutDay(stale, id, day);
                    if (equal(remaining[id]?.[day], value)) {
                        delete remaining[id][day];
                        baselines = withoutDay(baselines, id, day);
                    } else {
                        // Edited again while saving: it now starts from what we published.
                        baselines = setDay(baselines, id, day, clone(dayOf(confirmed, id, day)));
                    }
                }
                if (remaining[id] && Object.keys(remaining[id]).length === 0) delete remaining[id];
            }
            changes = remaining;
            // An empty envelope is intentional: it prevents an old backup or
            // unscoped legacy draft from reappearing after a successful save.
            emit({ ...persist(), recovered: false, legacyChanges: {} });
        },
    };
}
