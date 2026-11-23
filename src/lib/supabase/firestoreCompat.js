import { supabase } from "./client";
import { mapSalesHistoryRow, salesHistoryDayPayload } from "./salesHistoryCompat";
import { trainingRecognition } from '../../services/trainingRecognition';

export const db = Object.freeze({ kind: "supabase-database" });
export const getFirestore = () => db;

const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROOT_TABLE = {
  users: "user_profiles",
  staff_profiles: "staff_profiles",
  stores: "stores",
  feriados_trabajados: "worked_holidays",
  extra_hours: "extra_hours",
  ceses: "cessations",
  schedule_requests: "schedule_requests",
  training_evaluations: "training_evaluations",
};

const isoDate = (value) => {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 10);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value?.toDate === "function") return value.toDate().toISOString().slice(0, 10);
  return null;
};
const clock = (value) => (typeof value === "string" ? value.slice(0, 5) : null);
const addDays = (date, count) => {
  const result = new Date(`${date}T12:00:00Z`);
  result.setUTCDate(result.getUTCDate() + count);
  return result.toISOString().slice(0, 10);
};
const weekKey = (start) => `${start}_to_${addDays(start, 6)}`;
const legacy = (row) => row?.legacy_data && typeof row.legacy_data === "object" ? row.legacy_data : {};

const unwrapSpecialValues = (next, previous = {}) => Object.fromEntries(
  Object.entries(next ?? {}).map(([key, value]) => {
    if (value?.__supabaseCompat === "serverTimestamp") return [key, new Date().toISOString()];
    if (value?.__supabaseCompat === "arrayUnion") {
      const current = Array.isArray(previous[key]) ? previous[key] : [];
      return [key, [...current, ...value.values.filter((item) => !current.some((old) => JSON.stringify(old) === JSON.stringify(item)))]];
    }
    return [key, value];
  }),
);

const mapStaff = (row) => ({
  ...legacy(row),
  // Imported data can contain a Firestore id; actions must use the native row id.
  id: row.id,
  uid: row.user_id,
  storeId: row.store_id,
  name: row.first_name,
  lastName: row.last_name,
  email: row.email,
  dni: row.dni,
  gender: row.gender,
  birthDate: row.birth_date,
  modality: row.modality,
  position: row.position,
  status: row.status,
  joinDate: row.join_date,
  cessationDate: row.cessation_date ?? "",
  sanitaryCardExpiry: row.sanitary_card_expiry,
  sanitaryCardDate: row.sanitary_card_expiry ?? legacy(row).sanitaryCardDate ?? '',
  sanitaryCardUnlock: row.sanitary_card_unlock,
  isTrainee: row.is_trainee,
  trainingEndDate: row.training_end_date,
  modalityChangeDate: row.modality_change_date,
  nextModality: row.next_modality,
  needsCompletion: row.needs_completion,
  holidayBalance: row.holiday_balance,
  lastEvaluationDate: row.last_evaluation_date,
  lastEvaluationScore: row.last_evaluation_score,
  lastStationEvaluated: row.last_station_evaluated,
  ...trainingRecognition(row),
  positionAbilities: row.position_abilities ?? [],
  pendingHolidays: row.pending_holidays ?? [],
  linkedAt: row.linked_at,
});

const mapUser = (row) => ({
  ...legacy(row),
  email: row.email,
  role: row.role,
  storeId: row.store_id,
  staffProfileId: row.staff_profile_id,
  name: row.first_name,
  lastName: row.last_name,
  status: row.status,
  registrationPending: row.registration_pending,
  createdAt: row.created_at,
});

const mapStore = (row) => ({
  ...legacy(row),
  name: row.name,
  city: row.city,
  ciudad: row.city,
  address: row.address,
  direccion: row.address,
  active: row.is_active,
  isActive: row.is_active,
  createdAt: row.created_at,
});

const mapSchedule = (row) => {
  const result = {
    ...legacy(row),
    uid: row.staff?.user_id ?? null,
    staffId: row.staff_id,
    storeId: row.store_id,
    weekKey: weekKey(row.week_start),
    // When the week was last saved; lets an old local draft know it is outdated.
    updatedAt: row.updated_at ?? null,
  };
  for (const shift of row.schedule_shifts ?? []) {
    const index = Math.round((new Date(`${shift.work_date}T12:00:00Z`) - new Date(`${row.week_start}T12:00:00Z`)) / 86400000);
    if (index < 0 || index > 6) continue;
    const metadata = shift.metadata && typeof shift.metadata === "object" ? shift.metadata : {};
    result[WEEKDAYS[index]] = {
      ...metadata,
      start: clock(shift.start_time) ?? metadata.start ?? "",
      end: clock(shift.end_time) ?? metadata.end ?? "",
      position: shift.position ?? metadata.position ?? "",
      off: shift.is_day_off,
      feriado: shift.is_holiday,
      holiday: shift.is_holiday,
      notes: shift.notes ?? metadata.notes ?? "",
    };
  }
  return result;
};

const mapStudy = (row) => {
  const result = { uid: row.staff?.user_id ?? null, staffId: row.staff_id };
  for (const day of row.days ?? []) {
    result[WEEKDAYS[day.weekday]] = {
      free: day.requests_day_off,
      blocks: (day.study_schedule_blocks ?? []).map((block) => ({
        ...(block.metadata && typeof block.metadata === "object" ? block.metadata : {}),
        start: clock(block.start_time),
        end: clock(block.end_time),
      })),
    };
  }
  return result;
};

