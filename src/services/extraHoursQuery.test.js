import test from 'node:test';
import assert from 'node:assert/strict';
import { formatExtraMinutes, readStoreExtraHours, scheduledExtraMinutes, summarizeExtraHours } from './extraHoursQuery.js';

const shift = (work_date, metadata, rest = {}) => ({ staff_id: 'a', work_date, start_time: '10:00:00', end_time: '18:00:00', is_day_off: false, metadata, ...rest });
const period = (id, imported_at, details, rest = {}) => ({ id, staff_id: 'a', work_date: details[0][0], source: 'geovictoria_extra_hours', imported_at,
  duration_minutes: 9999, daily_details: details.map(([fecha, totalExtraMinutes]) => ({ fecha, totalExtraMinutes, entrada: '10:00', salida: '19:00' })), ...rest });
const range = { from: '2026-09-01', to: '2026-09-30' };

test('calcula las horas extra programadas como el reporte del horario', () => {
  assert.equal(scheduledExtraMinutes(shift('2026-09-01', { extraHoursPre: 1, extraHoursPost: '1,5' })), 150);
  assert.equal(scheduledExtraMinutes(shift('2026-09-01', { extraHours: 2 })), 120);
  assert.equal(scheduledExtraMinutes(shift('2026-09-01', { extraHours: 2, extraHoursPost: 0 })), 0);
  assert.equal(scheduledExtraMinutes(shift('2026-09-01', { extraHoursPost: 2 }, { is_day_off: true })), 0);
  assert.equal(scheduledExtraMinutes(shift('2026-09-01', {})), 0);
});

test('incluye ambos extremos del rango y no suma las dos fuentes', () => {
  const result = summarizeExtraHours({ ...range,
    shifts: ['2026-08-31', '2026-09-01', '2026-09-30', '2026-10-01'].map(date => shift(date, { extraHoursPost: 1 })),
    records: [period(1, '2026-09-21T00:00:00Z', [['2026-08-31', 30], ['2026-09-01', 45]])] }).get('a');
  assert.equal(result.scheduledMinutes, 120);
  assert.equal(result.recordedMinutes, 45);
  assert.deepEqual(result.days.map(day => day.date), ['2026-09-01', '2026-09-30']);
});

test('importaciones solapadas cuentan una vez por día y vale la más reciente', () => {
  const newer = period(1, '2026-09-21T00:00:00Z', [['2026-09-01', 60], ['2026-09-02', 10]]);
  const older = period(2, '2026-09-10T00:00:00Z', [['2026-09-01', 90], ['2026-09-03', 5]]);
  for (const records of [[newer, older], [older, newer]]) {
    assert.equal(summarizeExtraHours({ ...range, records }).get('a').recordedMinutes, 75);
  }
});

test('los registros manuales se suman, recuperan su duración y ceden ante la marcación', () => {
  const manual = (id, date, duration_minutes, start_time, end_time) => ({ id, staff_id: 'a', work_date: date, source: 'manual', duration_minutes, start_time, end_time, daily_details: [] });
  const result = summarizeExtraHours({ ...range, records: [
    manual(1, '2026-09-01', 60, '10:00:00', '11:00:00'), manual(2, '2026-09-01', 0, '23:00:00', '00:30:00'),
    manual(3, '2026-09-02', 120, '10:00:00', '12:00:00'), period(4, '2026-09-21T00:00:00Z', [['2026-09-02', 15]]),
  ] }).get('a');
  assert.deepEqual(result.days.map(day => [day.recordedMinutes, day.source]), [[150, 'Manual'], [15, 'GeoVictoria']]);
});

test('consulta solo la tienda indicada, pagina y propaga errores', async () => {
  const filters = [];
  const client = (error) => ({ from(table) {
    const rows = table === 'extra_hours' ? [] : Array.from({ length: 501 }, (_, id) => ({ ...shift('2026-09-01', { extraHoursPost: 1 }), id, week: { staff_id: `s${id}` } }));
    const query = { select: () => query, order: () => query,
      range: async (start, end) => ({ data: rows.slice(start, end + 1), error }) };
    for (const method of ['eq', 'gte', 'lte']) query[method] = (...args) => { filters.push([table, method, ...args]); return query; };
    return query;
  } });
  const result = await readStoreExtraHours(client(null), { storeId: 'tienda', ...range });
  assert.equal(result.size, 501);
  assert.ok(filters.some(item => item.join() === 'schedule_shifts,eq,week.store_id,tienda'));
  assert.ok(filters.some(item => item.join() === 'extra_hours,eq,store_id,tienda'));
  await assert.rejects(readStoreExtraHours(client(new Error('sin permiso')), { storeId: 'tienda', ...range }), /sin permiso/);
  await assert.rejects(readStoreExtraHours(client(null), { storeId: 'tienda', from: '2026-09-02', to: '2026-09-01' }), /rango/);
  await assert.rejects(readStoreExtraHours(client(null), { ...range }), /tienda/);
});

test('da formato a los minutos', () => assert.equal(formatExtraMinutes(125), '2h 05m'));
