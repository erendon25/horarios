import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeScheduleDay, sameScheduleDay } from './scheduleDayNormalize.js';
import { placementFingerprint } from './coveragePlacement.js';

// What the editor sends vs what the server returns for the same week.
const sent = { monday: { start: '06:15', end: '15:00', position: 'MASA', off: false, extraHoursPre: '', breakStart: '09:15', bukRestDays: 2 },
  sunday: { off: true, bukRestDays: 2 } };
const readBack = { staffId: 'a', weekKey: 'w', storeId: 's',
  monday: { start: '06:15', end: '15:00', position: 'MASA', off: false, feriado: false, holiday: false, notes: '', breakStart: '09:15', bukRestDays: 2 },
  tuesday: { start: '', end: '', position: '', off: false, feriado: false, holiday: false, notes: '' },
  sunday: { start: '', end: '', position: '', off: true, feriado: false, holiday: false, notes: '', bukRestDays: 2 } };

test('un horario recién guardado y el que devuelve el servidor tienen la misma huella', () => {
  assert.equal(placementFingerprint({ a: readBack }, 'a'), placementFingerprint({ a: sent }, 'a'));
});
test('un día vacío equivale a un día sin registrar, y feriado/holiday cuentan como uno', () => {
  assert.equal(normalizeScheduleDay(readBack.tuesday), null);
  assert.ok(sameScheduleDay({ feriado: true }, { holiday: true, feriado: true, notes: '' }));
  assert.ok(sameScheduleDay({ start: '08:00', end: '16:00', extraHoursPre: '1' }, { start: '08:00', end: '16:00', extraHoursPre: 1 }));
});
test('los cambios reales siguen detectándose', () => {
  assert.ok(!sameScheduleDay(sent.monday, { ...sent.monday, start: '07:00' }));
  assert.ok(!sameScheduleDay(sent.monday, { ...sent.monday, breakStart: '10:00' }));
  assert.ok(!sameScheduleDay(sent.sunday, { ...sent.sunday, off: false }));
  assert.notEqual(placementFingerprint({ a: { ...readBack, monday: { ...readBack.monday, position: 'SALÓN' } } }, 'a'), placementFingerprint({ a: sent }, 'a'));
});