const mappers = {
  users: mapUser,
  staff_profiles: mapStaff,
  stores: mapStore,
  feriados_trabajados: (row) => ({ ...legacy(row), uid: row.user_id, staffId: row.staff_id, storeId: row.store_id, date: row.holiday_date, name: row.name, type: row.balance_type, createdAt: row.created_at }),
  extra_hours: (row) => ({ ...legacy(row), uid: row.user_id, staffId: row.staff_id, storeId: row.store_id, fecha: row.work_date, inicio: clock(row.start_time), fin: clock(row.end_time), duracion: row.duration_minutes, durationMinutes: row.duration_minutes, extraMinutesPre: row.pre_shift_minutes, extraMinutesPost: row.post_shift_minutes, actividad: row.activity, source: row.source, sourceFile: row.source_file, importedAt: row.imported_at, segments: row.segments ?? [], dailyDetails: row.daily_details ?? [] }),
  ceses: (row) => ({ ...legacy(row), staffId: row.staff_id, storeId: row.store_id, joinDate: row.join_date, cessationDate: row.cessation_date, modality: row.previous_modality, nextModality: row.next_modality, isModalityChange: row.is_modality_change, desempenio: row.performance, motivoCese: row.cessation_reason, motivoReal: row.real_reason, comentario: row.store_comment, diasDescansoMedico: row.medical_leave_days, inasistencias: row.absences, tardanzas: row.tardiness, horasNocturnas: row.night_hours, horasExtras: row.extra_hours, feriados: row.holidays, descuentos: row.discounts, registeredAt: row.registered_at, lastUpdated: row.updated_at }),
  schedule_requests: (row) => ({ ...legacy(row), uid: row.user_id, staffId: row.staff_id, storeId: row.store_id, date: row.requested_date, shiftType: row.shift_type, startTime: clock(row.start_time), endTime: clock(row.end_time), reason: row.reason, status: row.status, adminComment: row.admin_comment, reviewedBy: row.reviewed_by, reviewedAt: row.reviewed_at, createdAt: row.created_at }),
  training_evaluations: (row) => ({ ...legacy(row), collaboratorId: row.staff_id, trainerId: row.trainer_id, trainerName: row.trainer_name_snapshot, storeId: row.store_id, date: row.evaluation_date, area: row.area, station: row.station_code, stationName: row.station_name, score: row.score, responses: row.responses ?? {}, feedback: row.feedback ?? {}, generalFindings: row.general_findings, status: row.status, step: row.current_step, collabSignature: row.collaborator_signature_url ?? row.collaborator_signature_path, trainerSignature: row.trainer_signature_url ?? row.trainer_signature_path, isEdited: row.is_edited, timestamp: row.created_at, lastUpdated: row.updated_at }),
};

const pathOf = (parts) => parts.filter((part) => part !== db && part != null).flatMap((part) => part?.path ?? String(part)).join("/");
export const collection = (...parts) => ({ kind: "collection", path: pathOf(parts) });
export const doc = (...parts) => {
  if (parts.length === 1 && parts[0]?.kind === "collection") return { kind: "doc", path: `${parts[0].path}/${crypto.randomUUID()}` };
  return { kind: "doc", path: pathOf(parts) };
};
export const where = (field, operator, value) => ({ kind: "where", field, operator, value });
export const orderBy = (field, direction = "asc") => ({ kind: "orderBy", field, direction });
export const limit = (count) => ({ kind: "limit", count });
export const query = (ref, ...constraints) => ({ ...ref, constraints: [...(ref.constraints ?? []), ...constraints] });
export const serverTimestamp = () => ({ __supabaseCompat: "serverTimestamp" });
export const arrayUnion = (...values) => ({ __supabaseCompat: "arrayUnion", values });

class DocumentSnapshot {
  constructor(ref, id, value) { this.ref = ref; this.id = String(id); this._value = value; }
  exists() { return this._value !== undefined && this._value !== null; }
  data() { return this._value; }
}
class QuerySnapshot {
  constructor(docs) { this.docs = docs; this.empty = docs.length === 0; this.size = docs.length; }
  forEach(callback) { this.docs.forEach(callback); }
}

const throwIfError = (error) => {
  if (!error) return;
  const next = new Error(error.message);
  next.code = error.code === "42501" ? "permission-denied" : error.code;
  throw next;
};

const applyConstraints = (items, constraints = []) => {
  let result = items;
  for (const constraint of constraints) {
    if (constraint.kind === "where") {
      result = result.filter(({ id, data }) => {
        const actual = constraint.field === "__name__" ? id : data?.[constraint.field];
        if (constraint.operator === "==") return actual === constraint.value;
        if (constraint.operator === "in") return constraint.value.includes(actual);
        if (constraint.operator === ">=") return actual >= constraint.value;
        if (constraint.operator === "<=") return actual <= constraint.value;
        if (constraint.operator === ">") return actual > constraint.value;
        if (constraint.operator === "<") return actual < constraint.value;
        if (constraint.operator === "array-contains") return Array.isArray(actual) && actual.includes(constraint.value);
        return false;
      });
    } else if (constraint.kind === "orderBy") {
      result = [...result].sort((a, b) => {
        const left = constraint.field === "__name__" ? a.id : a.data?.[constraint.field];
        const right = constraint.field === "__name__" ? b.id : b.data?.[constraint.field];
        const comparison = left === right ? 0 : left == null ? -1 : right == null ? 1 : left < right ? -1 : 1;
        return constraint.direction === "desc" ? -comparison : comparison;
      });
    } else if (constraint.kind === "limit") result = result.slice(0, constraint.count);
  }
  return result;
};

