// Consulta de horas extras por tienda. Hay dos fuentes que describen las mismas
// horas y por eso nunca se suman entre sí:
//   - programadas: horas extra escritas en los turnos del horario.
//   - registradas: marcaciones de GeoVictoria o registros manuales (extra_hours).
const PAGE_SIZE = 500;

const toNumber = (value) => {
  const parsed = parseFloat(String(value ?? 0).replace(',', '.'));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const clock = (value) => (value ? String(value).slice(0, 5) : '');

const clockMinutes = (start, end) => {
  if (!start || !end) return 0;
  const [startHour, startMinute] = start.split(':').map(Number);
  const [endHour, endMinute] = end.split(':').map(Number);
  const minutes = endHour * 60 + endMinute - startHour * 60 - startMinute;
  return minutes < 0 ? minutes + 1440 : minutes;
};

export function formatExtraMinutes(minutes) {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m`;
}

// Mismo criterio que el reporte del horario: antes + después, usando extraHours
// solo en los turnos antiguos que no tienen extraHoursPost.
export function scheduledExtraMinutes(shift) {
  const metadata = shift?.metadata ?? {};
  if (!shift || shift.is_day_off || !shift.start_time || !shift.end_time) return 0;
  const hours = toNumber(metadata.extraHoursPre) + toNumber(metadata.extraHoursPost ?? metadata.extraHours);
  return Math.round(hours * 60);
}

export function summarizeExtraHours({ shifts = [], records = [], from, to }) {
  const byStaff = new Map();
  const dayFor = (staffId, date) => {
    if (!byStaff.has(staffId)) byStaff.set(staffId, new Map());
    const days = byStaff.get(staffId);
    if (!days.has(date)) days.set(date, { date, scheduledMinutes: 0, recordedMinutes: 0, shift: '', clocked: '', source: '' });
    return days.get(date);
  };
  const inRange = (date) => Boolean(date) && date >= from && date <= to;

  for (const shift of shifts) {
    const minutes = scheduledExtraMinutes(shift);
    if (!minutes || !inRange(shift.work_date)) continue;
    const day = dayFor(shift.staff_id, shift.work_date);
    day.scheduledMinutes += minutes;
    day.shift = `${clock(shift.start_time)} - ${clock(shift.end_time)}`;
  }

  // Un periodo de GeoVictoria se reparte por día. Las importaciones se solapan:
  // para cada colaborador y fecha vale únicamente la importación más reciente.
  const imported = new Map();
  for (const record of records) {
    if (record.source === 'manual' || !record.daily_details?.length) continue;
    const perDate = new Map();
    for (const detail of record.daily_details) {
      if (!inRange(detail?.fecha)) continue;
      const entry = perDate.get(detail.fecha) ?? { minutes: 0, clocked: '' };
      entry.minutes += toNumber(detail.totalExtraMinutes);
      entry.clocked = [entry.clocked, detail.entrada && detail.salida ? `${clock(detail.entrada)} - ${clock(detail.salida)}` : '']
        .filter(Boolean).join(', ');
      perDate.set(detail.fecha, entry);
    }
    const stamp = Date.parse(record.imported_at || '') || 0;
    for (const [date, entry] of perDate) {
      const key = `${record.staff_id}|${date}`;
      const previous = imported.get(key);
      const newer = !previous || stamp > previous.stamp || (stamp === previous.stamp && record.id > previous.id);
      if (newer) imported.set(key, { ...entry, stamp, id: record.id, staffId: record.staff_id, date });
    }
  }
  for (const entry of imported.values()) {
    if (!entry.minutes) continue;
    Object.assign(dayFor(entry.staffId, entry.date), { recordedMinutes: entry.minutes, clocked: entry.clocked, source: 'GeoVictoria' });
  }

  for (const record of records) {
    if (record.source !== 'manual' && record.daily_details?.length) continue;
    // La marcación del reloj prevalece sobre un registro manual del mismo día.
    if (!inRange(record.work_date) || imported.has(`${record.staff_id}|${record.work_date}`)) continue;
    const minutes = toNumber(record.duration_minutes) || clockMinutes(record.start_time, record.end_time);
    if (!minutes) continue;
    const day = dayFor(record.staff_id, record.work_date);
    const range = record.start_time && record.end_time ? `${clock(record.start_time)} - ${clock(record.end_time)}` : '';
    day.recordedMinutes += minutes;
    day.clocked = [day.clocked, range].filter(Boolean).join(', ');
    day.source = record.source === 'manual' ? 'Manual' : 'GeoVictoria';
  }

  return new Map([...byStaff].map(([staffId, days]) => {
    const list = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
    return [staffId, {
      days: list,
      scheduledMinutes: list.reduce((sum, day) => sum + day.scheduledMinutes, 0),
      recordedMinutes: list.reduce((sum, day) => sum + day.recordedMinutes, 0),
    }];
  }));
}

async function readPages(buildQuery) {
  const rows = [];
  while (true) {
    const { data, error } = await buildQuery().order('id').range(rows.length, rows.length + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
  }
}

export async function readStoreExtraHours(client, { storeId, from, to }) {
  if (!storeId) throw new Error('No se pudo identificar la tienda.');
  if (!from || !to || from > to) throw new Error('El rango de fechas no es válido.');
  const [shifts, records] = await Promise.all([
    readPages(() => client.from('schedule_shifts')
      .select('id,work_date,start_time,end_time,is_day_off,metadata,week:schedule_weeks!inner(staff_id,store_id)')
      .eq('week.store_id', storeId).gte('work_date', from).lte('work_date', to)),
    // work_date es el inicio del periodo: puede ser anterior a "from" y aun así
    // contener días consultados, por eso solo se limita el final.
    readPages(() => client.from('extra_hours')
      .select('id,staff_id,work_date,start_time,end_time,duration_minutes,source,imported_at,daily_details')
      .eq('store_id', storeId).lte('work_date', to)),
  ]);
  return summarizeExtraHours({
    shifts: shifts.map(({ week, ...shift }) => ({ ...shift, staff_id: week.staff_id })), records, from, to,
  });
}
