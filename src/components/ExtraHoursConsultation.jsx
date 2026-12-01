import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Clock, Search, X } from 'lucide-react';
import { supabase } from '../lib/supabase/client';
import { formatExtraMinutes, readStoreExtraHours } from '../services/extraHoursQuery';
import { isStaffActive } from './Training/staffStatus';

const isoDate = (date) => [
  date.getFullYear(),
  String(date.getMonth() + 1).padStart(2, '0'),
  String(date.getDate()).padStart(2, '0'),
].join('-');

const fullName = (person) => `${person.name || ''} ${person.lastName || ''}`.trim() || 'Sin nombre';

const normalize = (value) => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

const dayLabel = (value) => {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('es-PE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
};

const EMPTY = { days: [], scheduledMinutes: 0, recordedMinutes: 0 };

export default function ExtraHoursConsultation({ storeId, staff, onClose }) {
  const [from, setFrom] = useState(() => {
    const now = new Date();
    return isoDate(new Date(now.getFullYear(), now.getMonth(), 1));
  });
  const [to, setTo] = useState(() => isoDate(new Date()));
  const [search, setSearch] = useState('');
  const [onlyWithHours, setOnlyWithHours] = useState(false);
  const [expanded, setExpanded] = useState('');
  const [totals, setTotals] = useState(null);
  const [error, setError] = useState('');
  const rangeError = !from || !to ? 'Selecciona la fecha inicial y la final.'
    : from > to ? 'La fecha inicial no puede ser posterior a la final.' : '';

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, []);

  useEffect(() => {
    setTotals(null);
    setError('');
    if (rangeError) return;
    let active = true;
    readStoreExtraHours(supabase, { storeId, from, to })
      .then((result) => { if (active) setTotals(result); })
      .catch((failure) => {
        console.error('Error consultando horas extras:', failure);
        if (active) setError('No se pudieron consultar las horas extras. Inténtalo nuevamente.');
      });
    return () => { active = false; };
  }, [storeId, from, to, rangeError]);

  const people = useMemo(() => staff
    .filter((person) => person.storeId === storeId && isStaffActive(person))
    .sort((a, b) => fullName(a).localeCompare(fullName(b), 'es')), [staff, storeId]);

  const rows = useMemo(() => {
    const words = normalize(search).split(/\s+/).filter(Boolean);
    return people
      .filter((person) => {
        const text = normalize(`${fullName(person)} ${person.dni || ''}`);
        return words.every((word) => text.includes(word));
      })
      .map((person) => ({ person, hours: totals?.get(person.id) ?? EMPTY }))
      .filter(({ hours }) => !onlyWithHours || hours.days.length > 0);
  }, [people, search, onlyWithHours, totals]);

  const sum = (key) => rows.reduce((total, row) => total + row.hours[key], 0);

  const applyMonth = (offset) => {
    const now = new Date();
    setFrom(isoDate(new Date(now.getFullYear(), now.getMonth() + offset, 1)));
    setTo(isoDate(offset === 0 ? now : new Date(now.getFullYear(), now.getMonth() + offset + 1, 0)));
  };
  const today = isoDate(new Date());
  const fieldClass = 'mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-100';
  const presetClass = 'rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-600 hover:border-emerald-300 hover:text-emerald-700';

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <section role="dialog" aria-modal="true" aria-labelledby="extra-hours-title" className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-4 bg-gradient-to-r from-emerald-700 to-slate-900 px-6 py-5 text-white">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.24em] text-emerald-200">Recursos Humanos</p>
            <h2 id="extra-hours-title" className="mt-1 text-2xl font-black">Consulta de horas extras</h2>
            <p className="mt-1 text-sm text-emerald-50">Colaboradores activos de tu tienda.</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar consulta de horas extras" className="rounded-xl p-2 hover:bg-white/10"><X className="h-6 w-6" /></button>
        </header>

        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain bg-slate-50 p-4 sm:p-6">
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="grid gap-3 md:grid-cols-[1fr_170px_170px]">
              <label className="text-xs font-bold text-slate-600">Colaborador
                <span className="relative block">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar por nombre o DNI" className={`${fieldClass} pl-9`} />
                </span>
              </label>
              <label className="text-xs font-bold text-slate-600">Desde
                <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} className={fieldClass} />
              </label>
              <label className="text-xs font-bold text-slate-600">Hasta
                <input type="date" value={to} onChange={(event) => setTo(event.target.value)} className={fieldClass} />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={presetClass} onClick={() => { setFrom(today); setTo(today); }}>Hoy</button>
              <button type="button" className={presetClass} onClick={() => applyMonth(0)}>Este mes</button>
              <button type="button" className={presetClass} onClick={() => applyMonth(-1)}>Mes anterior</button>
              <label className="ml-auto flex items-center gap-2 text-xs font-semibold text-slate-600">
                <input type="checkbox" checked={onlyWithHours} onChange={(event) => setOnlyWithHours(event.target.checked)} />
                Solo con horas extras
              </label>
            </div>
          </div>

          {(rangeError || error) && <p role="alert" className="rounded-xl border border-red-100 bg-red-50 p-3 text-sm font-semibold text-red-700">{rangeError || error}</p>}

          {!rangeError && !error && (totals === null ? (
            <p role="status" className="p-8 text-center text-sm text-slate-500">Consultando horas extras…</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-blue-100 bg-blue-50 px-4 py-3">
                  <p className="text-[11px] font-black uppercase tracking-wide text-blue-700">Programadas</p>
                  <p className="text-2xl font-black text-blue-900">{formatExtraMinutes(sum('scheduledMinutes'))}</p>
                  <p className="text-xs text-blue-700">Según el horario publicado</p>
                </div>
                <div className="rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3">
                  <p className="text-[11px] font-black uppercase tracking-wide text-emerald-700">Registradas</p>
                  <p className="text-2xl font-black text-emerald-900">{formatExtraMinutes(sum('recordedMinutes'))}</p>
                  <p className="text-xs text-emerald-700">Según GeoVictoria o registro manual</p>
                </div>
              </div>
              <p className="text-xs text-slate-500">Son dos fuentes de las mismas horas: compáralas, no las sumes. Las registradas solo aparecen en fechas con marcaciones importadas.</p>

              {rows.length === 0 ? (
                <div className="rounded-2xl border-2 border-dashed border-slate-200 p-8 text-center">
                  <Clock className="mx-auto mb-3 h-10 w-10 text-slate-300" />
                  <p className="font-bold text-slate-700">No hay colaboradores que coincidan con la búsqueda</p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-100 text-left text-[11px] uppercase tracking-wider text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Colaborador</th>
                        <th className="px-4 py-3">DNI</th>
                        <th className="px-4 py-3">Modalidad</th>
                        <th className="px-4 py-3 text-right">Programadas</th>
                        <th className="px-4 py-3 text-right">Registradas</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.map(({ person, hours }) => {
                        const open = expanded === person.id;
                        const Icon = open ? ChevronDown : ChevronRight;
                        return (
                          <React.Fragment key={person.id}>
                            <tr className="hover:bg-slate-50">
                              <td className="px-4 py-3 font-semibold text-slate-800">
                                {hours.days.length > 0 ? (
                                  <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? '' : person.id)} className="flex items-center gap-2 text-left hover:text-emerald-700">
                                    <Icon className="h-4 w-4 shrink-0" />{fullName(person)}
                                  </button>
                                ) : <span className="pl-6">{fullName(person)}</span>}
                              </td>
                              <td className="px-4 py-3 font-mono text-xs text-slate-500">{person.dni || '—'}</td>
                              <td className="px-4 py-3 text-slate-600">{person.modality || '—'}</td>
                              <td className="whitespace-nowrap px-4 py-3 text-right font-bold text-blue-800">{formatExtraMinutes(hours.scheduledMinutes)}</td>
                              <td className="whitespace-nowrap px-4 py-3 text-right font-bold text-emerald-800">{formatExtraMinutes(hours.recordedMinutes)}</td>
                            </tr>
                            {open && hours.days.map((day) => (
                              <tr key={day.date} className="bg-slate-50 text-xs text-slate-600">
                                <td className="py-2 pl-10 pr-4">{dayLabel(day.date)}</td>
                                <td className="px-4 py-2" colSpan={2}>
                                  {[day.shift && `Turno ${day.shift}`, day.source && `${day.source}${day.clocked ? ` ${day.clocked}` : ''}`].filter(Boolean).join(' · ')}
                                </td>
                                <td className="whitespace-nowrap px-4 py-2 text-right">{day.scheduledMinutes ? formatExtraMinutes(day.scheduledMinutes) : '—'}</td>
                                <td className="whitespace-nowrap px-4 py-2 text-right">{day.recordedMinutes ? formatExtraMinutes(day.recordedMinutes) : '—'}</td>
                              </tr>
                            ))}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          ))}
        </div>
      </section>
    </div>
  );
}