async function fetchRows(ref) {
  const segments = ref.path.split("/");
  const root = segments[0];
  let rows = [];
  let map = mappers[root] ?? ((row) => ({ ...legacy(row), ...row }));

  if (root === "schedules") {
    const storeFilter = ref.constraints?.find((item) => item.kind === "where" && item.field === "storeId" && item.operator === "==")?.value;
    const weekFilter = ref.constraints?.find((item) => item.kind === "where" && item.field === "weekKey" && item.operator === "==")?.value;
    let scheduleQuery = supabase.from("schedule_weeks").select("*,staff:staff_profiles(user_id),schedule_shifts(*)");
    if (storeFilter) scheduleQuery = scheduleQuery.eq("store_id", storeFilter);
    if (weekFilter) scheduleQuery = scheduleQuery.eq("week_start", isoDate(weekFilter));
    const result = await scheduleQuery;
    throwIfError(result.error); rows = result.data ?? []; map = mapSchedule;
  } else if (root === "study_schedules") {
    const daysResult = await supabase.from("study_schedule_days").select("*,study_schedule_blocks(*)");
    throwIfError(daysResult.error);
    const staffResult = await supabase.from("staff_profiles").select("id,user_id");
    throwIfError(staffResult.error);
    const staffById = new Map((staffResult.data ?? []).map((staff) => [staff.id, staff]));
    const grouped = (daysResult.data ?? []).reduce((result, day) => {
      const days = result.get(day.staff_id) ?? [];
      days.push(day);
      result.set(day.staff_id, days);
      return result;
    }, new Map());
    rows = [...grouped].map(([staffId, days]) => ({ staff_id: staffId, staff: staffById.get(staffId), days }));
    map = mapStudy;
  } else if (root === "nocturnidad") {
    rows = [];
  } else if (segments[0] === "stores" && segments[2] === "config") {
    const result = await supabase.from("store_configs").select("*").eq("store_id", segments[1]);
    throwIfError(result.error); rows = result.data ?? []; map = (row) => row.value ?? {};
  } else if (segments[0] === "stores" && segments[2] === "positioning_requirements") {
    const result = await supabase.from("store_positioning_requirements").select("*").eq("store_id", segments[1]);
    throwIfError(result.error); rows = result.data ?? []; map = (row) => row.requirements ?? {};
  } else if (root === "positioning_requirements") {
    const result = await supabase.from("store_positioning_requirements").select("*");
    throwIfError(result.error); rows = result.data ?? []; map = (row) => row.requirements ?? {};
  } else if (segments[0] === "stores" && segments[2] === "sales_config") {
    const result = await supabase.from("sales_month_configs").select("*").eq("store_id", segments[1]);
    throwIfError(result.error); rows = result.data ?? []; map = (row) => ({ monthlyData: row.monthly_data ?? {}, dailyHourlyParts: row.daily_hourly_parts ?? {}, realSalesData: row.real_sales_data ?? {}, hourlyParticipation: row.real_sales_data?.hourlyParticipation ?? null });
  } else if (segments[0] === "stores" && segments[2] === "sales_history") {
    const result = await supabase.from("sales_daily_history").select("*").eq("store_id", segments[1]);
    throwIfError(result.error); rows = result.data ?? []; map = mapSalesHistoryRow;
  } else {
    const table = ROOT_TABLE[root];
    if (!table) throw new Error(`Colección no migrada a Supabase: ${ref.path}`);
    const result = await supabase.from(table).select("*");
    throwIfError(result.error); rows = result.data ?? [];
    if (root === "training_evaluations") {
      const paths = [...new Set(rows.flatMap((row) => [row.collaborator_signature_path, row.trainer_signature_path]).filter(Boolean))];
      if (paths.length) {
        const signed = await supabase.storage.from("training-signatures").createSignedUrls(paths, 3600);
        if (!signed.error) {
          const urls = new Map((signed.data ?? []).map((item) => [item.path, item.signedUrl]));
          rows = rows.map((row) => ({
            ...row,
            collaborator_signature_url: urls.get(row.collaborator_signature_path),
            trainer_signature_url: urls.get(row.trainer_signature_path),
          }));
        }
      }
    }
  }

  const items = rows.map((row) => {
    let id = row.id ?? row.firestore_id;
    if (root === "schedules") id = `${row.staff_id}_${weekKey(row.week_start)}`;
    else if (root === "study_schedules") id = row.staff?.user_id ?? row.staff_id;
    else if (segments[2] === "config") id = row.config_key;
    else if (segments[2] === "positioning_requirements" || root === "positioning_requirements") id = row.requirement_key;
    else if (segments[2] === "sales_config") id = row.month_start?.slice(0, 7);
    else if (segments[2] === "sales_history") id = row.sales_date;
    return { id: String(id), data: map(row), row };
  });
  return applyConstraints(items, ref.constraints);
}

// Dedicated read-only export query: filter in SQL and page past the API row cap.
export async function getStoreStaffForStudyExport(storeId) {
  if (!storeId) throw new Error('No se pudo identificar la tienda.');
  const rows = [];
  let offset = 0;
  while (true) {
    const result = await supabase.from('staff_profiles')
      .select('*', { count: 'exact' })
      .eq('store_id', storeId)
      .order('id', { ascending: true })
      .range(offset, offset + 499);
    throwIfError(result.error);
    if (!Number.isInteger(result.count) || result.count < 0) {
      throw new Error('No se pudo comprobar que la lista de colaboradores esté completa.');
    }
    const page = result.data ?? [];
    if (!page.length && offset < result.count) {
      throw new Error('La lista de colaboradores está incompleta. Vuelve a intentar la descarga.');
    }
    rows.push(...page);
    offset += page.length;
    if (offset >= result.count) break;
  }
  return rows.map(row => ({ ...mapStaff(row), id: String(row.id) }));
}

export async function getDocs(ref) {
  const items = await fetchRows(ref);
  return new QuerySnapshot(items.map((item) => new DocumentSnapshot(doc(ref, item.id), item.id, item.data)));
}

export async function getDoc(ref) {
  const segments = ref.path.split("/");
  const id = segments.at(-1);
  if (segments[0] === "schedules") {
    const match = id.match(/^(.*?)_(\d{4}-\d{2}-\d{2})_to_\d{4}-\d{2}-\d{2}$/);
    if (match) {
      // Resolver ids legacy de Firebase (no-UUID) a su UUID real por firestore_id,
      // para no romper el filtro sobre la columna uuid staff_id.
      let staffId = match[1];
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(staffId)) {
        const resolved = await supabase.from("staff_profiles").select("id").eq("firestore_id", staffId).maybeSingle();
        throwIfError(resolved.error);
        if (!resolved.data) return new DocumentSnapshot(ref, id, undefined);
        staffId = resolved.data.id;
      }
      const result = await supabase
        .from("schedule_weeks")
        .select("*,staff:staff_profiles(user_id),schedule_shifts(*)")
        .eq("staff_id", staffId)
        .eq("week_start", match[2])
        .maybeSingle();
      throwIfError(result.error);
      return new DocumentSnapshot(ref, id, result.data ? mapSchedule(result.data) : undefined);
    }
  }
  if (segments[0] === "study_schedules") {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    // Si el id es UUID puede ser el id del perfil o el user_id (auth).
    // Si NO es UUID, es un id legacy de Firebase → resolver por firestore_id.
    const staffQuery = isUuid
      ? supabase.from("staff_profiles").select("id,user_id").or(`id.eq.${id},user_id.eq.${id}`)
      : supabase.from("staff_profiles").select("id,user_id").eq("firestore_id", id);
    const staff = await staffQuery.maybeSingle();
    throwIfError(staff.error);
    if (!staff.data) return new DocumentSnapshot(ref, id, undefined);
    const days = await supabase.from("study_schedule_days").select("*,study_schedule_blocks(*)").eq("staff_id", staff.data.id);
    throwIfError(days.error);
    return new DocumentSnapshot(ref, id, mapStudy({ staff_id: staff.data.id, staff: staff.data, days: days.data ?? [] }));
  }
  const parent = { kind: "collection", path: segments.slice(0, -1).join("/") };
  const items = await fetchRows(parent);
  const item = items.find((candidate) => candidate.id === id || String(candidate.row?.firestore_id) === id);
  return new DocumentSnapshot(ref, id, item?.data);
}

const oldToColumns = {
  users: { email: "email", role: "role", storeId: "store_id", staffProfileId: "staff_profile_id", name: "first_name", lastName: "last_name", status: "status", registrationPending: "registration_pending", createdAt: "created_at" },
  staff_profiles: { uid: "user_id", storeId: "store_id", name: "first_name", lastName: "last_name", email: "email", dni: "dni", gender: "gender", birthDate: "birth_date", modality: "modality", position: "position", status: "status", joinDate: "join_date", cessationDate: "cessation_date", sanitaryCardExpiry: "sanitary_card_expiry", sanitaryCardUnlock: "sanitary_card_unlock", isTrainee: "is_trainee", trainingEndDate: "training_end_date", modalityChangeDate: "modality_change_date", nextModality: "next_modality", needsCompletion: "needs_completion", holidayBalance: "holiday_balance", lastEvaluationDate: "last_evaluation_date", lastEvaluationScore: "last_evaluation_score", lastStationEvaluated: "last_station_evaluated", trainingScores: "training_scores", skills: "position_abilities", positionAbilities: "position_abilities", pendingHolidays: "pending_holidays", linkedAt: "linked_at" },
  stores: { name: "name", city: "city", ciudad: "city", address: "address", direccion: "address", active: "is_active", isActive: "is_active", createdAt: "created_at" },
  feriados_trabajados: { uid: "user_id", staffId: "staff_id", storeId: "store_id", date: "holiday_date", name: "name", type: "balance_type", createdAt: "created_at" },
  extra_hours: { uid: "user_id", staffId: "staff_id", storeId: "store_id", fecha: "work_date", periodStart: "work_date", inicio: "start_time", entrada: "start_time", fin: "end_time", salida: "end_time", durationMinutes: "duration_minutes", duracion: "duration_minutes", extraMinutesPre: "pre_shift_minutes", extraMinutesPost: "post_shift_minutes", actividad: "activity", source: "source", sourceFile: "source_file", importedAt: "imported_at", segments: "segments", dailyDetails: "daily_details" },
  ceses: { staffId: "staff_id", storeId: "store_id", joinDate: "join_date", cessationDate: "cessation_date", modality: "previous_modality", nextModality: "next_modality", isModalityChange: "is_modality_change", desempenio: "performance", motivoCese: "cessation_reason", motivoReal: "real_reason", comentario: "store_comment", diasDescansoMedico: "medical_leave_days", inasistencias: "absences", tardanzas: "tardiness", horasNocturnas: "night_hours", horasExtras: "extra_hours", feriados: "holidays", descuentos: "discounts", registeredAt: "registered_at", lastUpdated: "updated_at" },
  schedule_requests: { uid: "user_id", staffId: "staff_id", storeId: "store_id", date: "requested_date", shiftType: "shift_type", startTime: "start_time", endTime: "end_time", reason: "reason", status: "status", adminComment: "admin_comment", reviewedBy: "reviewed_by", reviewedAt: "reviewed_at", createdAt: "created_at" },
  training_evaluations: { collaboratorId: "staff_id", trainerId: "trainer_id", storeId: "store_id", date: "evaluation_date", area: "area", station: "station_code", stationName: "station_name", score: "score", responses: "responses", feedback: "feedback", generalFindings: "general_findings", status: "status", step: "current_step", collabSignature: "collaborator_signature_path", trainerSignature: "trainer_signature_path", isEdited: "is_edited", timestamp: "created_at", lastUpdated: "updated_at" },
};

function columnsFor(root, data, previous = {}) {
  const clean = unwrapSpecialValues(data, previous);
  const mapping = oldToColumns[root] ?? {};
  const columns = {};
  const unhandled = {};
  for (const [key, value] of Object.entries(clean)) {
    if (key.startsWith("trainingScores.")) {
      const station = key.slice("trainingScores.".length);
      columns.training_scores = { ...(previous.trainingScores ?? {}), [station]: value };
      continue;
    }
    const column = mapping[key];
    if (column && ["collaborator_signature_path", "trainer_signature_path"].includes(column) && typeof value === "string" && /^https?:/.test(value)) continue;
    if (column) {
      if (root === "ceses" && ["medical_leave_days", "absences", "night_hours", "extra_hours", "holidays", "discounts"].includes(column)) {
        const numericValue = value === "" || value === null || value === undefined ? 0 : Number(value);
        if (!Number.isFinite(numericValue) || numericValue < 0) {
          throw new Error(`El campo ${key} debe ser un número mayor o igual a cero.`);
        }
        columns[column] = numericValue;
      } else {
        columns[column] = value === "" && ["cessation_date", "join_date", "birth_date", "training_end_date", "modality_change_date", "next_modality", "sanitary_card_expiry", "sanitary_card_unlock", "last_evaluation_date", "last_station_evaluated"].includes(column) ? null : value;
      }
    }
    else if (key !== "id" && key !== "firestore_path") unhandled[key] = value;
  }
  if (Object.keys(unhandled).length) columns.legacy_data = { ...(previous ?? {}), ...unhandled };
  return columns;
}

async function resolveNativeStaffIdentity(data, { required = false, requireAccount = required } = {}) {
  let prepared = { ...data };
  const key = prepared.staffId || prepared.uid;
  const needsResolve = !prepared.staffId
    || !UUID_RE.test(String(prepared.staffId))
    || !prepared.storeId
    || (prepared.uid && !UUID_RE.test(String(prepared.uid)));

  if (!needsResolve) return prepared;
  if (!key) {
    if (required) throw new Error("No se pudo identificar al colaborador de la solicitud.");
    return prepared;
  }

  const query = UUID_RE.test(String(key))
    ? supabase.from("staff_profiles").select("id,store_id,user_id").or(`id.eq.${key},user_id.eq.${key}`).limit(1)
    : supabase.from("staff_profiles").select("id,store_id,user_id").eq("firestore_id", key).limit(1);
  const owner = await query;
  throwIfError(owner.error);
  const profile = owner.data?.[0];

  if (!profile) {
    if (required) throw new Error("No se encontró el perfil vinculado del colaborador.");
    return prepared;
  }
  if (requireAccount && !profile.user_id) {
    throw new Error("El colaborador no tiene una cuenta vinculada para enviar solicitudes.");
  }

  prepared = {
    ...prepared,
    staffId: profile.id,
    storeId: prepared.storeId || profile.store_id,
    uid: profile.user_id || null,
  };
  return prepared;
}

const SCHEDULE_NUMERIC_FIELDS = new Set(["extraHours", "extraHoursPre", "extraHoursPost", "extraMinutes", "extraMinutesPre", "extraMinutesPost"]);
const sanitizeScheduleMetadata = (metadata) => {
  const out = {};
  for (const [key, value] of Object.entries(metadata ?? {})) {
    if (SCHEDULE_NUMERIC_FIELDS.has(key)) {
      if (value === "" || value === null || value === undefined) continue;
      const num = Number(value);
      out[key] = Number.isFinite(num) ? num : null;
    } else {
      out[key] = value;
    }
  }
  return out;
};

async function saveSchedule(ref, data) {
  const match = ref.path.split("/").at(-1).match(/^(.*?)_(\d{4}-\d{2}-\d{2})_to_\d{4}-\d{2}-\d{2}$/);
  const staffId = data.staffId ?? match?.[1];
  const start = isoDate(data.weekKey) ?? match?.[2];
  if (!staffId || !start) throw new Error("Horario sin colaborador o semana válida.");
  const days = WEEKDAYS.map((day, index) => {
    const shift = data[day] ?? {};
    const { start: shiftStart = "", end = "", position = "", off = false, feriado, holiday = false, notes = "", ...metadata } = shift;
    return { date: addDays(start, index), start: shiftStart, end, position, off: Boolean(off), holiday: Boolean(feriado ?? holiday), notes, metadata: sanitizeScheduleMetadata(metadata) };
  });
  const result = await supabase.rpc("save_weekly_schedules", { p_week_start: start, p_changes: [{ staffId, days }] });
  throwIfError(result.error);
}

async function saveStudy(ref, data) {
  let staffId = data.staffId;
  if (!staffId) {
    const id = ref.path.split("/").at(-1);
    const result = await supabase.from("staff_profiles").select("id").or(`id.eq.${id},user_id.eq.${id}`).maybeSingle();
    throwIfError(result.error); staffId = result.data?.id;
  }
  if (!staffId) throw new Error("No se encontró el colaborador del horario de estudios.");
  const schedule = Object.fromEntries(WEEKDAYS.map((day) => [day, {
    free: Boolean(data[day]?.free),
    blocks: (data[day]?.blocks ?? []).map((block) => ({ start: block.start ?? block.startTime, end: block.end ?? block.endTime })),
  }]));
  const result = await supabase.rpc("save_study_schedule", { p_staff_id: staffId, p_schedule: schedule });
  throwIfError(result.error);
}

async function persist(ref, data, merge) {
  const segments = ref.path.split("/");
  const root = segments[0];
  const id = segments.at(-1);
  if (root === "schedules") return saveSchedule(ref, data);
  if (root === "study_schedules") return saveStudy(ref, data);
  if (segments[0] === "stores" && segments[2] === "config") {
    const result = await supabase.from("store_configs").upsert({ store_id: segments[1], config_key: id, value: data }, { onConflict: "store_id,config_key" });
    return throwIfError(result.error);
  }
  if (segments[0] === "stores" && segments[2] === "positioning_requirements") {
    const result = await supabase.from("store_positioning_requirements").upsert({ store_id: segments[1], requirement_key: id, requirements: data }, { onConflict: "store_id,requirement_key" });
    return throwIfError(result.error);
  }
  if (segments[0] === "stores" && segments[2] === "sales_config") {
    const result = await supabase.from("sales_month_configs").upsert({ store_id: segments[1], month_start: `${id}-01`, monthly_data: data.monthlyData ?? {}, daily_hourly_parts: data.dailyHourlyParts ?? {}, real_sales_data: { ...(data.realSalesData ?? {}), hourlyParticipation: data.hourlyParticipation ?? data.realSalesData?.hourlyParticipation ?? null } }, { onConflict: "store_id,month_start" });
    return throwIfError(result.error);
  }
  if (segments[0] === "stores" && segments[2] === "sales_history") {
    const result = await supabase.rpc("save_sales_history_batch", {
      p_store_id: segments[1],
      p_days: [salesHistoryDayPayload(id, data)],
    });
    throwIfError(result.error);
    return id;
  }
  const table = ROOT_TABLE[root];
  if (!table) throw new Error(`Escritura no migrada a Supabase: ${ref.path}`);
  const previousSnap = merge ? await getDoc(ref) : null;
  const previous = previousSnap?.data() ?? {};
  if (root === "staff_profiles" && merge) {
    const session = await supabase.auth.getSession();
    const isOwner = previous.uid && previous.uid === session.data.session?.user?.id;
    const selfKeys = Object.keys(data).filter((key) => !["id"].includes(key));
    const allowedSelfKeys = new Set(["birthDate", "skills", "positionAbilities", "pendingHolidays"]);
    if (isOwner && selfKeys.every((key) => allowedSelfKeys.has(key))) {
      const abilities = data.skills ?? data.positionAbilities;
      const result = await supabase.rpc("update_own_staff_profile", {
        p_birth_date: data.birthDate ?? null,
        p_position_abilities: abilities ?? null,
        p_pending_holidays: data.pendingHolidays ?? null,
      });
      throwIfError(result.error);
      return id;
    }
  }
  let prepared = merge ? { ...previous, ...data } : { ...data };
  if (root === 'staff_profiles' && merge) {
    // A profile edit must not copy derived competition skills into manual training.
    if (!Object.hasOwn(data, 'skills')) prepared.skills = previous.baseSkills ?? previous.skills;
    if (!Object.hasOwn(data, 'trainingScores')) prepared.trainingScores = previous.baseTrainingScores ?? previous.trainingScores;
    if (!Object.hasOwn(data, 'positionAbilities')) prepared.positionAbilities = prepared.skills;
    for (const key of ['baseSkills','baseTrainingScores','competitionCertifications','championships']) delete prepared[key];
  }
  if (["extra_hours", "feriados_trabajados", "schedule_requests"].includes(root)) {
    // staff_id y user_id son columnas uuid con FK. El identificador entrante
    // (staffId o uid) puede ser: el uuid del perfil, un user_id de auth, o un
    // id legacy de Firebase (no-uuid). Resolvemos el perfil real para:
    //   - normalizar staff_id al uuid de staff_profiles (un id legacy como
    //     staff_id rompe con "invalid input syntax for type uuid"),
    //   - completar store_id,
    //   - fijar user_id al auth.users real o null (un id de staff_profiles
    //     como user_id viola la FK *_user_id_fkey).
    prepared = await resolveNativeStaffIdentity(prepared);
  }
  if (root === "extra_hours") {
    const toMinutes = (start, end) => {
      if (!start || !end) return 0;
      const [startHour, startMinute] = start.split(":").map(Number);
      const [endHour, endMinute] = end.split(":").map(Number);
      let minutes = endHour * 60 + endMinute - startHour * 60 - startMinute;
      if (minutes < 0) minutes += 1440;
      return minutes;
    };
    prepared.durationMinutes = Number.isFinite(Number(prepared.durationMinutes))
      ? Number(prepared.durationMinutes)
      : toMinutes(prepared.inicio ?? prepared.entrada, prepared.fin ?? prepared.salida);
    delete prepared.duracion;
  }
  if (root === "training_evaluations") {
    for (const [field, suffix] of [["collabSignature", "collaborator"], ["trainerSignature", "trainer"]]) {
      const value = prepared[field];
      if (typeof value !== "string" || !value.startsWith("data:image/png;base64,")) continue;
      const blob = await (await fetch(value)).blob();
      const path = `${prepared.storeId}/${prepared.collaboratorId}/${Date.now()}-${suffix}.png`;
      const upload = await supabase.storage.from("training-signatures").upload(path, blob, { contentType: "image/png", upsert: false });
      throwIfError(upload.error);
      prepared[field] = path;
    }
  }
  const isUuid = (value) => typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  const columns = columnsFor(root, prepared, root === 'staff_profiles'
    ? { ...legacy(previous), trainingScores: previous.baseTrainingScores ?? previous.trainingScores }
    : legacy(previous));
  const entityWithUuid = ["staff_profiles", "stores", "users"].includes(root);
  let result;
  if (root === "users") {
    result = await supabase.from(table).update(columns).eq("id", id).select("id").single();
  } else if (entityWithUuid) {
    // id es uuid con default gen_random_uuid(). Si el id entrante es un uuid
    // válido lo respetamos; si es un id legacy de Firebase lo tratamos como
    // firestore_id para no violar el tipo uuid de la columna id.
    if (isUuid(id)) {
      columns.id = id;
      result = await supabase.from(table).upsert(columns).select("id").single();
    } else {
      columns.firestore_id = id;
      result = await supabase.from(table).upsert(columns, { onConflict: "firestore_id" }).select("id").single();
    }
  } else if (/^\d+$/.test(id)) {
    result = await supabase.from(table).update(columns).eq("id", Number(id)).select("id").single();
  } else {
    columns.firestore_id = id;
    result = await supabase.from(table).upsert(columns, { onConflict: "firestore_id" }).select("id").single();
  }
  throwIfError(result.error);
  return result.data?.id ?? id;
}

export const setDoc = (ref, data, options = {}) => persist(ref, data, Boolean(options.merge));

// GeoVictoria identifica un periodo, no un documento de Firebase. La clave
// coincide con los registros migrados y su índice único evita duplicados.
export async function saveGeoVictoriaExtraHours(data) {
  const prepared = await resolveNativeStaffIdentity(data, { required: true, requireAccount: false });
  const start = prepared.periodStart || prepared.fecha;
  const end = prepared.periodEnd || prepared.fecha;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '') || !/^\d{4}-\d{2}-\d{2}$/.test(end || '') || end < start) {
    throw new Error('El periodo de horas extras no es válido.');
  }
  const sourceKey = `geovictoria:${prepared.staffId}:${start}:${end}`;
  const columns = columnsFor('extra_hours', {
    ...prepared,
    periodStart: start,
    periodEnd: end,
    source: 'geovictoria_extra_hours',
  });
  // duracion es una etiqueta ("2h 30m"); en Postgres se guardan minutos.
  columns.duration_minutes = Number(prepared.durationMinutes ?? prepared.totalExtraMinutes);
  if (!Number.isFinite(columns.duration_minutes) || columns.duration_minutes < 0) {
    throw new Error('La duración de horas extras no es válida.');
  }
  columns.source_key = sourceKey;
  const findExisting = async () => {
    const result = await supabase.from('extra_hours').select('id').eq('source_key', sourceKey).maybeSingle();
    throwIfError(result.error);
    return result.data;
  };
  const updateExisting = async (existing) => {
    const result = await supabase.from('extra_hours').update(columns).eq('id', existing.id).select('id').single();
    throwIfError(result.error);
    return { id: String(result.data.id), created: false };
  };
  const existing = await findExisting();
  if (existing) return updateExisting(existing);

  // Algunas importaciones anteriores tienen ID nativo pero no source_key.
  const historical = await supabase.from('extra_hours').select('id,work_date,legacy_data,segments')
    .eq('staff_id', prepared.staffId).eq('store_id', prepared.storeId)
    .eq('source', 'geovictoria_extra_hours').is('source_key', null);
  throwIfError(historical.error);
  const matches = (historical.data ?? []).filter((row) => {
    const oldStart = legacy(row).periodStart || row.segments?.[0]?.periodStart || row.work_date;
    const oldEnd = legacy(row).periodEnd || row.segments?.[0]?.periodEnd || row.work_date;
    return oldStart === start && oldEnd === end;
  });
  if (matches.length > 1) throw new Error('Hay varios registros para el mismo colaborador y periodo. Revisa el historial antes de importar.');
  if (matches.length === 1) return updateExisting(matches[0]);

  const result = await supabase.from('extra_hours').insert(columns).select('id').single();
  // El índice de source_key es parcial: no admite el onConflict genérico.
  // Si otra importación ganó la carrera, actualizar su registro por ID nativo.
  if (result.error?.code === '23505') {
    const concurrent = await findExisting();
    if (concurrent) return updateExisting(concurrent);
  }
  throwIfError(result.error);
  return { id: String(result.data.id), created: true };
}

export async function updateDoc(ref, data) {
  const current = await getDoc(ref);
  if (!current.exists()) throw new Error(`Documento no encontrado: ${ref.path}`);
  const previous = current.data();
  const base = ref.path.split('/')[0] === 'staff_profiles'
    ? { ...previous, skills: previous.baseSkills ?? previous.skills, trainingScores: previous.baseTrainingScores ?? previous.trainingScores }
    : previous;
  return persist(ref, unwrapSpecialValues(data, base), true);
}
export async function addDoc(ref, data) {
  if (ref.path === "schedule_requests") {
    // Las solicitudes nuevas usan la identidad nativa de Postgres. La ruta
    // genérica genera un firestore_id que las reglas de migración ya rechazan.
    const prepared = await resolveNativeStaffIdentity(data, { required: true });
    const columns = columnsFor("schedule_requests", prepared);
    // serverTimestamp() en esta capa se convierte en la hora del dispositivo;
    // usar el default de la base para registrar la hora real de recepción.
    delete columns.created_at;
    const result = await supabase.from("schedule_requests").insert(columns).select("id").single();
    throwIfError(result.error);
    return doc(ref, String(result.data.id));
  }
  const target = doc(ref);
  const persistedId = await persist(target, data, false);
  return doc(ref, String(persistedId));
}
export async function deleteDoc(ref) {
  const segments = ref.path.split("/");
  const root = segments[0];
  const id = segments.at(-1);
  if (root === "study_schedules") return saveStudy(ref, {});
  const table = ROOT_TABLE[root];
  if (!table) throw new Error(`Eliminación no migrada a Supabase: ${ref.path}`);
  const entityWithUuid = ["staff_profiles", "stores", "users"].includes(root);
  const result = entityWithUuid
    ? await supabase.from(table).delete().eq("id", id)
    : /^\d+$/.test(id)
      ? await supabase.from(table).delete().eq("id", Number(id))
      : await supabase.from(table).delete().eq("firestore_id", id);
  throwIfError(result.error);
}

export function onSnapshot(ref, onNext, onError) {
  let active = true;
  const emit = async () => {
    try {
      const snapshot = ref.kind === "doc" ? await getDoc(ref) : await getDocs(ref);
      if (active) onNext(snapshot);
    } catch (error) { if (active && onError) onError(error); }
  };
  emit();
  const segments = ref.path.split("/");
  const root = segments[0];
  // Las colecciones anidadas de una tienda viven en tablas distintas a
  // `stores`. Suscribirse a `stores` impedía recibir cambios de configuración
  // como el bloqueo de horarios hasta que el usuario recargara la página.
  const table = root === "stores" && segments[2] === "config"
    ? "store_configs"
    : root === "stores" && segments[2] === "positioning_requirements"
      ? "store_positioning_requirements"
      : root === "stores" && segments[2] === "sales_config"
        ? "sales_month_configs"
        : root === "stores" && segments[2] === "sales_history"
          ? "sales_daily_history"
          : ROOT_TABLE[root] ?? (root === "schedules" ? "schedule_weeks" : root === "study_schedules" ? "study_schedule_days" : null);
  const channel = table ? supabase.channel(`legacy:${ref.path}:${crypto.randomUUID()}`).on("postgres_changes", { event: "*", schema: "public", table }, emit).subscribe() : null;
  return () => { active = false; if (channel) supabase.removeChannel(channel); };
}

export function writeBatch() {
  const operations = [];
  return {
    set: (ref, data, options) => operations.push({ kind: "set", ref, data, options }),
    update: (ref, data) => operations.push({ kind: "update", ref, data }),
    delete: (ref) => operations.push({ kind: "delete", ref }),
    commit: async () => {
      if (!operations.length) return;

      const allSalesSets = operations.every((operation) => {
        const parts = operation.ref.path.split("/");
        return operation.kind === "set" && parts[0] === "stores" && parts[2] === "sales_history";
      });
      if (allSalesSets) {
        const storeIds = new Set(operations.map((operation) => operation.ref.path.split("/")[1]));
        if (storeIds.size !== 1) throw new Error("Un lote de ventas solo puede contener una tienda.");
        const result = await supabase.rpc("save_sales_history_batch", {
          p_store_id: operations[0].ref.path.split("/")[1],
          p_days: operations.map((operation) => salesHistoryDayPayload(
            operation.ref.path.split("/")[3],
            operation.data,
          )),
        });
        throwIfError(result.error);
        return;
      }

      for (const operation of operations) {
        if (operation.kind === "set") await setDoc(operation.ref, operation.data, operation.options);
        else if (operation.kind === "update") await updateDoc(operation.ref, operation.data);
        else await deleteDoc(operation.ref);
      }
    },
  };
}

export default db;
