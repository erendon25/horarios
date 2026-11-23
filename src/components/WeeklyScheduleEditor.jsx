import { isBukScheduleExempt, orderScheduleStaff } from '../services/scheduleStaffOrder.js';
// WeeklyScheduleEditor.jsx – versión con detección de conflictos corregida
import React, { useEffect, useState, useRef, useMemo } from 'react';
import { getFirestore, writeBatch, doc, getDoc, setDoc, collection, query, where, onSnapshot, getDocs } from '../lib/supabase/firestoreCompat';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useScheduleDraft } from '../hooks/useScheduleDraft';
import ScheduleHeatmapMatrix from './ScheduleHeatmapMatrix';
import { useHeatmapMove } from '../hooks/useHeatmapMove';
import WeeklyScheduleExcelButton from './WeeklyScheduleExcelButton';
import { getHeatmapAssignments, getProjectionForDay, getExportShiftSegments, getPositionSegments, canLimitPositionCoverage } from '../services/scheduleExportData';
import { summarizeProjectionHours } from '../services/projectionHours';
import ProjectionHoursSummary from './ProjectionHoursSummary';
import ScheduleRestDayMetric from './ScheduleRestDayMetric';
import { countAssignedRestDays } from '../services/scheduleRestDays';
import ScheduleFocusToolbar from './ScheduleFocusToolbar';
import ScheduleFocusStaffPanel from './ScheduleFocusStaffPanel';
import ScheduleFocusShiftEditor from './ScheduleFocusShiftEditor';
import { useCoveragePlacement } from '../hooks/useCoveragePlacement';
import { CoveragePlacementDialog, ScheduleWeekDialog, StaffInfoDialog, contextShiftLabel } from './ScheduleContextDialogs';
import { workCategory } from '../services/coverageInsights';
import { placementFingerprint } from '../services/coveragePlacement';
import { bukPlanningWarnings } from '../services/bukPlanningWarnings';
import HeatmapCoverageCandidatesDialog from './HeatmapCoverageCandidatesDialog';
import { getHeatmapCoverageCandidates } from '../services/heatmapCoverageCandidates';
import { operationalStaffCount } from '../services/projectionStaffCount';
import SchedulePositionControl from './SchedulePositionControl';
import { planHeatmapTransfer, replacePositionInterval } from '../services/heatmapTransfers';
import { exportGroupedPositionsPDF, exportExtraHoursReport } from './PDFExport';
import { calculateScheduleTotals, calculateScheduleDay, formatScheduleMinutes, getScheduleBreak, requiresScheduleBreak, getScheduleBreakOptions, scheduleBreakLabel } from '../services/scheduleHours';
import ScheduleBreakControl from './ScheduleBreakControl';
import BukScheduleTools from './BukScheduleTools';
import BukApprovedShiftControl from './BukApprovedShiftControl';
import { getAvailableApprovedBukOptions, makeApprovedBukPatch, getBukRestDays, applyBukSchedulePatch } from '../services/bukSchedule';
import { getShiftAvailability, filterShiftsByAvailability } from '../services/shiftAvailability';
import { FaInfoCircle, FaExclamationTriangle, FaExclamationCircle } from 'react-icons/fa';
import {
    Calendar,
    Save,
    Download,
    Calculator,
    Filter,
    Clock,
    Users,
    AlertCircle,
    CheckCircle,
    X,
    Home,
    ChevronLeft,
    ChevronRight,
    Search,
    ClipboardList,
    Copy
} from 'lucide-react';
import { HOURS } from './ScheduleHeatmapMatrix';
import ModalSelectorDePosiciones from './ModalSelectorDePosiciones';
import { HOLIDAYS_2026, isHoliday } from '../constants/holidays';

const weekdays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const weekdayLabels = {
    monday: 'Lunes',
    tuesday: 'Martes',
    wednesday: 'Miércoles',
    thursday: 'Jueves',
    friday: 'Viernes',
    saturday: 'Sábado',
    sunday: 'Domingo'
};

const getWeekKey = (s) => {
    if (!s) return '';

    const [Y, M, D] = s.split('-').map(Number);
    const start = new Date(Y, M - 1, D);   // lunes exacto (local)

    if (isNaN(start.getTime())) return '';

    // crear fin de semana sin trucos
    const end = new Date(start);
    end.setDate(start.getDate() + 6);

    const format = (date) =>
        [
            date.getFullYear(),
            String(date.getMonth() + 1).padStart(2, '0'),
            String(date.getDate()).padStart(2, '0'),
        ].join('-');

    return `${format(start)}_to_${format(end)}`;
};

const getScheduleDocRef = (db, staffId, weekKey) =>
    doc(db, 'schedules', `${staffId}_${weekKey}`);

const getEffectiveModality = (person, dateStr) => {
    if (!person || !person.modalityChangeDate || !person.nextModality || !dateStr) {
        return person?.modality || '';
    }
    // Comparación lexicográfica de fechas ISO (YYYY-MM-DD)
    if (dateStr >= person.modalityChangeDate) {
        return person.nextModality;
    }
    return person.modality;
};

const normalizePosition = (position) =>
    String(position || '')
        .trim()
        .replace(/#\d+$/g, '')
        .replace(/\s+/g, ' ')
        .toLowerCase();

const isOperationallyActiveStaff = (person, referenceDate = new Date()) => {
    if (!person || person.status === 'inactive') return false;

    const normalizedName = `${person.name || ''} ${person.lastName || ''}`
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase();

    if (person.reconstructed_from_history === true || normalizedName.startsWith('historico ')) {
        return false;
    }

    const cessationDate = person.cessationDate || person.terminationDate;
    if (!cessationDate) return true;

    const parsedCessation = new Date(`${cessationDate}T00:00:00`);
    if (Number.isNaN(parsedCessation.getTime())) return true;

    const cutoff = new Date(referenceDate);
    cutoff.setHours(0, 0, 0, 0);
    return parsedCessation >= cutoff;
};

export default function WeeklyScheduleEditor() {
    const { currentUser, userRole } = useAuth();
    const [focusMode, setFocusMode] = useState(() => typeof window === 'undefined' || new URLSearchParams(window.location.search).get('vista') !== 'clasica');
    const [focusPanelOpen, setFocusPanelOpen] = useState(false);
    const [focusSelectedId, setFocusSelectedId] = useState(null);
    const [focusSearch, setFocusSearch] = useState('');
    const [focusListFilter, setFocusListFilter] = useState('all');
    const [staffModalityFilter,setStaffModalityFilter]=useState('all');
    const [staffCategoryFilter,setStaffCategoryFilter]=useState('all');
    const [previewWeek,setPreviewWeek]=useState(false);
    const [infoStaffId,setInfoStaffId]=useState(null);
    const focusListScroll = useRef(null);
    const focusStaffButton = useRef(null);
    const [coverageSelection, setCoverageSelection] = useState(null);
    const [coverageResetKey, setCoverageResetKey] = useState(0);
    const coverageSelectionRef=useRef(null);
    const coverageActionContext=useRef(null);
    const coverageControls = useRef(null);
    const coverageScopeRef = useRef('');
    const [staff, setStaff] = useState([]);
    const [positions, setPositions] = useState([]);
    const [projectionPositions, setProjectionPositions] = useState([]);
    const [requirements, setRequirements] = useState({});
    const [projectionLoadState, setProjectionLoadState] = useState({ storeId: '', status: 'loading' });
    const [selectedDay, setSelectedDay] = useState('monday');
    const [weekStartDate, setWeekStartDate] = useState('');
    const [modalityFilter, setModalityFilter] = useState('Todos');
    const [positionFilter, setPositionFilter] = useState('Todas');
    const [excludeTraineesFilter, setExcludeTraineesFilter] = useState(false);
    const [prevWeekSchedules, setPrevWeekSchedules] = useState({});
    const [previousWeekRead, setPreviousWeekRead] = useState({ scope: '', status: 'idle' });
    const [tooltipOpen, setTooltipOpen] = useState(null);
    const [tooltipPosition, setTooltipPosition] = useState({ top: 0, left: 0 });
    const [showTurnoModal, setShowTurnoModal] = useState(false);
    const [turnoPDF, setTurnoPDF] = useState('ambos');
    const [conflictAlerts, setConflictAlerts] = useState({});
    const [scheduleAttempt, setScheduleAttempt] = useState(0);
    const [saveStatus, setSaveStatus] = useState('idle'); // 'idle' | 'saving' | 'success' | 'error'
    const [saveErrorMessage, setSaveErrorMessage] = useState('');
    const [availabilityReload, setAvailabilityReload] = useState(0);
    const [availabilityLoadError, setAvailabilityLoadError] = useState('');
    const [storeId, setStoreId] = useState('');
    useEffect(()=>{setPreviewWeek(false);setInfoStaffId(null);},[storeId,weekStartDate]);
    useEffect(() => {
        setFocusSelectedId(null);
        setFocusSearch('');
        setFocusListFilter('all');
    }, [storeId]);
    const [approvedRequests, setApprovedRequests] = useState([]);
    const [approvedRequestsError, setApprovedRequestsError] = useState('');
    const [showApprovedRequestsModal, setShowApprovedRequestsModal] = useState(false);
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    const [scheduleReload, setScheduleReload] = useState(0);
    const [aptitudeFilter, setAptitudeFilter] = useState('Todos'); // 'Todos', 'Certificados', 'En Proceso', 'No Capacitados'
    const [showReplicateModal, setShowReplicateModal] = useState(false);
    const [replicateTargetStaff, setReplicateTargetStaff] = useState([]);
    const [replicateTargetDays, setReplicateTargetDays] = useState([]);
    const [showStudyConflictsModal, setShowStudyConflictsModal] = useState(false);
    const [weeklyStudyConflicts, setWeeklyStudyConflicts] = useState([]);
    const [highlightedStaffId, setHighlightedStaffId] = useState(null);

    const wk = getWeekKey(weekStartDate);
    const previousWeekScope = JSON.stringify([storeId, wk, staff.map(person => person.id).sort()]);
    const coverageScope = `${currentUser?.uid}|${userRole}|${storeId}|${wk}|${selectedDay}`;
    coverageSelectionRef.current=coverageSelection;
    coverageScopeRef.current = coverageScope;
    useEffect(() => {
        setCoverageSelection(null);
        coverageControls.current = null;
        setCoverageResetKey(value => value + 1);
    }, [coverageScope]);
    const draft = useScheduleDraft(currentUser?.uid || '', storeId, wk);
    const { schedules, dirtyStaff, controller: draftController } = draft;
    const hasUnsavedChanges = dirtyStaff.size > 0;

    const tooltipRef = useRef(null);
    const iconRefs = useRef({});
    const staffRowRefs = useRef({});
    const db = getFirestore();
    const navigate = useNavigate();
    const getSelectedDateStr = () => {
        if (!weekStartDate || !selectedDay) return null;
        const [y, m, d] = weekStartDate.split('-').map(Number);
        const dayIndex = weekdays.indexOf(selectedDay);
        const date = new Date(y, m - 1, d + dayIndex);
        return [
            date.getFullYear(),
            String(date.getMonth() + 1).padStart(2, '0'),
            String(date.getDate()).padStart(2, '0')
        ].join('-');
    };

    const [salesConfig, setSalesConfig] = useState({});

    // === CARGA DATOS DE VENTA DIARIA PARA VHL/THL ===
    useEffect(() => {
        if (!storeId || !weekStartDate || !selectedDay) return;
        const fetchSales = async () => {
            try {
                const dateStr = getSelectedDateStr();
                if (!dateStr) return;
                const [y, m, d] = dateStr.split('-');
                const monthStr = `${y}-${m}`;
                const docRef = doc(db, 'stores', storeId, 'sales_config', monthStr);
                const snap = await getDoc(docRef);
                if (snap.exists()) {
                    const data = snap.data().monthlyData || {};
                    setSalesConfig(data[Number(d)] || { vta: 0, txs: 0 });
                } else {
                    setSalesConfig({ vta: 0, txs: 0 });
                }
            } catch (e) {
                console.error("Error loading sales config:", e);
            }
        };
        fetchSales();
    }, [storeId, weekStartDate, selectedDay]);

    // === OBTENER storeId del usuario ===
    useEffect(() => {
        if (!currentUser) return;
        const fetchStore = async () => {
            const snap = await getDoc(doc(db, 'users', currentUser.uid));
            if (snap.exists()) {
                setStoreId(snap.data().storeId || '');
            }
        };
        fetchStore();
    }, [currentUser, db]);
    // === SETEAR SEMANA ACTUAL AUTOMÁTICAMENTE ===
    useEffect(() => {
        const today = new Date();
        const dayOfWeek = today.getDay(); // 0=Domingo, 1=Lunes
        const diff = (dayOfWeek === 0 ? -6 : 1 - dayOfWeek); // Calcula lunes
        const monday = new Date(today);
        monday.setDate(today.getDate() + diff);

        // CORRECCIÓN: Usar hora local, no UTC
        const y = monday.getFullYear();
        const m = String(monday.getMonth() + 1).padStart(2, '0');
        const d = String(monday.getDate()).padStart(2, '0');
        setWeekStartDate(`${y}-${m}-${d}`);
    }, []);

    // Volver a la semana en edición, no saltar a la actual tras actualizar.
    useEffect(() => {
        if (!currentUser?.uid || !storeId) return;
        try {
            const selectedWeek = localStorage.getItem(`schedule_editor_week:${currentUser.uid}:${storeId}`);
            if (/^\d{4}-\d{2}-\d{2}$/.test(selectedWeek || '') && new Date(`${selectedWeek}T12:00:00`).getDay() === 1) {
                setWeekStartDate(selectedWeek);
            }
        } catch { /* Draft persistence displays storage errors separately. */ }
    }, [currentUser?.uid, storeId]);

    // === VALIDACIÓN TEMPRANA ===
    const isUnauthenticated = !currentUser;
    // Posiciones del día seleccionado (para el selector y el filtro)
    const getProjectionRequirementsForDay = (day) => getProjectionForDay(requirements, projectionPositions, day);

    useEffect(() => {
        setPositions(getProjectionRequirementsForDay(selectedDay).positions);
    }, [requirements, selectedDay, projectionPositions]);

    useEffect(() => {
        if (!storeId) return;

        let active = true;
        setProjectionLoadState({ storeId, status: 'loading' });
        setProjectionPositions([]);
        setRequirements({});
        const ref = doc(db, 'stores', storeId, 'config', 'schedule_projection');
        const unsubscribe = onSnapshot(
            ref,
            (snapshot) => {
                if (!active) return;
                const data = snapshot.exists() ? snapshot.data() : {};
                setProjectionPositions(Array.isArray(data.positions) ? data.positions : []);
                setRequirements(data.requirements || {});
                setProjectionLoadState({ storeId, status: 'ready' });
            },
            (error) => {
                if (!active) return;
                console.error('Error loading projection positions:', error);
                setProjectionPositions([]);
                setRequirements({});
                setProjectionLoadState({ storeId, status: 'error' });
            }
        );

        return () => { active = false; unsubscribe(); };
    }, [storeId, db]);

    const projectionHours = useMemo(() => {
        const status = projectionLoadState.storeId === storeId ? projectionLoadState.status : 'loading';
        if (status !== 'ready') return { dayHours: null, weekHours: null, availableDays: 0, completeWeek: false, status };
        return { ...summarizeProjectionHours(requirements, projectionPositions, selectedDay), status };
    }, [requirements, projectionPositions, selectedDay, storeId, projectionLoadState]);

    // Los requerimientos del editor semanal salen solo de Proyeccion.

    // === CARGA SOLICITUDES APROBADAS ===
    useEffect(() => {
        if (!storeId || !wk) {
            setApprovedRequests([]);
            setApprovedRequestsError('');
            return;
        }

        const db = getFirestore();
        const startStr = wk.split('_to_')[0];
        const endStr = wk.split('_to_')[1];

        const q = query(
            collection(db, 'schedule_requests'),
            where('storeId', '==', storeId),
            where('status', '==', 'approved'),
            where('date', '>=', startStr),
            where('date', '<=', endStr)
        );

        setApprovedRequestsError('');
        const unsub = onSnapshot(q, (snap) => {
            const reqs = snap.docs
                .map(doc => ({ id: doc.id, ...doc.data() }))
                .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
            setApprovedRequests(reqs);
        }, (error) => {
            console.error('Error cargando solicitudes aprobadas:', error);
            setApprovedRequests([]);
            setApprovedRequestsError('No se pudieron cargar las solicitudes aprobadas de esta semana.');
        });

        return () => unsub();
    }, [storeId, wk]);

    const saveSchedules = async () => {
        if (saveStatus === 'saving' || !draft.ready) return;
        if (dirtyStaff.size === 0) {
            alert("No hay cambios pendientes para guardar.");
            return;
        }

        setSaveStatus('saving');
        setSaveErrorMessage('');
        const savedDraft = draftController.beginSave();
        try {
            const batch = writeBatch(db);
            const dirtyArray = Object.keys(savedDraft.schedules);

            // 1. Guardar SOLO Horarios modificados
            for (const staffId of dirtyArray) {
                const schedule = savedDraft.schedules[staffId];
                if (!schedule) continue;

                const ref = doc(db, 'schedules', `${staffId}_${wk}`);
                // Añadimos campos de indexación para búsqueda masiva eficiente (Cost-Reduction)
                batch.set(ref, {
                    ...schedule,
                    weekKey: wk,
                    storeId: storeId
                });
            }

            // Supabase sincroniza los feriados dentro de save_weekly_schedules,
            // en la misma transacción que reemplaza los turnos de cada semana.

            await batch.commit();

            // Leer lo publicado tal como lo devuelve el servidor, para que las
            // comprobaciones de Mover, colocar y breaks no lo vean como un cambio
            // externo y no haga falta recargar. Si la lectura falla, el guardado
            // ya está hecho y se usa la versión enviada.
            let published = null;
            try {
                const reads = await Promise.all(dirtyArray.map(async staffId => {
                    const snapshot = await getDoc(doc(db, 'schedules', `${staffId}_${wk}`));
                    return [staffId, snapshot.exists() ? snapshot.data() : null];
                }));
                published = Object.fromEntries(reads.filter(([, value]) => value));
            } catch (readError) {
                console.warn('[Horarios] No se pudo releer lo guardado:', readError);
            }

            // Confirmar solo la versión enviada; conservar ediciones posteriores.
            draftController.acknowledgeSave(savedDraft, published);

            setSaveStatus('success');
        } catch (err) {
            console.error("Error al guardar:", err);
            setSaveErrorMessage(err?.message || 'No se pudo completar el guardado.');
            setSaveStatus('error');
        }
    };

    const detectScheduleConflict = (person, day, shift) => {
        if (!shift || shift.off || shift.feriado || shift.holiday || !shift.start || !shift.end) return null;
        const conflicts = [];
        if (person.studyAvailabilityStatus !== 'ready') {
            conflicts.push('disponibilidad');
        } else {
            const availability = getShiftAvailability({ date: getDateStrForDay(day), shift, studySchedule: person.study_schedule });
            if (!availability.available) conflicts.push(availability.reasons.some(reason => reason.code === 'requested_day_off') ? 'estudia' : 'conflicto');
        }
        if (shift.position && !person.skills?.includes(shift.position)) conflicts.push('incompatible');
        return conflicts.length ? conflicts : null;
    };

    const getCompatibleBukOptions = (person, date, personSchedule, day, currentShift) => {
        if (person?.studyAvailabilityStatus !== 'ready') return [];
        const modality = getEffectiveModality(person, date);
        const rests = getBukRestDays(modality, personSchedule);
        const candidates = getAvailableApprovedBukOptions(modality, rests, personSchedule, day);
        return filterShiftsByAvailability(candidates, { date, studySchedule: person.study_schedule, shiftPatch: currentShift });
    };

    const applyApprovedShift = (person, patch) => {
        const current = schedules[person.id]?.[selectedDay] || {};
        if (patch.start && patch.end) {
            if (person.studyAvailabilityStatus !== 'ready') return alert('Espera a que se pueda consultar la disponibilidad del colaborador.');
            const availability = getShiftAvailability({ date: getSelectedDateStr(), shift: { ...current, ...patch }, studySchedule: person.study_schedule });
            if (!availability.available) return alert(availability.reasons[0]?.message || 'El turno ya no es compatible con su disponibilidad.');
        }
        draftController.edit(previous => ({ ...previous, [person.id]: applyBukSchedulePatch(previous[person.id], selectedDay, patch) }));
    };


    // Función para manejar cambios en los inputs
    const handleChange = (staffId, field, value) => {
        if (!wk) return;

        const current = schedules[staffId]?.[selectedDay] || {};
        const person = staff.find(p => p.id === staffId);
        const dateStr = getSelectedDateStr();
        if (['start', 'end', 'start2', 'end2', 'extraHours', 'extraHoursPre', 'extraHoursPost'].includes(field)
            && person?.studyAvailabilityStatus !== 'ready') return;

        // Convertir a número si es horas extras
        let finalValue = value;
        if (field === 'extraHours' || field === 'extraHoursPre' || field === 'extraHoursPost') {
            finalValue = value === '' ? '' : parseFloat(String(value).replace(',', '.'));
        }

        let updates = { [field]: finalValue };
        if (isBukScheduleExempt(person) && ['start', 'end'].includes(field)) {
            updates = { ...updates, bukApprovedShiftId: '', bukBreakMinutes: 0 };
        }
        if (!isBukScheduleExempt(person) && field === 'start') {
            // Historical split shifts remain intact until an approved BUK shift is chosen.
            const matching = !current.splitShift ? getCompatibleBukOptions(person, dateStr, schedules[staffId], selectedDay, current).filter(option => option.start === value) : [];
            const approved = matching.length && new Set(matching.map(option => option.end)).size === 1 ? matching[0] : null;
            updates = approved
                ? makeApprovedBukPatch(approved.id, current, selectedDay)
                : { start: finalValue, bukApprovedShiftId: '', bukBreakMinutes: 0 };
        }


        // 🔒 Si se marca "off", borrar datos relacionados
        if (field === 'off' && value === true) {
            updates = { off: true, start: '', end: '', position: '', feriado: false, extraHours: '', extraHoursPre: '', extraHoursPost: '', splitShift: false, start2: '', end2: '', bukApprovedShiftId:'',bukBreakMinutes:0,breakStart:'',positionAssignments:[],positionRangesOnly:false };
        }

        if (isBukScheduleExempt(person) && field === 'feriado' && value === true) {
            updates = { feriado: true, off: false };
        }
        if (!isBukScheduleExempt(person) && field === 'feriado' && value === true) {
            const modality = getEffectiveModality(person, dateStr);
            const restDays = getBukRestDays(modality, schedules[staffId]);
            const first = getAvailableApprovedBukOptions(modality, restDays, schedules[staffId], selectedDay)[0];
            if (!first) return;
            updates = { ...makeApprovedBukPatch(first.id, current, selectedDay), feriado: true, off: false };
        }

        // Si se desmarca feriado → limpiar solo feriado
        if (field === 'feriado' && value === false) {
            updates = { feriado: false };
        }

        // Si se desmarca off → limpiar solo off
        if (field === 'off' && value === false) {
            updates = { off: false };
        }

        // Keep the legacy alias synchronized with the checkbox's canonical state.
        if (Object.prototype.hasOwnProperty.call(updates, 'feriado')) updates.holiday = Boolean(updates.feriado);

        const nextShift = { ...current, ...updates };
        if (!getScheduleBreak(nextShift, getEffectiveModality(person, dateStr))) updates.breakStart = '';
        if (Array.isArray(nextShift.positionAssignments)) {
            const segments = getExportShiftSegments(nextShift);
            updates.positionAssignments = nextShift.positionAssignments.filter(item =>
                segments.some(segment => item.start >= segment.start && item.end <= segment.end));
        }

        draftController.edit(prev => ({
            ...prev,
            [staffId]: applyBukSchedulePatch(prev[staffId], selectedDay, updates)
        }));
    };


    // Función para calcular horas diarias (turno + horas extras)
    const calculateDailyHours = (shiftOrStart, end, extraHoursPre = 0, extraHoursPost = 0) => {
        const shift = typeof shiftOrStart === 'object'
            ? shiftOrStart
            : { start: shiftOrStart, end, extraHoursPre, extraHoursPost };

        if (!shift?.start || !shift?.end) return '--';

        let diff = getShiftBaseMinutes(shift);

        // Sumar horas extras al total diario
        const pre = parseFloat(String(shift.extraHoursPre || 0).replace(',', '.')) || 0;
        if (pre > 0) diff += pre * 60;

        const post = parseFloat(String((shift.extraHoursPost ?? shift.extraHours) || 0).replace(',', '.')) || 0;
        if (post > 0) diff += post * 60;

        return formatMinutesToHours(diff);
    };



    // Función para convertir tiempo a minutos
    const timeToMinutes = (time) => {
        if (!time) return 0;
        const [hours, minutes] = time.split(':').map(Number);
        return hours * 60 + minutes;
    };

    // Función para formatear minutos a horas
    const formatMinutesToHours = (minutes) => {
        const hours = Math.floor(minutes / 60);
        const mins = minutes % 60;
        return `${hours}:${mins.toString().padStart(2, '0')}`;
    };

    const getShiftSegments = (shift) => {
        if (!shift?.start || !shift?.end) return [];

        const segments = [{ start: shift.start, end: shift.end }];
        if (shift.splitShift && shift.start2 && shift.end2) {
            segments.push({ start: shift.start2, end: shift.end2 });
        }

        return segments;
    };

    const getShiftBaseMinutes = (shift) => {
        if (shift?.bukApprovedShiftId) return calculateScheduleDay(shift, '').baseMinutes;
        return getShiftSegments(shift).reduce((total, segment) => {
            const startMinutes = timeToMinutes(segment.start);
            let endMinutes = timeToMinutes(segment.end);

            if (endMinutes <= startMinutes) {
                endMinutes += 24 * 60;
            }

            return total + (endMinutes - startMinutes);
        }, 0);
    };

    const parseExtraHours = (value) => {
        const parsed = parseFloat(String(value || 0).replace(',', '.'));
        return Number.isFinite(parsed) ? parsed : 0;
    };

    const formatClockMinutes = (minutes) => {
        const normalized = ((Math.round(minutes) % (24 * 60)) + (24 * 60)) % (24 * 60);
        const hours = Math.floor(normalized / 60);
        const mins = normalized % 60;
        return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
    };

    const getShiftWithExtras = (shift) => {
        if (!shift?.start || !shift?.end) return null;

        const pre = parseExtraHours(shift.extraHoursPre);
        const post = parseExtraHours(shift.extraHoursPost ?? shift.extraHours);
        const startMinutes = Math.max(0, timeToMinutes(shift.start) - pre * 60);
        const endMinutes = timeToMinutes(shift.end) + post * 60;

        return {
            start: formatClockMinutes(startMinutes),
            end: formatClockMinutes(endMinutes),
        };
    };

    const getDateStrForDay = (day) => {
        if (!weekStartDate || !day) return null;
        const [y, m, d] = weekStartDate.split('-').map(Number);
        const dayIndex = weekdays.indexOf(day);
        const date = new Date(y, m - 1, d + dayIndex);
        return [
            date.getFullYear(),
            String(date.getMonth() + 1).padStart(2, '0'),
            String(date.getDate()).padStart(2, '0')
        ].join('-');
    };

    const getApprovedRequestsForStaffDay = (staffId, day) => {
        const date = getDateStrForDay(day);
        if (!staffId || !date) return [];
        return approvedRequests.filter(request => request.staffId === staffId && request.date === date);
    };

    const formatApprovedRequestShift = (request) => {
        const labels = {
            apertura: 'Apertura',
            medio: 'Medio',
            cierre: 'Cierre',
            rango: 'Rango'
        };
        const label = labels[request?.shiftType] || request?.shiftType || 'Horario';
        if (request?.shiftType !== 'rango') return label;
        return `${label} ${String(request.startTime || '').slice(0, 5)}–${String(request.endTime || '').slice(0, 5)}`;
    };

    const rangeRequestConflictsWithShift = (request, shift) => {
        if (request?.shiftType !== 'rango' || !shift?.start || !shift?.end || shift.off || shift.feriado) {
            return false;
        }
        return String(request.startTime || '').slice(0, 5) !== String(shift.start).slice(0, 5)
            || String(request.endTime || '').slice(0, 5) !== String(shift.end).slice(0, 5);
    };

    // Función para calcular horas semanales
    const calculateWeeklyHours = (staffId) => {
        // Asegurarnos de tener los datos necesarios
        if (!wk || !schedules || !schedules[staffId]) {
            return { total: 0, formatted: '0:00' };
        }

        const person = staff.find(p => p.id === staffId);
        if (!person) return { total: 0, formatted: '0:00' };

        const totals = calculateScheduleTotals(schedules[staffId], person, wk);
        // El editor muestra la base sin extras; los feriados acreditados se conservan.
        const totalMinutes = totals.baseMinutes + totals.holidayMinutes;

        return {
            total: totalMinutes,
            formatted: formatScheduleMinutes(totalMinutes)
        };
    };


    // Función para verificar si tiene día libre
    const hasFreeDay = (staffId) => {
        if (!wk || !schedules[staffId]) return false;

        return weekdays.some(day => {
            const daySchedule = schedules[staffId][day];
            return daySchedule && daySchedule.off;
        });
    };

    // Función para formatear mensaje de conflicto
    const formatConflictMessage = (conflicts) => {
        if (conflicts === 'estudia') return 'Solicito el dia Libre';
        if (conflicts === 'incompatible') return 'No tiene las habilidades requeridas';
        if (conflicts === 'conflicto') return 'Conflicto con horario de estudio';
        if (conflicts === 'disponibilidad') return 'Disponibilidad pendiente de consultar';
        return 'Conflicto detectado';
    };

    // Función para generar horario ideal (placeholder)
    // Versión corregida de generateIdealSchedule que:
    // - Asigna solo si no tiene turno previo ese día
    // - Full-Time únicamente turnos de 8h45min (35 bloques)
    // - Part-Time con validación de 4h o 6h si tiene más de 1 día libre

    function generateIdealSchedule() {
        if (!wk || !requirements[selectedDay]) {
            return;
        }

        const newSchedules = { ...schedules };
        const dayReqs = getProjectionRequirementsForDay(selectedDay);
        const positions = Array.isArray(dayReqs.positions) ? dayReqs.positions : [];
        const matrix = dayReqs.matrix;
        // Convertir matrix de objeto a array si es necesario
        const isMatrixObject = !Array.isArray(matrix) && typeof matrix === 'object';
        const normalizedMatrix = isMatrixObject
            ? Object.keys(matrix)
                .sort((a, b) => Number(a) - Number(b))
                .map(k => matrix[k])
            : matrix;
        // Validación de estructura de requerimientos
        if (!Array.isArray(positions) || !Array.isArray(normalizedMatrix) || normalizedMatrix.length !== positions.length) {
            return;
        }

        const availableBlocks = HOURS.map((hour, i) => ({
            hour,
            slots: positions.map((pos, pi) => ({
                position: pos,
                required: operationalStaffCount(matrix[pi]?.[i]),
                assigned: 0,
            })),
        }));

        const timeToMinutes = (time) => {
            if (typeof time !== 'string' || !time.includes(':')) {
                return 0;
            }
            const [h, m] = time.split(':').map(Number);
            return h * 60 + m;
        };

        const getWeeklyMinutes = (personId) => {
            let total = 0;
            const days = schedules[personId] || {};
            for (const d of Object.values(days)) {
                if (!d || !d.start || !d.end || d.off || d.feriado) continue;
                total += timeToMinutes(d.end) - timeToMinutes(d.start);
            }
            return total;
        };

        const shuffledStaff = [...activeStaff]
            .filter(p => p?.id && p?.name)
            .sort(() => Math.random() - 0.5);

        for (const person of shuffledStaff) {
            const day = selectedDay;
            const existing = schedules[person.id]?.[day];
            if (person.studyAvailabilityStatus !== 'ready'
                || existing?.start || existing?.end || existing?.off || existing?.feriado || existing?.holiday) continue;
            const study = person.study_schedule?.[day] || {};

            if (study?.free) {
                newSchedules[person.id] = {
                    ...newSchedules[person.id],
                    [day]: { start: '', end: '', off: true, feriado: false, position: '' }
                };
                continue;
            }

            const currentDayDateStr = getDateStrForDay(day);
            const effModality = getEffectiveModality(person, currentDayDateStr);
            const isFullTime = (effModality || '').toLowerCase() === 'full-time';

            const weeklyLimit = isFullTime ? 2880 : 1440;
            const currentWeekMin = getWeeklyMinutes(person.id);
            const freeDays = Object.values(person.study_schedule || {}).filter(d => d?.free).length;
            const shiftOptions = isFullTime
                ? [35] // 🔐 Solo 8h45 para full-time
                : freeDays > 1 ? [24, 16] : [16];

            let assigned = false;

            for (const blocks of shiftOptions) {
                for (let i = 0; i < HOURS.length - blocks; i++) {
                    const start = i;
                    const end = i + blocks;
                    const shiftMin = (end - start) * 15;
                    if (currentWeekMin + shiftMin > weeklyLimit) continue;
                    if (!getShiftAvailability({ date: currentDayDateStr,
                        shift: { start: HOURS[start], end: HOURS[end] },
                        studySchedule: person.study_schedule }).available) continue;

                    for (let posIndex = 0; posIndex < positions.length; posIndex++) {
                        const pos = positions[posIndex];
                        if (!person.skills?.includes(pos)) continue;

                        const hasSpace = availableBlocks.slice(start, end).every(
                            b => b.slots[posIndex].assigned < b.slots[posIndex].required
                        );
                        if (!hasSpace) continue;

                        // ✅ Asignar turno
                        newSchedules[person.id] = {
                            ...newSchedules[person.id],
                            [day]: {
                                start: HOURS[start],
                                end: HOURS[end],
                                position: pos,
                                off: false,
                                feriado: false
                            }
                        };

                        for (let k = start; k < end; k++) {
                            availableBlocks[k].slots[posIndex].assigned++;
                        }
                        assigned = true;
                        break;
                    }

                    if (assigned) break;
                }

                if (assigned) break;
            }

            if (!assigned) {
                // 🟥 Escape temprano: si no logró su bloque exacto, se le asigna libre
                newSchedules[person.id] = {
                    ...newSchedules[person.id],
                    [day]: { start: '', end: '', off: true, feriado: false, position: '' }
                };
            }
        }

        draftController.edit(() => newSchedules);
    }

    const handleReplicate = () => {
        if (replicateTargetStaff.length === 0) {
            alert("Selecciona al menos un colaborador.");
            return;
        }
        if (replicateTargetDays.length === 0) {
            alert("Selecciona al menos un día de destino.");
            return;
        }

        if (Object.keys(prevWeekSchedules).length === 0) {
            const confirmEmpty = window.confirm("No se encontraron horarios de la semana pasada. ¿Deseas continuar? (Se podrían borrar horarios actuales si no hay respaldo)");
            if (!confirmEmpty) return;
        }

        const hasScheduleContent = (schedule) => Boolean(
            schedule && (
                schedule.start ||
                schedule.end ||
                schedule.position ||
                schedule.off ||
                schedule.feriado
            )
        );

        const sanitizeReplicatedSchedule = (schedule, day) => {
            const validPositions = new Set(
                getProjectionRequirementsForDay(day).positions.map(position => normalizePosition(position))
            );
            const nextSchedule = { ...schedule };

            if (nextSchedule.position && !validPositions.has(normalizePosition(nextSchedule.position))) {
                nextSchedule.position = '';
            }

            return nextSchedule;
        };

        const eligibleCopies = new Map();
        let skipped = 0;
        for (const staffId of replicateTargetStaff) {
            const person = staff.find(item => item.id === staffId);
            for (const day of replicateTargetDays) {
                const source = prevWeekSchedules[staffId]?.[day];
                if (!source || hasScheduleContent(schedules[staffId]?.[day])) continue;
                const noWork = source.off || source.feriado || source.holiday || (!source.start && !source.end);
                if (!person || (!noWork && (person.studyAvailabilityStatus !== 'ready'
                    || !getShiftAvailability({ date: getDateStrForDay(day), shift: source,
                        studySchedule: person.study_schedule }).available))) {
                    skipped += 1;
                    continue;
                }
                eligibleCopies.set(`${staffId}:${day}`, sanitizeReplicatedSchedule(source, day));
            }
        }
        draftController.edit(prev => {
            const currentWeekSchedules = { ...prev };

            replicateTargetStaff.forEach(staffId => {
                currentWeekSchedules[staffId] = { ...currentWeekSchedules[staffId] };

                replicateTargetDays.forEach(day => {
                    const sourceDaySchedule = eligibleCopies.get(`${staffId}:${day}`);
                    const currentDaySchedule = currentWeekSchedules[staffId][day];
                    if (sourceDaySchedule && !hasScheduleContent(currentDaySchedule)) {
                        currentWeekSchedules[staffId][day] = sourceDaySchedule;
                    } else {
                        // Si no hay horario la semana pasada para ese día, podemos optar por no hacer nada o limpiar
                        // Según la petición, "replica el mismo horario", si no hay, no se replica.
                    }
                });
            });
            return currentWeekSchedules;
        });
        setShowReplicateModal(false);
        setReplicateTargetStaff([]);
        setReplicateTargetDays([]);
        alert(`Horarios compatibles de la semana pasada replicados. ${skipped ? `Se omitieron ${skipped} turnos por disponibilidad no verificada o conflicto de estudios. ` : ''}No olvides guardar los cambios.`);
    };
    // Keep availability live and separate a failed read from an empty schedule.
    useEffect(() => {
        if (!storeId) return;
        let cancelled = false;
        let loadedStaff = [];
        let studies = new Map();
        let studyStatus = 'loading';
        let staffError = '';
        const normalizeStudy = raw => Object.fromEntries(weekdays.map(day => {
            const value = raw?.[day] ?? raw?.[day[0].toUpperCase() + day.slice(1)];
            return [day, { free: value?.free === true || value?.free === 1 || value?.free === 'true',
                blocks: Array.isArray(value) ? value : Array.isArray(value?.blocks) ? value.blocks : [] }];
        }));
        const publish = () => {
            if (cancelled) return;
            const todayMidnight = new Date();
            todayMidnight.setHours(0, 0, 0, 0);
            setStaff(loadedStaff.filter(person => {
                if (!isOperationallyActiveStaff(person)) return false;
                return !person.cessationDate || new Date(person.cessationDate + 'T00:00:00') >= todayMidnight;
            }).map(person => ({ ...person,
                study_schedule: studies.get(person.id) || studies.get(person.uid) || normalizeStudy({}),
                studyAvailabilityStatus: studyStatus,
            })));
            setAvailabilityLoadError(staffError || (studyStatus === 'error'
                ? 'No se pudo consultar la disponibilidad de estudios. Reintenta antes de asignar turnos.' : ''));
        };
        const loadStaff = async () => {
            setLoading(true);
            setAvailabilityLoadError('');
            try {
                const snapshot = await getDocs(query(collection(db, 'staff_profiles'), where('storeId', '==', storeId)));
                if (cancelled) return;
                loadedStaff = snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
            } catch (error) {
                if (cancelled) return;
                staffError = 'No se pudo cargar el personal de esta tienda.';
            } finally {
                if (!cancelled) { publish(); setLoading(false); }
            }
        };
        const unsubscribe = onSnapshot(collection(db, 'study_schedules'), snapshot => {
            if (cancelled) return;
            const next = new Map();
            snapshot.docs.forEach(item => {
                const data = item.data();
                next.set(data.staffId || item.id, normalizeStudy(data));
                if (data.uid) next.set(data.uid, normalizeStudy(data));
            });
            studies = next;
            studyStatus = 'ready';
            publish();
        }, error => {
            if (cancelled) return;
            studyStatus = 'error';
            publish();
        });
        loadStaff();
        return () => { cancelled = true; unsubscribe(); };
    }, [storeId, db, availabilityReload]);


    // Cargar horarios por ID de documento directo (100% confiable, sin índice).
    // La consulta optimizada se usa solo para complementar los resultados.
    useEffect(() => {
        if (!wk || !storeId || staff.length === 0) return;
        let cancelled = false;
        setPrevWeekSchedules({});
        setPreviousWeekRead({ scope: previousWeekScope, status: 'loading' });

        const loadAllSchedules = async () => {
            console.log('[Horarios] Iniciando carga → wk:', wk, '| storeId:', storeId, '| staff:', staff.length);

            const merged = {};

            const allStaffIds = staff.map(person => person.id);
            const activeStaffIds = new Set(allStaffIds);
            let completeLoad = false;

            // --- Paso 1: Fetch por ID directo (funciona siempre, sin índice) ---
            try {
                console.log('[Horarios] Staff IDs en tienda:', allStaffIds.length);
                const results = await Promise.allSettled(allStaffIds.map(async (sId) => {
                    const dSnap = await getDoc(doc(db, 'schedules', `${sId}_${wk}`));
                    if (dSnap.exists()) merged[sId] = dSnap.data();
                }));
                completeLoad = results.every(result => result.status === 'fulfilled');
                console.log('[Horarios] Por ID directo:', Object.keys(merged).length, 'horarios cargados');
            } catch (err) {
                console.error('[Horarios] Error en carga por ID:', err);
            }

            // --- Paso 2: Complementar con consulta optimizada (si tiene índice) ---
            try {
                const q = query(
                    collection(db, 'schedules'),
                    where('weekKey', '==', wk),
                    where('storeId', '==', storeId)
                );
                const snap = await getDocs(q);
                console.log('[Horarios] Consulta optimizada:', snap.size, 'docs adicionales');
                snap.docs.forEach(docSnap => {
                    const sId = docSnap.id.split('_')[0];
                    if (activeStaffIds.has(sId) && !merged[sId]) merged[sId] = docSnap.data();
                });
                completeLoad = true;
            } catch (err) {
                console.warn('[Horarios] Consulta optimizada omitida (sin índice):', err.message);
            }

            console.log('[Horarios] Total final:', Object.keys(merged).length, 'horarios');
            if (cancelled) return;
            if (!completeLoad) {
                draftController.failLoad();
                return;
            }
            draftController.hydrate(merged, allStaffIds);

            // --- Paso 3: Cargar semana anterior si es necesario ---
            const [y, m, d] = weekStartDate.split('-').map(Number);
            const monday = new Date(y, m - 1, d);
            const prevMonday = new Date(monday);
            prevMonday.setDate(monday.getDate() - 7);
            const prevWk = getWeekKey(`${prevMonday.getFullYear()}-${String(prevMonday.getMonth() + 1).padStart(2, '0')}-${String(prevMonday.getDate()).padStart(2, '0')}`);

            if (prevWk) {
                const prevMerged = {};
                try {
                    await Promise.all(allStaffIds.map(async (sId) => {
                        const dSnap = await getDoc(doc(db, 'schedules', `${sId}_${prevWk}`));
                        if (dSnap.exists()) prevMerged[sId] = dSnap.data();
                    }));
                    if (!cancelled) {
                        setPrevWeekSchedules(prevMerged);
                        setPreviousWeekRead({ scope: previousWeekScope, status: 'ready' });
                    }
                } catch (err) {
                    console.error('[Horarios] Error cargando semana anterior:', err);
                    if (!cancelled) setPreviousWeekRead({ scope: previousWeekScope, status: 'error' });
                }
            }
        };

        loadAllSchedules();
        return () => { cancelled = true; };
    }, [wk, staff, storeId, db, weekStartDate, draftController, scheduleReload, previousWeekScope]);



    // Filtrar staff según filtros activos
    // Filtrar staff según filtros activos
    // 1. Filtrar primero por Cese (Active Staff)
    // Esto asegura que activeStaff solo contenga empleados activos para esta semana
    const activeStaff = staff.filter(person => {
        // Logic de Ceses y Entrenamiento: Si la fecha ha pasado antes del inicio de la semana, ocultar.
        if (weekStartDate) {
            try {
                const [y, m, d] = weekStartDate.split('-').map(Number);
                const weekStart = new Date(y, m - 1, d);

                const endDateStr = person.isTrainee ? person.trainingEndDate : (person.cessationDate || person.terminationDate);

                if (endDateStr) {
                    const [tY, tM, tD] = endDateStr.split('-').map(Number);
                    const endDate = new Date(tY, tM - 1, tD);
                    if (!isNaN(endDate.getTime()) && endDate < weekStart) return false;
                }
            } catch (e) {
                return true;
            }
        }
        return true;
    });

    // Orden de modalidad para la tabla: Full Time primero, Part Time abajo (igual que PDF)
    const modalityOrder = (person) => {
        const dateStr = getSelectedDateStr();
        const effModality = getEffectiveModality(person, dateStr);
        return (effModality || '').toLowerCase() === 'full-time' ? 0 : 1;
    };

    // Equipo gerencial arriba (igual que el PDF). Los entrenadores van con el personal.
    const MANAGERIAL_POSITIONS = ['GERENTE', 'ASISTENTE', 'LIDER'];
    const isManagerial = (person) => {
        const pos = String(person?.position || '')
            .normalize('NFD')
            .replace(/[̀-ͯ]/g, '')
            .trim()
            .toUpperCase();
        return MANAGERIAL_POSITIONS.includes(pos);
    };
    const managerialOrder = (person) => (isManagerial(person) ? 0 : 1);

    // 2. Filtrar activeStaff según inputs de la UI (Modalidad, Posición)
    // Usamos activeStaff como base para que los cesados no aparezcan en la tabla ni en los filtros
    const filteredStaff = activeStaff.filter(person => {
        const dateStr = getSelectedDateStr();
        const effModality = getEffectiveModality(person, dateStr);

        if (modalityFilter !== 'Todos' && effModality !== modalityFilter) return false;

        if (positionFilter !== 'Todas') {
            const posKey = positionFilter.toUpperCase();
            const assignedPositions = getPositionSegments(schedules[person.id]?.[selectedDay]).map(segment => (segment.position || '').toUpperCase());

            // Si el filtro de aptitud es 'Todos', mantenemos el comportamiento original: filtrar por ASIGNACIÓN
            // PERO si el filtro de aptitud está activo, queremos ver quién TIENE la habilidad para esa posición
            if (aptitudeFilter === 'Todos') {
                if (!assignedPositions.includes(posKey)) return false;
            } else {
                const isCertified = person.skills?.some(s => s.toUpperCase() === posKey);
                const score = person.trainingScores?.[posKey] || 0;
                const inTraining = score > 0 && score < 90;

                if (aptitudeFilter === 'Certificados' && !isCertified) return false;
                if (aptitudeFilter === 'En Proceso' && !inTraining) return false;
                if (aptitudeFilter === 'No Capacitados' && (isCertified || inTraining)) return false;

                // Si llegamos aquí, la persona cumple con el nivel de aptitud requerido para la posición seleccionada
            }
        }

        if (searchTerm) {
            const fullName = `${person.name} ${person.lastName}`.toLowerCase();
            if (!fullName.includes(searchTerm.toLowerCase())) return false;
        }

        if (excludeTraineesFilter && person.isTrainee) return false;

        return true;
    }).sort((a, b) => {
        // Equipo gerencial (Gerente/Asistente/Líder) primero para diferenciarlo
        const managerialDiff = managerialOrder(a) - managerialOrder(b);
        if (managerialDiff !== 0) return managerialDiff;
        // Luego Full Time primero, Part Time abajo (igual que el PDF de horario)
        const orderDiff = modalityOrder(a) - modalityOrder(b);
        if (orderDiff !== 0) return orderDiff;
        // Dentro del mismo grupo: orden alfabético por nombre
        const nameA = `${a.name} ${a.lastName || ''}`.toLowerCase();
        const nameB = `${b.name} ${b.lastName || ''}`.toLowerCase();
        return nameA.localeCompare(nameB);
    });


    // Obtener asignados por posición para heatmap
    const getAssignedByPosition = () => {
        const assigned = {};
        filteredStaff.forEach(p => {
            const d = schedules[p.id]?.[selectedDay];
            if (d && d.position && d.start && d.end) {
                if (!assigned[d.position]) assigned[d.position] = [];
                assigned[d.position].push({ start: d.start, end: d.end });
            }
        });
        return assigned;
    };
    const calcularCierres = (personSchedule) => {
        let preCierres = 0;
        let cierres = 0;

        Object.values(personSchedule).forEach(dayData => {
            if (dayData?.off || dayData?.feriado || !dayData?.end) return;

            const end = dayData.end.trim();
            const [hour] = end.split(':').map(Number);

            // Si termina 00:00 o más tarde → cierre completo
            if (hour >= 0 && hour <= 5) {
                cierres++;
            }
            // Si termina entre 22:00 y 23:59 → pre-cierre
            else if (hour >= 22 && hour <= 23) {
                preCierres++;
            }
        });

        return { preCierres, cierres };
    };

    const safeRequirements = getProjectionRequirementsForDay(selectedDay);
    const selectablePositionsByNorm = new Map(
        positions.map(position => [normalizePosition(position), position])
    );
    const getSelectablePosition = (position) =>
        selectablePositionsByNorm.get(normalizePosition(position)) || '';

    const assignedArray = getHeatmapAssignments(filteredStaff, schedules, selectedDay, safeRequirements.positions, getSelectedDateStr());
    coverageActionContext.current=()=>({staff:activeStaff,displayStaff:filteredStaff,schedules:draftController.getSnapshot().schedules,
        ready:draft.ready && projectionLoadState.storeId===storeId && projectionLoadState.status==='ready',saving:saveStatus==='saving',role:userRole,
        controller:draftController,day:selectedDay,date:getSelectedDateStr(),weekStart:weekStartDate,requirements:safeRequirements,positionDefinitions:projectionPositions});
    const getPlacementContext=()=>coverageActionContext.current();
    const refreshPlacementContext=async staffId=>{
        const adjacent=offset=>{const value=new Date(`${weekStartDate}T12:00:00`);value.setDate(value.getDate()+offset);return getWeekKey(`${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`);};
        const [profile,studies,previous,next,current]=await Promise.all([
            getDoc(doc(db,'staff_profiles',staffId)),getDoc(doc(db,'study_schedules',staffId)),
            getDoc(doc(db,'schedules',`${staffId}_${adjacent(-7)}`)),getDoc(doc(db,'schedules',`${staffId}_${adjacent(7)}`)),
            getDoc(doc(db,'schedules',`${staffId}_${wk}`)),
        ]);
        if(!profile.exists() || profile.data().storeId!==storeId)throw Error('El colaborador ya no pertenece a esta tienda.');
        const person={...profile.data(),id:staffId,study_schedule:studies.exists()?studies.data():{},studyAvailabilityStatus:'ready'};
        const dirtyDays=draftController.beginSave()?.changes[staffId]||{};
        return {staff:activeStaff.map(item=>item.id===staffId?person:item),verifiedSchedule:{...(current.exists()?current.data():{}),...dirtyDays},previousWeekSchedules:{[staffId]:previous.exists()?previous.data():{}},nextWeekSchedules:{[staffId]:next.exists()?next.data():{}}};
    };
    const placement=useCoveragePlacement({scope:`${currentUser?.uid}|${userRole}|${storeId}|${wk}|${selectedDay}`,
        getContext:getPlacementContext,refreshContext:refreshPlacementContext,
        onChanged:()=>{setSaveStatus('idle');setSaveErrorMessage('');}});
    const movement=useHeatmapMove({scope:`${currentUser?.uid}|${userRole}|${storeId}|${wk}|${selectedDay}`,
        getContext:getPlacementContext,refreshContext:refreshPlacementContext,
        onChanged:()=>{setSaveStatus('idle');setSaveErrorMessage('');}});
    const historyAction=action=>{if(saveStatus==='saving')return;if(draftController[action]()){setSaveStatus('idle');setSaveErrorMessage('');}};
    const quickDayChange=(id,field,value)=>{
        if(!draft.ready || saveStatus==='saving' || !['admin','superadmin'].includes(userRole))return;
        const current=schedules[id]?.[selectedDay]||{};
        if(value && (current.start||current.positionAssignments?.length) && !window.confirm('Esta acción reemplazará el turno, sus posiciones y break de este día. Podrás deshacer antes de guardar. ¿Continuar?'))return;
        handleChange(id,field,value);setSaveStatus('idle');setSaveErrorMessage('');
    };
    const handleHeatmapTransfer = transfer => {
        if (!draft.ready || saveStatus==='saving' || !['admin','superadmin'].includes(userRole)) throw new Error('Espera a que termine de cargar el horario.');
        draftController.edit(previous => {
            // Validate against the whole store even when the editor has filters.
            const currentAssignments = getHeatmapAssignments(activeStaff, previous, selectedDay, safeRequirements.positions, getSelectedDateStr());
            const plan = planHeatmapTransfer(currentAssignments, safeRequirements, transfer);
            if (!plan.length) throw new Error('No quedan subtramos compatibles. Revisa la cobertura.');
            const shift = previous[transfer.staffId]?.[selectedDay];
            const updated=plan.reduce((value,range)=>({...value,positionAssignments:replacePositionInterval(value,range)}),shift);
            return { ...previous, [transfer.staffId]: { ...previous[transfer.staffId],
                [selectedDay]: updated,
            } };
        });
        setSaveStatus('idle');
    };
    const breakFromMap=(id,minute)=>{
        if(!draft.ready || saveStatus==='saving' || !['admin','superadmin'].includes(userRole))throw Error('La edición no está disponible.');
        const person=activeStaff.find(item=>item.id===id),shift=schedules[id]?.[selectedDay]||{};
        const value=`${String(Math.floor(minute/60)%24).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;
        if(!getScheduleBreakOptions(shift,getEffectiveModality(person,getSelectedDateStr())).includes(value))throw Error('El break de 45 minutos debe quedar dentro de un turno que requiera refrigerio.');
        handleChange(id,'breakStart',value);setSaveStatus('idle');
    };

    if (isUnauthenticated) return <p className="text-center py-8">Inicia sesión</p>;
    const getWeeklyStudyConflicts = () => {
        const conflicts = [];

        activeStaff.forEach(person => {
            weekdays.forEach(day => {
                const shift = schedules[person.id]?.[day];
                if (!shift || shift.off || shift.feriado || !shift.start || !shift.end) return;

                const detected = detectScheduleConflict(person, day, shift);
                const conflictTypes = Array.isArray(detected) ? detected : (detected ? [detected] : []);
                const studyConflictTypes = conflictTypes.filter(type => type === 'estudia' || type === 'conflicto' || type === 'disponibilidad');
                if (studyConflictTypes.length === 0) return;

                conflicts.push({
                    id: `${person.id}_${day}`,
                    staffId: person.id,
                    name: `${person.name || ''} ${person.lastName || ''}`.trim() || 'Sin nombre',
                    day,
                    dayLabel: weekdayLabels[day],
                    position: shift.position,
                    shiftText: shift.splitShift && shift.start2 && shift.end2
                        ? `${shift.start}-${shift.end} / ${shift.start2}-${shift.end2}`
                        : `${shift.start}-${shift.end}`,
                    reasons: studyConflictTypes,
                });
            });
        });

        return conflicts;
    };

    // El turno fuera del plan BUK (no coincide con los horarios aprobados ni la
    // cuota del plan) por día se convierte en un conflicto navegable para
    // corregirlo desde el mismo colaborador y día, igual que los de estudio.
    const getWeeklyBukConflicts = () => {
        return bukPlanningWarnings(activeStaff, schedules, weekStartDate).flatMap(item => {
            const person = activeStaff.find(staff => staff.id === item.id);
            return item.warnings.filter(warning => warning.day && !warning.message.startsWith('Break')).map(warning => {
                const shift = schedules[item.id]?.[warning.day] || {};
                return {
                    id: `buk_${item.id}_${warning.day}`,
                    staffId: item.id,
                    name: item.name || `${person?.name || ''} ${person?.lastName || ''}`.trim() || 'Sin nombre',
                    day: warning.day,
                    dayLabel: weekdayLabels[warning.day],
                    position: shift.position,
                    shiftText: shift.splitShift && shift.start2 && shift.end2
                        ? `${shift.start}-${shift.end} / ${shift.start2}-${shift.end2}`
                        : `${shift.start || '—'}-${shift.end || '—'}`,
                    reasons: ['buk'],
                    message: warning.message,
                };
            });
        });
    };

    const getWeeklyConflicts = () => [...getWeeklyStudyConflicts(), ...getWeeklyBukConflicts()];

    const handleOpenStudyConflictsModal = () => {
        setWeeklyStudyConflicts(getWeeklyConflicts());
        setShowStudyConflictsModal(true);
    };

    const handleGoToStudyConflict = (conflict) => {
        setSelectedDay(conflict.day);
        setPositionFilter(getSelectablePosition(conflict.position) || conflict.position || 'Todas');
        setAptitudeFilter('Todos');
        setSearchTerm('');
        setShowStudyConflictsModal(false);
        setHighlightedStaffId(conflict.staffId);
        if (focusMode) {
            setFocusSelectedId(conflict.staffId);
            setFocusPanelOpen(true);
        }

        window.setTimeout(() => {
            staffRowRefs.current[conflict.staffId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
            window.setTimeout(() => setHighlightedStaffId(null), 2500);
        }, 150);
    };

    if (loading) {
        return (
            <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 flex items-center justify-center">
                <div className="text-center">
                    <div className="inline-block animate-spin rounded-full h-16 w-16 border-b-4 border-blue-600 mb-4"></div>
                    <p className="text-gray-600 font-medium text-lg">Cargando horarios...</p>
                </div>
            </div>
        );
    }
    // Validación de fecha (evita "Fecha inválida")
    const isValidDate = (() => {
        if (!weekStartDate) return false;

        const [y, m, d] = weekStartDate.split('-').map(Number);
        const test = new Date(y, m - 1, d);

        // Comprobamos que realmente coincida (evita 32/13/9999 etc.)
        return (
            test.getFullYear() === y &&
            test.getMonth() === m - 1 &&
            test.getDate() === d
        );
    })();


    const changeEditorView = enabled => {
        setFocusMode(enabled);
        const url = new URL(window.location.href);
        url.searchParams.set('vista', enabled ? 'cobertura' : 'clasica');
        window.history.replaceState(window.history.state, '', url);
    };
    const changeFocusWeek = value => {
        if (!value) return setWeekStartDate('');
        const [year, month, day] = value.split('-').map(Number);
        const date = new Date(year, month - 1, day);
        date.setDate(date.getDate() - (date.getDay() + 6) % 7);
        const monday = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
        setWeekStartDate(monday);
        try { localStorage.setItem(`schedule_editor_week:${currentUser.uid}:${storeId}`, monday); } catch { /* Selection still works without storage. */ }
    };
    const focusDate = getSelectedDateStr();
    const makeFocusItem = person => {
        const shift = schedules[person.id]?.[selectedDay] || {};
        const endDate = person.isTrainee ? person.trainingEndDate : person.cessationDate || person.terminationDate;
        const ceased = Boolean(endDate && focusDate && focusDate > endDate);
        const weekly = calculateWeeklyHours(person.id);
        const conflicts = detectScheduleConflict(person, selectedDay, shift);
        const modality = getEffectiveModality(person, focusDate);
        const expected = modality?.toLowerCase() === 'full-time' ? 48 * 60 : weekdays.some(day => schedules[person.id]?.[day]?.bukApprovedShiftId) ? 23 * 60 + 45 : 24 * 60;
        const missingBreak = requiresScheduleBreak(shift, modality) && !getScheduleBreak(shift, modality);
        return {
            id: person.id, person, name: `${person.name || ''} ${person.lastName || ''}`.trim(), role: person.position,
            modality, shiftLabel: ceased ? 'Cesado' : shift.off ? 'Libre' : shift.feriado || shift.holiday ? 'Feriado compensado'
                : shift.start && shift.end ? `${shift.start} → ${shift.end}${shift.splitShift ? ` / ${shift.start2 || '—'} → ${shift.end2 || '—'}` : ''}` : 'Sin turno',
            position: shift.off || shift.feriado || shift.holiday || ceased ? '' : shift.position || '',
            dailyHours: ceased ? '—' : shift.off ? '0:00' : calculateDailyHours(shift), weeklyHours: weekly.formatted,
            hasAlert: !ceased && (Boolean(conflicts) || missingBreak || weekly.total !== expected || !weekdays.some(day => schedules[person.id]?.[day]?.off)),
            unassigned: !ceased && !shift.off && !shift.feriado && !shift.holiday && (!shift.start || !shift.end),
            off: Boolean(shift.off), holiday: Boolean(shift.feriado || shift.holiday), ceased,
            alertLabel: missingBreak ? 'Falta asignar un break válido de 45 minutos' : conflicts ? `Revisar: ${conflicts.map(item=>({disponibilidad:'disponibilidad sin verificar',estudia:'descanso solicitado',conflicto:'cruce con estudios',incompatible:'habilidad de posición'})[item]||item).join(', ')}`
                : weekly.total !== expected ? `Semana ${weekly.formatted} / ${formatMinutesToHours(expected)} h · ${weekly.total<expected?'Faltan':'Sobran'} ${formatMinutesToHours(Math.abs(weekly.total-expected))} h` : 'Falta asignar descanso semanal',
            workCategory:workCategory(person),
            previousShift:selectedDay==='monday'?(previousWeekRead.scope===previousWeekScope && previousWeekRead.status==='ready'?contextShiftLabel(prevWeekSchedules[person.id]?.sunday):'Pendiente de verificar'):contextShiftLabel(schedules[person.id]?.[weekdays[weekdays.indexOf(selectedDay)-1]]),
            birthday:Boolean(person.birthDate && person.birthDate.slice(5)===focusDate?.slice(5)),
            studyStatus:person.studyAvailabilityStatus==='ready'?'ready':'pending',
            weekRows:weekdays.map(day=>{
                const dayShift=schedules[person.id]?.[day], dayDate=getDateStrForDay(day);
                return {
                    day, label:weekdayLabels[day], date:dayDate,
                    shift:contextShiftLabel(dayShift),
                    breakLabel:dayShift?scheduleBreakLabel(dayShift,getEffectiveModality(person,dayDate)):'',
                    freePreference:Boolean(person.study_schedule?.[day]?.free),
                    studyBlocks:(person.study_schedule?.[day]?.blocks||[]).map(block=>`${block.start}–${block.end}`),
                    requests:getApprovedRequestsForStaffDay(person.id,day).map(request=>({id:request.id,label:formatApprovedRequestShift(request),mismatch:rangeRequestConflictsWithShift(request,dayShift)})),
                };
            }),
        };
    };
    const focusItems = focusMode ? orderScheduleStaff(filteredStaff, focusDate).map(makeFocusItem) : [];
    const focusQuery = focusSearch.trim().toLocaleLowerCase('es');
    const visibleFocusItems = focusItems.filter(item => (!focusQuery || item.name.toLocaleLowerCase('es').includes(focusQuery))
        && (focusListFilter === 'all' || (focusListFilter === 'unassigned' ? item.unassigned : item.hasAlert))
        && (staffModalityFilter==='all'||item.modality===staffModalityFilter)
        && (staffCategoryFilter==='all'||(staffCategoryFilter==='uncategorized'?!item.workCategory:item.workCategory===staffCategoryFilter||item.workCategory==='multifunctional')));
    const focusedPerson = activeStaff.find(person => person.id === focusSelectedId);
    const focusedItem = focusedPerson ? makeFocusItem(focusedPerson) : null;
    const focusedShift = schedules[focusSelectedId]?.[selectedDay] || {};
    const globalFiltersActive = modalityFilter !== 'Todos' || positionFilter !== 'Todas' || Boolean(searchTerm) || excludeTraineesFilter;
    const currentCoverageSelection = coverageSelection?.scope === coverageScope ? coverageSelection : null;
    const previousWeekReady = previousWeekRead.scope === previousWeekScope && previousWeekRead.status === 'ready';
    const coverageCandidates = currentCoverageSelection ? (selectedDay === 'monday' && !previousWeekReady ? {
        valid: false, pending: previousWeekRead.scope !== previousWeekScope || previousWeekRead.status !== 'error',
        reason: previousWeekRead.scope === previousWeekScope && previousWeekRead.status === 'error'
            ? 'No se pudo verificar la semana anterior. Actualiza la página para volver a comprobar los turnos que pueden continuar en este lunes.'
            : 'Comprobando los horarios de la semana anterior antes de proponer colaboradores para este lunes…',
        available: [], blocked: [], limitations: [],
    } : getHeatmapCoverageCandidates({
        selection: currentCoverageSelection, staff: activeStaff, schedules, day: selectedDay,
        date: focusDate, weekStart: weekStartDate, requirements: safeRequirements,
        previousWeekSchedules: previousWeekReady ? prevWeekSchedules : undefined,
        positionDefinitions:projectionPositions,
    })) : null;
    const closeCoverageSearch = () => {
        coverageSelectionRef.current=null;
        setCoverageSelection(null);
        coverageControls.current = null;
        setCoverageResetKey(value => value + 1);
    };
    const viewCoverageCandidate = candidate => {
        if (!coverageCandidates?.valid || !coverageCandidates.available.some(person => person.id === candidate.id)) return;
        const exitFullscreen = coverageControls.current?.exitFullscreen;
        const scope = coverageScope;
        closeCoverageSearch();
        // Close the candidate dialog before releasing its fullscreen parent.
        // Both dialogs restore scroll state before the editor panel takes focus.
        window.requestAnimationFrame(() => {
            if (coverageScopeRef.current !== scope) return;
            exitFullscreen?.();
            if (!focusMode) changeEditorView(true);
            setFocusSelectedId(candidate.id);
            setFocusPanelOpen(true);
        });
    };
    const addCoverageCandidate=async(candidate,option)=>{
        const scope=coverageScope,token=currentCoverageSelection?.token,source=placementFingerprint(schedules,candidate.id);
        const fresh=await refreshPlacementContext(candidate.id);
        const context=getPlacementContext();
        if(coverageScopeRef.current!==scope || !token || coverageSelectionRef.current?.token!==token || !context.ready || context.saving || !['admin','superadmin'].includes(context.role))throw Error('La selección cambió. Busca cobertura nuevamente.');
        draftController.edit(previous=>{
            if(coverageSelectionRef.current?.token!==token || coverageScopeRef.current!==scope)throw Error('La colocación fue cancelada.');
            if(placementFingerprint(previous,candidate.id)!==source)throw Error('El horario cambió. Vuelve a buscar cobertura.');
            if(placementFingerprint({[candidate.id]:fresh.verifiedSchedule},candidate.id)!==placementFingerprint(previous,candidate.id))throw Error('El horario o los descansos guardados cambiaron en otra sesión. Recarga antes de agregar el turno.');
            const result=getHeatmapCoverageCandidates({...getPlacementContext(),...fresh,schedules:previous,selection:currentCoverageSelection});
            const selected=result.available.find(item=>item.id===candidate.id)?.options.find(item=>item.id===option.id);
            if(!result.valid || !selected)throw Error('Este turno ya no es compatible. Actualiza la consulta.');
            const patch=selected.manual?{start:selected.start,end:selected.end,off:false,feriado:false,holiday:false,splitShift:false,start2:'',end2:''}:makeApprovedBukPatch(selected.id,previous[candidate.id]?.[selectedDay],selectedDay);
            return {...previous,[candidate.id]:applyBukSchedulePatch(previous[candidate.id],selectedDay,{...patch,breakStart:selected.breakStart||'',position:currentCoverageSelection.position,positionAssignments:[],positionRangesOnly:false})};
        });
        closeCoverageSearch();setSaveStatus('idle');
    };
    const planningWarnings=bukPlanningWarnings(activeStaff,schedules,weekStartDate);

    return (
        <div data-testid={focusMode ? 'schedule-focus-workspace' : undefined} className={focusMode ? 'flex h-[calc(100dvh-var(--schedule-preview-banner-height,0px))] min-h-[420px] flex-col overflow-hidden bg-gray-50' : 'min-h-screen bg-gradient-to-br from-gray-50 to-gray-100'}>
            {focusMode && <ScheduleFocusToolbar
                canUndo={draft.canUndo} canRedo={draft.canRedo} onUndo={()=>historyAction('undo')} onRedo={()=>historyAction('redo')}
                onPreviewWeek={()=>setPreviewWeek(true)} dayDates={Object.fromEntries(weekdays.map(day=>[day,getDateStrForDay(day)]))}
                week={weekStartDate} onWeekChange={changeFocusWeek} day={selectedDay} days={weekdays} dayLabels={weekdayLabels} onDayChange={setSelectedDay}
                ready={draft.ready} saving={saveStatus === 'saving'} saved={saveStatus === 'success' && !hasUnsavedChanges}
                dirtyCount={dirtyStaff.size} hasUnsavedChanges={hasUnsavedChanges} onSave={saveSchedules}
                onOpenStaff={() => setFocusPanelOpen(value => !value)} staffCount={focusItems.length} staffButtonRef={focusStaffButton} panelOpen={focusPanelOpen}
                onOpenRequests={() => setShowApprovedRequestsModal(true)} requestCount={approvedRequests.length}
                onOpenConflicts={handleOpenStudyConflictsModal} conflictCount={getWeeklyConflicts().length} filterActive={globalFiltersActive}
                filters={<>
                    <p className="text-xs text-gray-500">Estos filtros cambian la cobertura visible. Las HH conservan el total de la tienda.</p>
                    <label className="block">Buscar en la cobertura<input aria-label="Buscar en la cobertura" value={searchTerm} onChange={event => setSearchTerm(event.target.value)} className="mt-1 w-full rounded border p-2" /></label>
                    <label className="block">Modalidad<select aria-label="Filtro de modalidad" value={modalityFilter} onChange={event => setModalityFilter(event.target.value)} className="mt-1 w-full rounded border p-2"><option value="Todos">Todas</option><option value="Full-Time">Full-Time</option><option value="Part-Time">Part-Time</option></select></label>
                    <label className="block">Posición<select aria-label="Filtro de posición" value={positionFilter} onChange={event => setPositionFilter(event.target.value)} className="mt-1 w-full rounded border p-2"><option value="Todas">Todas</option>{positions.map(position => <option key={position}>{position}</option>)}</select></label>
                    {positionFilter !== 'Todas' && <label className="block">Aptitud<select aria-label="Filtro de aptitud" value={aptitudeFilter} onChange={event => setAptitudeFilter(event.target.value)} className="mt-1 w-full rounded border p-2"><option value="Todos">Todos</option><option value="Certificados">Certificados</option><option value="En Proceso">En formación</option><option value="No Capacitados">Sin capacitación</option></select></label>}
                    <label className="flex items-center gap-2"><input type="checkbox" checked={excludeTraineesFilter} onChange={event => setExcludeTraineesFilter(event.target.checked)} />Solo personal de tienda</label>
                </>}
                exportControls={<>
                    <WeeklyScheduleExcelButton canExport={userRole === 'admin' || userRole === 'superadmin'} staff={activeStaff} schedules={schedules} weekStart={weekStartDate} requirements={requirements} projectionPositions={projectionPositions} hasUnsavedChanges={hasUnsavedChanges} />
                    <BukScheduleTools storeId={storeId} staff={staff} schedules={schedules} weekStart={weekStartDate} resetKey={`${weekStartDate}:${selectedDay}`} />
                    <details data-testid="schedule-buk-warnings" className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900"><summary className="cursor-pointer font-semibold">Plan semanal / BUK · {planningWarnings.length} por revisar</summary><p className="mt-2">Estas advertencias no impiden guardar. El archivo BUK mantiene sus propias validaciones.</p>{planningWarnings.map(item=><div key={item.id} className="mt-2"><strong>{item.name}</strong>{item.warnings.map((warning,index)=><p key={index}>{warning.day?`${weekdayLabels[warning.day]}: `:''}{warning.message}</p>)}</div>)}</details>
                    <button type="button" className="rounded-lg border p-2 text-sm" onClick={() => setShowTurnoModal(true)}>PDF Posiciones</button>
                </>}
                extraControls={<>
                    <button type="button" disabled={!draft.ready} onClick={generateIdealSchedule} className="rounded-lg border p-2 text-sm">Generar Horario</button>
                    <button type="button" disabled={!draft.ready} onClick={() => setShowReplicateModal(true)} className="rounded-lg border p-2 text-sm">Replicar Horario</button>
                    <button type="button" onClick={() => exportExtraHoursReport(activeStaff, schedules, wk)} className="rounded-lg border p-2 text-sm">Reporte Horas Extras</button>
                    <Link className="rounded-lg border p-2 text-sm" to="/admin/proyeccion">Proyección</Link><Link className="rounded-lg border p-2 text-sm" to="/admin">Inicio</Link><Link className="rounded-lg border p-2 text-sm" to="/horarios">Horarios</Link>
                    <button type="button" onClick={() => changeEditorView(false)} className="rounded-lg border border-blue-200 p-2 text-sm text-blue-700">Vista clásica</button>
                    <details className="rounded-lg border p-2 text-xs text-gray-600"><summary className="cursor-pointer font-semibold">Sobre el borrador</summary><p className="mt-2">Tus cambios se protegen en este navegador. Guardar sincroniza el horario para los colaboradores.</p></details>
                </>}
            />}
            {/* Header Moderno */}
            {!focusMode && <div className="bg-white shadow-md border-b border-gray-200 sticky top-0 z-40">
                <div className="max-w-full mx-auto px-4 sm:px-6 lg:px-8 py-4">
                    <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                        <div>
                            <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
                                Editor de Horarios Semanales
                            </h1>
                            <div className="mt-2 flex gap-2"><button type="button" disabled={!draft.canUndo||saveStatus==='saving'} onClick={()=>historyAction('undo')} className="rounded border px-3 py-1 text-sm disabled:opacity-40">Deshacer</button><button type="button" disabled={!draft.canRedo||saveStatus==='saving'} onClick={()=>historyAction('redo')} className="rounded border px-3 py-1 text-sm disabled:opacity-40">Rehacer</button><button type="button" onClick={()=>setPreviewWeek(true)} className="rounded border px-3 py-1 text-sm">Ver horario semanal</button></div>
                            {isValidDate && wk && (
                                <p className="text-sm text-gray-600 mt-1">
                                    Semana: {new Date(`${weekStartDate}T12:00:00`).toLocaleDateString('es-ES', {
                                        day: 'numeric',
                                        month: 'long',
                                        year: 'numeric'
                                    })}
                                </p>
                            )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <button type="button" onClick={() => changeEditorView(true)} className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700">Vista cobertura</button>
                            <Link
                                to="/admin"
                                className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-blue-500 to-blue-600 text-white rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium text-sm"
                            >
                                <Home className="w-4 h-4" />
                                Inicio
                            </Link>
                            <Link
                                to="/horarios"
                                className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-green-500 to-green-600 text-white rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium text-sm"
                            >
                                <Calendar className="w-4 h-4" />
                                Horarios
                            </Link>
                            <Link
                                to="/admin/proyeccion"
                                className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-orange-500 to-orange-600 text-white rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium text-sm"
                            >
                                <Calculator className="w-4 h-4" />
                                Proyeccion
                            </Link>
                        </div>
                    </div>
                </div>
            </div>}

            <div className={focusMode ? 'flex min-h-0 max-w-full flex-1 flex-col overflow-y-auto px-2 py-2 sm:px-4 sm:py-3' : 'max-w-full mx-auto px-4 sm:px-6 lg:px-8 py-6'}>

                {availabilityLoadError && <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                    <p>{availabilityLoadError}</p>
                    <button type="button" onClick={() => setAvailabilityReload(value => value + 1)} className="rounded-lg border border-red-300 bg-white px-3 py-2 font-semibold">Reintentar disponibilidad</button>
                </div>}

                {wk && (!focusMode || draft.persistenceError || saveStatus === 'error' || draft.loadError || !draft.ready || Object.keys(draft.legacyChanges).length > 0 || Object.keys(draft.staleChanges).length > 0 || (hasUnsavedChanges && draft.recovered)) && (
                    <div className={focusMode ? 'mb-2 rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-950' : 'mb-4 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950'} role="status">
                        <p className="font-semibold">
                            {hasUnsavedChanges
                                ? draft.persistenceError ? 'Borrador pendiente de proteger' : draft.recovered ? 'Borrador recuperado en este navegador' : 'Borrador protegido en este navegador'
                                : 'Sin cambios pendientes de sincronizar'}
                        </p>
                        {focusMode ? <details className="mt-1"><summary className="cursor-pointer text-blue-800">Detalles del borrador</summary><p className="mt-1">Los cambios se conservan en este navegador. Guardar sincroniza el horario para los colaboradores.</p></details> : <p>Los borradores se conservan por usuario, tienda y semana en este navegador. Pulsa Guardar para sincronizarlos y que los colaboradores vean los horarios.</p>}
                        {hasUnsavedChanges && <p>{dirtyStaff.size} colaborador(es) con cambios pendientes.{draft.updatedAt && !draft.persistenceError ? ` Respaldo local: ${new Date(draft.updatedAt).toLocaleTimeString('es-PE')}.` : ''}</p>}
                        {!draft.ready && !draft.loadError && <p>Cargando la versión del servidor…</p>}
                        {draft.persistenceError && <p role="alert" className="mt-2 font-semibold text-red-700">{draft.persistenceError}</p>}
                        {saveStatus === 'error' && <p role="alert" className="mt-2 font-semibold text-red-700">Error al guardar en el servidor. Tus cambios siguen en borrador; vuelve a pulsar Guardar para reintentar.</p>}
                        {saveStatus === 'error' && saveErrorMessage && <p className="mt-1 text-red-700">{saveErrorMessage}</p>}
                        {draft.loadError && (
                            <p role="alert" className="mt-2 text-red-700">
                                {draft.loadError}
                                <button type="button" onClick={() => setScheduleReload(value => value + 1)} className="ml-2 underline font-semibold">Reintentar carga</button>
                            </p>
                        )}
                        {Object.keys(draft.legacyChanges).length > 0 && (
                            <details className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950">
                                <summary className="cursor-pointer font-semibold">Revisar borrador de la versión anterior ({Object.keys(draft.legacyChanges).length} colaboradores)</summary>
                                <p className="my-2">Se encontró una copia local distinta al servidor. Puede ser antigua: revisa estos turnos antes de recuperarla. Tus nuevas ediciones tienen prioridad.</p>
                                <ul className="my-2 max-h-64 overflow-auto space-y-1">
                                    {Object.entries(draft.legacyChanges).flatMap(([id, days]) => Object.entries(days).map(([day, shift]) => (
                                        <li key={`${id}-${day}`}>
                                            {staff.find(person => person.id === id)?.name || id} {staff.find(person => person.id === id)?.lastName || ''} — {weekdayLabels[day]}: {shift.off ? 'Libre' : shift.feriado ? 'Feriado' : `${shift.start || '—'} a ${shift.end || '—'} ${shift.position || ''}`}
                                        </li>
                                    )))}
                                </ul>
                                <button type="button" onClick={() => draftController.restoreLegacy()} className="rounded-lg bg-amber-700 px-3 py-2 text-white font-semibold">Recuperar esta copia como borrador</button>
                            </details>
                        )}
                        {Object.keys(draft.staleChanges).length > 0 && (
                            <details data-testid="stale-draft-review" className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950">
                                <summary className="cursor-pointer font-semibold">
                                    Se muestra el horario publicado. Este navegador tenía cambios más antiguos de {Object.keys(draft.staleChanges).length} colaborador(es) que no se aplicaron.
                                </summary>
                                <p className="my-2">El horario se guardó después desde otro equipo o sesión, así que tiene prioridad. Revisa la copia local solo si necesitas recuperar algo de ella.</p>
                                {(() => {
                                    const staleDays = Object.entries(draft.staleChanges).flatMap(([id, days]) => Object.entries(days).map(([day, shift]) => ({ id, day, local: contextShiftLabel(shift), published: contextShiftLabel(schedules[id]?.[day]) })));
                                    const visible = staleDays.filter(item => item.local !== item.published);
                                    const hidden = staleDays.length - visible.length;
                                    return <>
                                        <ul className="my-2 max-h-64 overflow-auto space-y-1">
                                            {visible.map(({ id, day, local, published }) => {
                                                const person = staff.find(item => item.id === id);
                                                return <li key={`${id}-${day}`}>
                                                    {person ? `${person.name} ${person.lastName || ''}` : id} — {weekdayLabels[day]}: copia local {local} · publicado {published}
                                                </li>;
                                            })}
                                        </ul>
                                        {hidden > 0 && <p className="mb-2 text-xs">Otros {hidden} día(s) tienen el mismo horario y solo difieren en datos internos, como el conteo de descansos de la semana.</p>}
                                    </>;
                                })()}
                                <div className="flex flex-wrap gap-2">
                                    <button type="button" onClick={() => draftController.discardStale()} className="rounded-lg bg-amber-700 px-3 py-2 font-semibold text-white">Mantener lo publicado y descartar la copia</button>
                                    <button type="button" onClick={() => { if (window.confirm('Los turnos de la copia local reemplazarán a los publicados en tu borrador. No se publican hasta que pulses Guardar. ¿Continuar?')) draftController.restoreStale(); }} className="rounded-lg border border-amber-400 bg-white px-3 py-2 font-semibold">Recuperar la copia local como borrador</button>
                                </div>
                            </details>
                        )}
                    </div>
                )}

                {/* Controles Principales */}
                {!focusMode && <div className="bg-white rounded-xl shadow-md p-6 mb-6">
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        {/* Filtros y Selección */}
                        <div className="space-y-4">
                            <div className="flex items-center gap-3">
                                <Calendar className="w-5 h-5 text-gray-500" />
                                <label className="font-semibold text-gray-700">Semana comenzando el:</label>
                                <input
                                    type="date"
                                    value={weekStartDate}
                                    disabled={saveStatus === 'saving'}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        if (!val) {
                                            setWeekStartDate('');
                                            return;
                                        }
                                        const [year, month, day] = val.split('-').map(Number);
                                        const date = new Date(year, month - 1, day);
                                        const dayOfWeek = date.getDay();
                                        const diff = (dayOfWeek + 6) % 7;
                                        date.setDate(date.getDate() - diff);
                                        const monday = [
                                            date.getFullYear(),
                                            String(date.getMonth() + 1).padStart(2, '0'),
                                            String(date.getDate()).padStart(2, '0'),
                                        ].join('-');
                                        setWeekStartDate(monday);
                                        try {
                                            localStorage.setItem(`schedule_editor_week:${currentUser.uid}:${storeId}`, monday);
                                        } catch { /* Do not prevent editing if preferences cannot be stored. */ }
                                    }}
                                    className="border-2 border-gray-300 rounded-lg px-4 py-2 text-base font-medium focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                                />
                            </div>

                            <div className="flex flex-wrap gap-3">
                                <div className="flex items-center gap-2">
                                    <Filter className="w-4 h-4 text-gray-500" />
                                    <select
                                        value={selectedDay}
                                        onChange={e => setSelectedDay(e.target.value)}
                                        className="px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all bg-white font-medium"
                                    >
                                        {weekdays.map(d => <option key={d} value={d}>{weekdayLabels[d]}</option>)}
                                    </select>
                                </div>

                                <select
                                    value={modalityFilter}
                                    onChange={e => setModalityFilter(e.target.value)}
                                    className="px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all bg-white font-medium"
                                >
                                    <option value="Todos">Modalidad</option>
                                    <option value="Full-Time">Full-Time</option>
                                    <option value="Part-Time">Part-Time</option>
                                </select>

                                <select
                                    value={positionFilter}
                                    onChange={e => setPositionFilter(e.target.value)}
                                    className="px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all bg-white font-medium"
                                >
                                    <option value="Todas">Posiciones</option>
                                    {positions.map(pos => <option key={pos} value={pos}>{pos}</option>)}
                                </select>

                                {positionFilter !== 'Todas' && (
                                    <select
                                        value={aptitudeFilter}
                                        onChange={e => setAptitudeFilter(e.target.value)}
                                        className="px-4 py-2 border border-emerald-200 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-transparent transition-all bg-emerald-50 text-emerald-800 font-bold text-xs"
                                    >
                                        <option value="Todos">Filtrar por Aptitud...</option>
                                        <option value="Certificados">Solo Certificados (Expertos)</option>
                                        <option value="En Proceso">En Formación (Aprendices)</option>
                                        <option value="No Capacitados">Sin Capacitación (Nuevos)</option>
                                    </select>
                                )}

                                <button
                                    onClick={() => setExcludeTraineesFilter(!excludeTraineesFilter)}
                                    className={`px-4 py-2 border rounded-lg font-medium transition-all flex items-center gap-2 ${excludeTraineesFilter
                                        ? 'bg-blue-600 border-blue-600 text-white shadow-md'
                                        : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'
                                        }`}
                                >
                                    {excludeTraineesFilter ? 'Solo Tienda' : 'Ver Todos'}
                                </button>

                                <div className="relative flex-1 min-w-[200px]">
                                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                        <Search className="h-4 w-4 text-gray-400" />
                                    </div>
                                    <input
                                        type="text"
                                        placeholder="Buscar colaborador..."
                                        value={searchTerm}
                                        onChange={(e) => setSearchTerm(e.target.value)}
                                        className="pl-10 pr-4 py-2 w-full border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all bg-white font-medium"
                                    />
                                    {searchTerm && (
                                        <button
                                            onClick={() => setSearchTerm('')}
                                            className="absolute inset-y-0 right-0 pr-3 flex items-center"
                                        >
                                            <X className="h-4 w-4 text-gray-400 hover:text-gray-600" />
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Botones de Acción */}
                        <div className="flex flex-wrap gap-3 items-start">
                            <WeeklyScheduleExcelButton
                                canExport={userRole === 'admin' || userRole === 'superadmin'}
                                staff={activeStaff}
                                schedules={schedules}
                                weekStart={weekStartDate}
                                requirements={requirements}
                                projectionPositions={projectionPositions}
                                hasUnsavedChanges={hasUnsavedChanges}
                            />
                            <button
                                onClick={saveSchedules}
                                disabled={saveStatus === 'saving' || !draft.ready}
                                className={`flex items-center gap-2 px-5 py-2.5 rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium ${saveStatus === 'saving'
                                    ? 'bg-gray-400 cursor-not-allowed'
                                    : saveStatus === 'success' && !hasUnsavedChanges
                                        ? 'bg-green-500 hover:bg-green-600'
                                        : hasUnsavedChanges
                                            ? 'bg-orange-500 hover:bg-orange-600 animate-pulse'
                                            : 'bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700'
                                    } text-white`}
                            >
                                {saveStatus === 'saving' ? (
                                    <>
                                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                                        Guardando...
                                    </>
                                ) : saveStatus === 'success' && !hasUnsavedChanges ? (
                                    <>
                                        <CheckCircle className="w-5 h-5" />
                                        Guardado
                                    </>
                                ) : (
                                    <>
                                        <Save className="w-5 h-5" />
                                        <span>Guardar</span>
                                        {hasUnsavedChanges && (
                                            <span className="bg-white text-orange-600 text-[10px] font-bold px-1.5 py-0.5 rounded-full ml-1">
                                                {dirtyStaff.size}
                                            </span>
                                        )}
                                    </>
                                )}
                            </button>

                            <button
                                onClick={handleOpenStudyConflictsModal}
                                className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-amber-500 to-orange-500 text-white rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium"
                            >
                                <AlertCircle className="w-5 h-5" />
                                Conflictos
                            </button>

                            <button
                                onClick={() => setShowTurnoModal(true)}
                                className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-purple-500 to-purple-600 text-white rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium"
                            >
                                <Download className="w-5 h-5" />
                                PDF Posiciones
                            </button>



                            <BukScheduleTools storeId={storeId} staff={staff} schedules={schedules} weekStart={weekStartDate} resetKey={`${weekStartDate}:${selectedDay}`} />

                            <button
                                onClick={async () => {
                                    const currentSchedule = schedules;
                                    await exportExtraHoursReport(activeStaff, currentSchedule, wk);
                                }}
                                className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-red-500 to-red-600 text-white rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium"
                            >
                                <Clock className="w-5 h-5" />
                                Reporte Horas Extras
                            </button>

                            <button
                                onClick={generateIdealSchedule}
                                disabled={!draft.ready}
                                className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-indigo-500 to-indigo-600 text-white rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium"
                            >
                                <Users className="w-5 h-5" />
                                Generar Horario
                            </button>

                            <button
                                onClick={() => setShowApprovedRequestsModal(true)}
                                className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-orange-500 to-orange-600 text-white rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium"
                            >
                                <ClipboardList className="w-5 h-5" />
                                Solicitudes ({approvedRequests.length})
                            </button>

                            <button
                                onClick={() => setShowReplicateModal(true)}
                                disabled={!draft.ready}
                                className="flex items-center gap-2 px-5 py-2.5 bg-gradient-to-r from-blue-700 to-indigo-800 text-white rounded-lg shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 font-medium"
                            >
                                <Copy className="w-5 h-5" />
                                Replicar Horario
                            </button>
                        </div>
                    </div>
                </div>}

                <div className={`flex flex-col lg:flex-row ${focusMode ? 'min-h-0 flex-1 gap-3' : 'gap-6'}`}>
                    {!focusMode && <div className="w-full min-w-0 lg:w-3/5">
                        <div className="bg-white rounded-xl shadow-md">
                            <fieldset disabled={!draft.ready} className="min-w-0 overflow-x-auto">
                                <table className="w-full text-sm">
                                    <thead className="bg-gradient-to-r from-gray-700 to-gray-800 text-white">
                                        <tr>
                                            <th className="px-4 py-4 text-left text-xs font-semibold uppercase tracking-wider md:sticky md:left-0 z-10 bg-gradient-to-r from-gray-700 to-gray-800 min-w-[150px] max-w-[150px] md:min-w-[240px] md:max-w-[240px]">Nombre</th>
                                            <th className="px-2 py-4 text-center text-[10px] font-semibold uppercase tracking-normal md:sticky md:left-[240px] z-10 bg-gradient-to-r from-gray-700 to-gray-800 min-w-[170px] max-w-[200px]">Modalidad</th>
                                            <th className="w-[120px] min-w-[120px] max-w-[120px] px-2 py-4 text-center text-xs font-semibold uppercase tracking-wider">Entrada</th>
                                            <th className="w-[120px] min-w-[120px] max-w-[120px] px-2 py-4 text-center text-xs font-semibold uppercase tracking-wider">Salida</th>

                                            <th className="w-[72px] min-w-[72px] max-w-[72px] px-1 py-4 text-center text-[11px] font-semibold uppercase tracking-normal" title="Horas Extras Antes">HE Ant</th>
                                            <th className="w-[72px] min-w-[72px] max-w-[72px] px-1 py-4 text-center text-[11px] font-semibold uppercase tracking-normal" title="Horas Extras Después">HE Desp</th>
                                            <th className="w-[72px] min-w-[72px] max-w-[72px] px-1 py-4 text-center text-[11px] font-semibold uppercase leading-tight tracking-normal">Horas<br />Día</th>
                                            <th className="w-[100px] min-w-[100px] max-w-[100px] px-2 py-4 text-center text-[11px] font-semibold uppercase leading-tight tracking-normal">Horas<br />Semana</th>
                                            <th className="px-4 py-4 text-center text-xs font-semibold uppercase tracking-wider">Posición</th>
                                            <th
                                                className="w-[50px] min-w-[50px] max-w-[50px] px-1 py-4 text-center text-[10px] font-semibold uppercase leading-tight tracking-normal"
                                                title="Pre-cierres"
                                            >
                                                Pre
                                            </th>
                                            <th
                                                className="w-[50px] min-w-[50px] max-w-[50px] px-1 py-4 text-center text-[10px] font-semibold uppercase leading-tight tracking-normal"
                                                title="Cierres"
                                            >
                                                Cie.
                                            </th>
                                            <th className="w-[48px] min-w-[48px] max-w-[48px] px-1 py-4 text-center text-[10px] font-semibold uppercase tracking-normal">Libre</th>
                                            <th className="w-[56px] min-w-[56px] max-w-[56px] px-1 py-4 text-center text-[10px] font-semibold uppercase tracking-normal">
                                                Feriado
                                                {(() => {
                                                    const dateStr = getSelectedDateStr();
                                                    const holiday = isHoliday(dateStr);
                                                    return holiday ? <span title={holiday.name} className="block truncate text-[9px] text-yellow-300 mt-1">●</span> : null;
                                                })()}
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody className="bg-white divide-y divide-gray-200">
                                        {filteredStaff.map(p => {
                                            const currentDateStr = getSelectedDateStr();
                                            const effModality = getEffectiveModality(p, currentDateStr);

                                            const d = schedules[p.id]?.[selectedDay] || {};
                                            const selectedDayRequests = getApprovedRequestsForStaffDay(p.id, selectedDay);
                                            const visiblePosition = getSelectablePosition(d.position);
                                            const hasConflict = detectScheduleConflict(p, selectedDay, d);
                                            const horas = calculateWeeklyHours(p.id);
                                            // Cálculo de si tiene al menos un día libre en la semana
                                            const tieneDiaLibre = weekdays.some(day =>
                                                schedules[p.id]?.[day]?.off === true
                                            );
                                            // Cálculo de rango correcto de horas según modalidad
                                            const esFullTime = effModality?.toLowerCase() === 'full-time';
                                            const isBukWeek = weekdays.some(day => schedules[p.id]?.[day]?.bukApprovedShiftId);
                                            const horasMin = esFullTime ? 48 * 60 : (isBukWeek ? 23 * 60 + 45 : 24 * 60);
                                            const horasMax = horasMin;
                                            const horasEnRango = horas.total >= horasMin && horas.total <= horasMax;
                                            const { preCierres, cierres } = calcularCierres(schedules[p.id] || {});

                                            // Lógica de Cese Diario
                                            let isCeased = false;
                                            const endDateStr = p.isTrainee ? p.trainingEndDate : (p.cessationDate || p.terminationDate);
                                            if (endDateStr && weekStartDate) {
                                                const [y, m, d] = weekStartDate.split('-').map(Number);
                                                const dayIndex = weekdays.indexOf(selectedDay);
                                                const currentDate = new Date(y, m - 1, d + dayIndex);
                                                // Ajustar a medianoche para comparar fechas
                                                currentDate.setHours(0, 0, 0, 0);
                                                const termDate = new Date(endDateStr + 'T00:00:00');
                                                termDate.setHours(0, 0, 0, 0);

                                                if (currentDate > termDate) {
                                                    isCeased = true;
                                                }

                                            }

                                            // Lógica de Cumpleaños
                                            let isBirthday = false;
                                            if (p.birthDate && weekStartDate) {
                                                const [y, m, d] = weekStartDate.split('-').map(Number);
                                                const dayIndex = weekdays.indexOf(selectedDay);
                                                const currentDate = new Date(y, m - 1, d + dayIndex);

                                                // Ajustar por zona horaria si es necesario o simplemente comparar día/mes
                                                // p.birthDate viene como YYYY-MM-DD string
                                                const [bY, bM, bD] = p.birthDate.split('-').map(Number);

                                                if (currentDate.getDate() === bD && (currentDate.getMonth() + 1) === bM) {
                                                    isBirthday = true;
                                                }
                                            }

                                            const managerial = isManagerial(p);
                                            return (
                                                <tr
                                                    key={p.id}
                                                    ref={el => staffRowRefs.current[p.id] = el}
                                                    className={`hover:bg-blue-50 transition-colors duration-150 group ${isCeased ? 'bg-red-50' : managerial ? 'bg-indigo-50/60' : ''} ${highlightedStaffId === p.id ? 'bg-amber-100 ring-2 ring-amber-400 ring-inset' : ''}`}
                                                >
                                                    <td className={`px-4 py-4 relative md:sticky md:left-0 z-10 group-hover:bg-blue-50 min-w-[150px] max-w-[150px] md:min-w-[240px] md:max-w-[240px] ${managerial ? 'bg-indigo-50 border-l-4 border-indigo-400' : 'bg-white'}`}>
                                                        <div className="flex items-start gap-2">
                                                            <div className="flex-1 min-w-0 pr-2">
                                                                <div
                                                                    className="font-medium text-sm text-gray-900 leading-tight"
                                                                    style={{
                                                                        wordBreak: 'break-word',
                                                                        overflowWrap: 'break-word',
                                                                        lineHeight: '1.4'
                                                                    }}
                                                                >
                                                                    {p.name} {p.lastName}
                                                                    {isBirthday && (
                                                                        <span title="¡Cumpleaños!" className="ml-2 text-xl animate-bounce inline-block" role="img" aria-label="birthday">
                                                                            🎂
                                                                        </span>
                                                                    )}
                                                                    {p.isTrainee && (
                                                                        <span title="En entrenamiento" className="ml-1.5 text-sm" role="img" aria-label="trainee">
                                                                            🎓
                                                                        </span>
                                                                    )}
                                                                    {p.position === 'ENTRENADOR' && (
                                                                        <span title="Entrenador / Trainer" className="ml-1.5 px-1.5 py-0.5 bg-orange-100 text-orange-700 text-[10px] font-bold rounded border border-orange-200 inline-block align-middle" style={{ lineHeight: '1' }}>
                                                                            TRAINER
                                                                        </span>
                                                                    )}
                                                                    {managerial && (
                                                                        <span title="Equipo gerencial" className="ml-1.5 px-1.5 py-0.5 bg-indigo-100 text-indigo-700 text-[10px] font-bold rounded border border-indigo-200 inline-block align-middle" style={{ lineHeight: '1' }}>
                                                                            {p.position}
                                                                        </span>
                                                                    )}

                                                                    {positionFilter !== 'Todas' && (() => {
                                                                        const posKey = positionFilter.toUpperCase();
                                                                        const isCertified = p.skills?.some(s => s.toUpperCase() === posKey);
                                                                        const score = p.trainingScores?.[posKey];

                                                                        if (isCertified) {
                                                                            return (
                                                                                <span title={`Certificado en ${positionFilter}`} className="ml-1.5 px-1.5 py-0.5 bg-green-100 text-green-700 text-[10px] font-bold rounded border border-green-200 inline-block align-middle" style={{ lineHeight: '1' }}>
                                                                                    CERTIFICADO
                                                                                </span>
                                                                            );
                                                                        } else if (score && score > 0) {
                                                                            return (
                                                                                <span title={`En entrenamiento para ${positionFilter}: ${score}%`} className="ml-1.5 px-1.5 py-0.5 bg-amber-100 text-amber-700 text-[10px] font-bold rounded border border-amber-200 inline-block align-middle" style={{ lineHeight: '1' }}>
                                                                                    {score}%
                                                                                </span>
                                                                            );
                                                                        }
                                                                        return null;
                                                                    })()}
                                                                </div>

                                                                {/* Fila de Info Compacta: Turno Anterior */}
                                                                {(() => {
                                                                    const dayIdx = weekdays.indexOf(selectedDay);
                                                                    let yesterdayShift = null;
                                                                    let yesterdayLabel = '';

                                                                    if (dayIdx === 0) {
                                                                        yesterdayShift = prevWeekSchedules[p.id]?.sunday;
                                                                        yesterdayLabel = 'Dom (Sem Ant)';
                                                                    } else {
                                                                        const yesterdayDay = weekdays[dayIdx - 1];
                                                                        yesterdayShift = schedules[p.id]?.[yesterdayDay];
                                                                        yesterdayLabel = weekdayLabels[yesterdayDay].slice(0, 3);
                                                                    }

                                                                    if (!yesterdayShift) return null;

                                                                    const shiftText = yesterdayShift.off ? 'Libre' : yesterdayShift.feriado ? 'Feriado' : `${yesterdayShift.start}-${yesterdayShift.end}`;

                                                                    return (
                                                                        <div className="flex items-center gap-1 mt-1">
                                                                            <span className="text-[9px] font-bold text-gray-400 uppercase">{yesterdayLabel}:</span>
                                                                            <span className={`text-[9px] font-semibold px-1 py-0.5 rounded ${yesterdayShift.off ? 'bg-gray-100 text-gray-600' : 'bg-blue-50 text-blue-600'}`}>
                                                                                {shiftText}
                                                                            </span>
                                                                        </div>
                                                                    );
                                                                })()}
                                                                {isCeased && (
                                                                    <span className="text-xs text-red-600 font-bold bg-red-100 px-2 py-0.5 rounded mt-1 inline-block">CESADO</span>
                                                                )}
                                                            </div>

                                                            <div className="flex items-center gap-1.5 flex-shrink-0 relative">
                                                                <div className="relative" ref={el => iconRefs.current[p.id] = el}>
                                                                    <FaInfoCircle
                                                                        className="text-blue-600 cursor-pointer hover:text-blue-800 transition flex-shrink-0"
                                                                        size={16}
                                                                        onMouseEnter={(e) => {
                                                                            const rect = e.currentTarget.getBoundingClientRect();
                                                                            const tooltipHeight = 440;
                                                                            const tooltipWidth = Math.min(520, window.innerWidth - 20);
                                                                            const viewportHeight = window.innerHeight;
                                                                            const viewportWidth = window.innerWidth;

                                                                            let top = rect.bottom + 8;
                                                                            if (rect.bottom + tooltipHeight + 8 > viewportHeight) {
                                                                                top = rect.top - tooltipHeight - 8;
                                                                            }

                                                                            let left = rect.left + (rect.width / 2);
                                                                            if (left - (tooltipWidth / 2) < 10) {
                                                                                left = tooltipWidth / 2 + 10;
                                                                            } else if (left + (tooltipWidth / 2) > viewportWidth - 10) {
                                                                                left = viewportWidth - (tooltipWidth / 2) - 10;
                                                                            }

                                                                            setTooltipPosition({ top, left });
                                                                            setTooltipOpen(p.id);
                                                                        }}
                                                                        onMouseLeave={() => {
                                                                            setTimeout(() => {
                                                                                if (tooltipRef.current && !tooltipRef.current.matches(':hover')) {
                                                                                    setTooltipOpen(null);
                                                                                }
                                                                            }, 200);
                                                                        }}
                                                                    />
                                                                </div>

                                                                {!tieneDiaLibre && !isCeased && (
                                                                    <FaExclamationCircle
                                                                        title="No tiene día libre asignado esta semana"
                                                                        className="text-red-600 flex-shrink-0"
                                                                        size={16}
                                                                    />
                                                                )}
                                                            </div>
                                                        </div>

                                                        {/* CONTENEDOR DE ALERTAS CONSOLIDADO */}
                                                        {(() => {
                                                            if (isCeased) return null;

                                                            const alerts = [];

                                                            selectedDayRequests.forEach(request => {
                                                                const conflicts = rangeRequestConflictsWithShift(request, d);
                                                                alerts.push({
                                                                    type: conflicts ? 'danger' : 'request',
                                                                    text: conflicts
                                                                        ? `Solicitud aprobada no aplicada: ${formatApprovedRequestShift(request)}`
                                                                        : `Solicitud aprobada: ${formatApprovedRequestShift(request)}`,
                                                                    icon: <ClipboardList className="w-3 h-3" />
                                                                });
                                                            });

                                                            // 1. Conflictos de habilidades y estudio
                                                            const scheduleConflicts = Array.isArray(hasConflict)
                                                                ? hasConflict
                                                                : (hasConflict ? [hasConflict] : []);
                                                            scheduleConflicts.forEach(conflict => {
                                                                alerts.push({
                                                                    type: 'warning',
                                                                    text: formatConflictMessage(conflict),
                                                                    icon: <AlertCircle className="w-3 h-3" />
                                                                });
                                                            });

                                                            // 2. Conflicto de Descanso (Cierre -> Apertura)
                                                            const dayIdx = weekdays.indexOf(selectedDay);
                                                            let yesterdayShift = null;
                                                            if (dayIdx === 0) {
                                                                yesterdayShift = prevWeekSchedules[p.id]?.sunday;
                                                            } else {
                                                                yesterdayShift = schedules[p.id]?.[weekdays[dayIdx - 1]];
                                                            }

                                                            if (yesterdayShift && !yesterdayShift.off && !yesterdayShift.feriado && !d.off && !d.feriado && yesterdayShift.end && d.start) {
                                                                const prevEndMin = timeToMinutes(yesterdayShift.end);
                                                                const currStartMin = timeToMinutes(d.start);
                                                                let restMins = 0;
                                                                if (prevEndMin > timeToMinutes("12:00") && currStartMin < timeToMinutes("15:00")) {
                                                                    const actualPrevEnd = prevEndMin > 1440 ? prevEndMin - 1440 : prevEndMin;
                                                                    if (prevEndMin < 1440) {
                                                                        restMins = (1440 - prevEndMin) + currStartMin;
                                                                    } else {
                                                                        restMins = currStartMin - actualPrevEnd;
                                                                    }

                                                                    if (restMins < 660) {
                                                                        alerts.push({
                                                                            type: 'danger',
                                                                            text: 'Descanso Bajo (Cierre/Apertura)',
                                                                            icon: <Clock className="w-3 h-3" />,
                                                                            animate: true
                                                                        });
                                                                    }
                                                                }
                                                            }

                                                            if (alerts.length === 0) return null;

                                                            return (
                                                                <div className="mt-2 space-y-1">
                                                                    {alerts.map((alert, idx) => (
                                                                        <div
                                                                            key={idx}
                                                                            className={`text-[10px] flex items-center gap-1 px-1.5 py-0.5 rounded border border-opacity-30 ${alert.type === 'danger'
                                                                                ? 'bg-red-50 text-red-700 border-red-200'
                                                                                : alert.type === 'request'
                                                                                    ? 'bg-green-50 text-green-800 border-green-200'
                                                                                    : 'bg-orange-50 text-orange-800 border-orange-200'
                                                                                } ${alert.animate ? 'animate-pulse' : ''}`}
                                                                        >
                                                                            {alert.icon}
                                                                            <span className="font-bold">{alert.text}</span>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            );
                                                        })()}
                                                    </td>
                                                    <td className="px-1.5 py-4 text-center md:sticky md:left-[240px] z-10 bg-white group-hover:bg-blue-50 min-w-[170px] max-w-[200px]">
                                                        {(() => {
                                                            const dateStr = getSelectedDateStr();
                                                            const effModality = getEffectiveModality(p, dateStr);
                                                            const isChangeDay = p.modalityChangeDate === dateStr;
                                                            return (
                                                                <div className="flex flex-col items-center">
                                                                    <span className={`px-2 py-1 rounded-full text-[10px] font-bold whitespace-nowrap inline-block ${effModality === "Full-Time"
                                                                        ? "bg-green-100 text-green-800 border border-green-200"
                                                                        : "bg-purple-100 text-purple-800 border border-purple-200"
                                                                        }`}>
                                                                        {effModality}
                                                                    </span>
                                                                    <BukApprovedShiftControl
                                                                        person={{ ...p, modality: getEffectiveModality(p, getSelectedDateStr()) }}
                                                                        shift={d} schedule={schedules[p.id]} day={selectedDay} date={getSelectedDateStr()}
                                                                        onRetryAvailability={() => setAvailabilityReload(value => value + 1)}
                                                                        onApply={patch => applyApprovedShift(p, patch)} />
                                                                    {isChangeDay && (
                                                                        <span className="text-[9px] font-bold text-blue-600 animate-pulse mt-1">
                                                                            🔄 CAMBIO HOY
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            );
                                                        })()}
                                                    </td>
                                                    <td className="w-[120px] px-2 py-4 text-center align-top">
                                                        {isCeased ? '--' : <div className="flex flex-col gap-2">
                                                            <input type="time" value={d.start || ''} onChange={e => handleChange(p.id, 'start', e.target.value)} disabled={d.feriado || d.off || p.studyAvailabilityStatus !== 'ready'} title="Entrada" className="w-full border-2 rounded-lg px-2 py-2 text-center font-bold" />
                                                            {d.splitShift && <label className="text-[10px] text-amber-800">Segundo tramo conservado
                                                                <input type="time" value={d.start2 || ''} onChange={e => handleChange(p.id, 'start2', e.target.value)} disabled={d.feriado || d.off || p.studyAvailabilityStatus !== 'ready'} title="Entrada del segundo tramo" className="w-full border-2 border-amber-200 rounded-lg px-2 py-2 text-center font-bold" />
                                                            </label>}
                                                            {requiresScheduleBreak(d, effModality) && <ScheduleBreakControl shift={d} modality={effModality} name={`${p.name} ${p.lastName || ''}`.trim()} onChange={value => handleChange(p.id, 'breakStart', value)} />}
                                                        </div>}
                                                    </td>
                                                    <td className="w-[120px] px-2 py-4 text-center align-top">
                                                        {isCeased ? '--' : <div className="flex flex-col gap-2">
                                                            <input type="time" value={d.end || ''} onChange={e => handleChange(p.id, 'end', e.target.value)} disabled={d.feriado || d.off || p.studyAvailabilityStatus !== 'ready'} title="Salida" className="w-full border-2 rounded-lg px-2 py-2 text-center font-bold" />
                                                            {d.splitShift && <label className="text-[10px] text-amber-800">Segundo tramo conservado
                                                                <input type="time" value={d.end2 || ''} onChange={e => handleChange(p.id, 'end2', e.target.value)} disabled={d.feriado || d.off || p.studyAvailabilityStatus !== 'ready'} title="Salida del segundo tramo" className="w-full border-2 border-amber-200 rounded-lg px-2 py-2 text-center font-bold" />
                                                            </label>}
                                                        </div>}
                                                    </td>
                                                    <td className="w-[72px] min-w-[72px] max-w-[72px] px-1 py-4 text-center">
                                                        {isCeased ? <span className="text-gray-400 text-xs italic">--</span> : (
                                                            <input
                                                                type="number"
                                                                min="0"
                                                                max="12"
                                                                step="0.5"
                                                                value={d.extraHoursPre ?? ''}
                                                                onChange={e => handleChange(p.id, 'extraHoursPre', e.target.value)}
                                                                disabled={d.feriado || d.off || p.studyAvailabilityStatus !== 'ready'}
                                                                placeholder="0"
                                                                className="w-16 px-2 py-2 border border-blue-200 bg-blue-50 rounded-lg text-center text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all disabled:bg-gray-100 disabled:cursor-not-allowed"
                                                            />
                                                        )}
                                                    </td>
                                                    <td className="w-[72px] min-w-[72px] max-w-[72px] px-1 py-4 text-center">
                                                        {isCeased ? <span className="text-gray-400 text-xs italic">--</span> : (
                                                            <input
                                                                type="number"
                                                                min="0"
                                                                max="12"
                                                                step="0.5"
                                                                value={d.extraHoursPost ?? d.extraHours ?? ''}
                                                                onChange={e => handleChange(p.id, 'extraHoursPost', e.target.value)}
                                                                disabled={d.feriado || d.off || p.studyAvailabilityStatus !== 'ready'}
                                                                placeholder="0"
                                                                className="w-16 px-2 py-2 border border-gray-300 rounded-lg text-center text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all disabled:bg-gray-100 disabled:cursor-not-allowed"
                                                            />
                                                        )}
                                                    </td>
                                                    <td className="w-[72px] min-w-[72px] max-w-[72px] px-1 py-4 text-center font-medium text-gray-700 text-sm">
                                                        {isCeased ? '--' : calculateDailyHours(d)}
                                                    </td>
                                                    <td className={`w-[100px] min-w-[100px] max-w-[100px] px-2 py-4 text-center font-semibold text-sm ${!horasEnRango && !isCeased ? 'text-red-600' : 'text-green-700'
                                                        }`}>
                                                        {isCeased ? '--' : (
                                                            <div className="flex items-center justify-center gap-1">
                                                                <Clock className="w-4 h-4" />
                                                                {horas.formatted}
                                                                {hasConflict && <AlertCircle className="w-4 h-4 text-orange-600" />}
                                                            </div>
                                                        )}
                                                    </td>

                                                    <td className="px-4 py-4 text-center">
                                                        {isCeased ? <span className="text-xs font-bold text-red-500 bg-red-100 px-2 py-1 rounded">CESADO</span> : (
                                                            <select
                                                                value={visiblePosition}
                                                                onChange={e => handleChange(p.id, 'position', e.target.value)}
                                                                disabled={d.feriado || d.off}
                                                                className="w-full px-2 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all disabled:bg-gray-100 disabled:cursor-not-allowed"
                                                            >
                                                                <option value="">--</option>
                                                                {positions.map(pos => (
                                                                    <option key={pos} value={pos}>{pos}</option>
                                                                ))}
                                                            </select>
                                                        )}
                                                        {!isCeased && !d.off && !d.feriado && d.start && d.end && (canLimitPositionCoverage(p) || d.positionAssignments?.length > 0) && (
                                                            <SchedulePositionControl shift={d} modality={getEffectiveModality(p, getSelectedDateStr())}
                                                                name={`${p.name} ${p.lastName || ''}`.trim()}
                                                                positions={positions} allowRangesOnly={canLimitPositionCoverage(p)}
                                                                onModeChange={value => handleChange(p.id, 'positionRangesOnly', value)}
                                                                onChange={value => handleChange(p.id, 'positionAssignments', value)} />
                                                        )}
                                                    </td>
                                                    <td className="w-[50px] min-w-[50px] max-w-[50px] px-1 py-4 text-center font-bold text-orange-600 text-xs">
                                                        {isCeased ? '--' : `${preCierres}/4`}
                                                    </td>
                                                    <td className="w-[50px] min-w-[50px] max-w-[50px] px-1 py-4 text-center font-bold text-red-600 text-xs">
                                                        {isCeased ? '--' : `${cierres}/4`}
                                                    </td>
                                                    <td className="w-[48px] min-w-[48px] max-w-[48px] px-1 py-4 text-center">
                                                        <input
                                                            type="checkbox"
                                                            checked={d.off || false}
                                                            onChange={e => handleChange(p.id, 'off', e.target.checked)}
                                                            disabled={d.feriado || isCeased}
                                                            className="w-5 h-5 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                                        />
                                                    </td>
                                                    <td className="w-[56px] min-w-[56px] max-w-[56px] px-1 py-4 text-center">
                                                        <input
                                                            type="checkbox"
                                                            checked={d.feriado || false}
                                                            onChange={e => handleChange(p.id, 'feriado', e.target.checked)}
                                                            disabled={isCeased}
                                                            className="w-5 h-5 text-purple-600 border-gray-300 rounded focus:ring-2 focus:ring-purple-500 cursor-pointer disabled:opacity-50"
                                                        />
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </fieldset>
                        </div>
                    </div>}

                    {/* Heatmap */}
                    <div className={focusMode ? 'flex min-h-0 w-full min-w-0 flex-1 flex-col' : 'w-full min-w-0 lg:w-2/5'}>
                        <div className={focusMode ? 'flex min-h-0 flex-1 flex-col rounded-xl border border-gray-200 bg-white p-2 sm:p-3 shadow-sm' : 'bg-white rounded-xl shadow-md p-3 sticky top-24'}>
                            <div className="mb-3">
                                <h3 className={focusMode ? 'sr-only' : 'text-base font-bold text-gray-800 flex items-center gap-2'}>
                                    <Clock className="w-4 h-4" />
                                    Mapa de Calor - {weekdayLabels[selectedDay]}
                                    {focusMode && globalFiltersActive && <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">Vista filtrada</span>}
                                </h3>
                                {(() => {
                                    // Calcular métricas reales (VHL/THL)
                                    let totalMinutes = 0;
                                    let totalMinutesWithExtras = 0;

                                    activeStaff.forEach(p => {
                                        const daySchedule = schedules[p.id]?.[selectedDay];
                                        if (daySchedule && !daySchedule.off && !daySchedule.feriado && daySchedule.start && daySchedule.end) {
                                            const baseMin = getShiftBaseMinutes(daySchedule);
                                            totalMinutes += baseMin;

                                            const pre = parseFloat(String(daySchedule.extraHoursPre || 0).replace(',', '.')) || 0;
                                            const post = parseFloat(String((daySchedule.extraHoursPost ?? daySchedule.extraHours) || 0).replace(',', '.')) || 0;

                                            totalMinutesWithExtras += baseMin + (pre * 60) + (post * 60);
                                        }
                                    });

                                    const totalHours = totalMinutes / 60;
                                    const totalHoursWithExtras = totalMinutesWithExtras / 60;

                                    const vta = Number(salesConfig.vta) || 0;
                                    const txs = Number(salesConfig.txs) || 0;

                                    const vhl = totalHours > 0 ? (vta / totalHours).toFixed(1) : "0.0";
                                    const thl = totalHours > 0 ? (txs / totalHours).toFixed(1) : "0.0";

                                    const vhlExt = totalHoursWithExtras > 0 ? (vta / totalHoursWithExtras).toFixed(1) : "0.0";
                                    const thlExt = totalHoursWithExtras > 0 ? (txs / totalHoursWithExtras).toFixed(1) : "0.0";
                                    const assignedRestCount = countAssignedRestDays({
                                        staff: activeStaff, schedules, day: selectedDay, date: getSelectedDateStr(),
                                    });

                                    if (focusMode) return <div className="mt-2 flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 bg-gray-50 p-2">
                                        {globalFiltersActive && <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">Vista filtrada</span>}
                                        <div data-testid="heatmap-hours-comparison" className="grid min-w-[180px] flex-1 grid-cols-2 gap-3 sm:max-w-md">
                                            <div data-testid="heatmap-total-hours" className="min-w-0 border-r border-gray-200 pr-3">
                                                <span className="block text-[10px] font-bold uppercase text-gray-500">Total HH <span className="normal-case text-orange-600">(c/extras)</span></span>
                                                <span className="text-sm font-bold text-indigo-600">{Math.round(totalHours * 10) / 10}h{totalHoursWithExtras > totalHours && <span className="ml-1 text-orange-600">({Math.round(totalHoursWithExtras * 10) / 10}h)</span>}</span>
                                            </div>
                                            <ProjectionHoursSummary summary={projectionHours} dayLabel={weekdayLabels[selectedDay]} compact />
                                        </div>
                                        <dl data-testid="heatmap-extra-metrics" aria-label="Métricas del día" className="grid min-w-0 flex-[1_1_280px] grid-cols-3 gap-x-3 gap-y-1 text-xs">
                                            <div className="min-w-0"><dt className="text-[10px] font-semibold uppercase text-gray-500">Ventas / TRX</dt><dd className="break-words font-bold tabular-nums text-green-700">S/ {Math.round(vta)} / {Math.round(txs)}</dd></div>
                                            <div className="min-w-0"><dt className="text-[10px] font-semibold uppercase text-gray-500">VHL (c/extras)</dt><dd className="break-words font-bold tabular-nums text-blue-700">S/ {vhl}{totalHoursWithExtras > totalHours && ` (S/ ${vhlExt})`}</dd></div>
                                            <div className="min-w-0"><dt className="text-[10px] font-semibold uppercase text-gray-500">THL (c/extras)</dt><dd className="break-words font-bold tabular-nums text-purple-700">{thl}{totalHoursWithExtras > totalHours && ` (${thlExt})`}</dd></div>
                                        </dl>
                                        <ScheduleRestDayMetric count={assignedRestCount} ready={draft.ready} dayLabel={weekdayLabels[selectedDay]} />
                                    </div>;

                                    return (
                                        <div className="flex items-center justify-between gap-2 mt-2 bg-gray-50 p-2.5 rounded-lg border border-gray-200 shadow-sm flex-wrap">
                                            <div className="flex min-w-[80px] flex-1 flex-col gap-0.5 border-r border-gray-200 pr-3">
                                                <span className="text-gray-500 text-[9px] uppercase font-bold tracking-wider">Ventas / TRX</span>
                                                <span className="font-bold text-green-600 text-xs">
                                                    S/ {Math.round(vta)} / {Math.round(txs)}
                                                </span>
                                            </div>
                                            <div data-testid="heatmap-hours-comparison" className="grid min-w-[180px] flex-[2_1_180px] grid-cols-2 gap-3 border-r border-gray-200 pr-3">
                                            <div data-testid="heatmap-total-hours" className="flex min-w-0 flex-col gap-0.5 border-r border-gray-200 pr-3">
                                                <span className="text-gray-500 text-[9px] uppercase font-bold tracking-wider">Total HH <span className="text-orange-500 lowercase opacity-80">(c/extras)</span></span>
                                                <span className="font-bold text-indigo-600 text-xs">
                                                    {Math.round(totalHours * 10) / 10}h
                                                    {totalHoursWithExtras > totalHours && <span className="text-orange-500 ml-1">({Math.round(totalHoursWithExtras * 10) / 10}h)</span>}
                                                </span>
                                            </div>
                                            <ProjectionHoursSummary summary={projectionHours} dayLabel={weekdayLabels[selectedDay]} compact />
                                            </div>
                                            <div className="flex min-w-[60px] flex-1 flex-col gap-0.5 border-r border-gray-200 pr-3">
                                                <span className="text-gray-500 text-[9px] uppercase font-bold tracking-wider">VHL <span className="text-orange-500 lowercase opacity-80">(c/extras)</span></span>
                                                <span className="font-bold text-blue-600 text-xs">
                                                    S/ {vhl}
                                                    {totalHoursWithExtras > totalHours && <span className="text-orange-500 ml-1">(S/ {vhlExt})</span>}
                                                </span>
                                            </div>
                                            <div className="flex min-w-[60px] flex-1 flex-col gap-0.5">
                                                <span className="text-gray-500 text-[9px] uppercase font-bold tracking-wider">THL <span className="text-orange-500 lowercase opacity-80">(c/extras)</span></span>
                                                <span className="font-bold text-purple-600 text-xs">
                                                    {thl}
                                                    {totalHoursWithExtras > totalHours && <span className="text-orange-500 ml-1">({thlExt})</span>}
                                                </span>
                                            </div>
                                            <ScheduleRestDayMetric count={assignedRestCount} ready={draft.ready} dayLabel={weekdayLabels[selectedDay]} />
                                        </div>
                                    );
                                })()}
                            </div>
                            <div className={focusMode ? 'min-h-0 flex-1 overflow-auto' : 'h-[calc(100vh-280px)] min-h-[400px] overflow-auto'}>
                                <ScheduleHeatmapMatrix
                                    key={`${wk}-${selectedDay}`}
                                    assigned={assignedArray}
                                    requirements={safeRequirements}
                                    projectionHours={projectionHours}
                                    showProjectionSummary={false}
                                    date={getSelectedDateStr() || ''}
                                    dayLabel={weekdayLabels[selectedDay]}
                                    canExport={userRole === 'admin' || userRole === 'superadmin'}
                                    onTransfer={draft.ready ? handleHeatmapTransfer : undefined}
                                    onBreak={breakFromMap} positionDefinitions={projectionPositions}
                                    coverageStatus={!draft.ready||projectionLoadState.storeId!==storeId?'loading':projectionLoadState.status} filtered={globalFiltersActive}
                                    onSelectPerson={id=>{setFocusSelectedId(id);setFocusPanelOpen(true);}}
                                    onInfoPerson={setInfoStaffId}
                                    movement={['admin','superadmin'].includes(userRole)?movement:undefined}
                                    cardPlacement={placement.state?.interaction==='drag'?placement.state:null}
                                    onCardTarget={['admin','superadmin'].includes(userRole)?placement.drop:undefined}
                                    onCardPreview={placement.previewDrag} onCancelCardPlacement={placement.cancel} onApplyCardPlacement={placement.apply} onCardOption={placement.chooseOption}
                                    onGapSelect={draft.ready && (userRole === 'admin' || userRole === 'superadmin') ? (selection, controls) => {
                                        if (selection.date !== focusDate) return;
                                        coverageControls.current = controls;
                                        const next={ ...selection, scope: coverageScope,token:crypto.randomUUID() };coverageSelectionRef.current=next;setCoverageSelection(next);
                                    } : undefined}
                                    onGapReset={() => { coverageSelectionRef.current=null;setCoverageSelection(null); coverageControls.current = null; }}
                                    gapResetKey={coverageResetKey}
                                />
                            </div>
                        </div>
                    </div>
                    {focusMode && <ScheduleFocusStaffPanel
                        open={focusPanelOpen} onClose={() => setFocusPanelOpen(false)} items={visibleFocusItems}
                        selectedId={focusSelectedId} selectedPerson={focusedPerson} selectedModality={focusedPerson ? getEffectiveModality(focusedPerson, focusDate) : undefined} onSelect={setFocusSelectedId} onBack={() => setFocusSelectedId(null)}
                        search={focusSearch} onSearchChange={setFocusSearch} filter={focusListFilter} onFilterChange={setFocusListFilter}
                        scrollRef={focusListScroll} returnFocusRef={focusStaffButton} dayLabel={`${weekdayLabels[selectedDay]} · ${focusDate?.split('-').reverse().join('/') || ''}`} draftReady={draft.ready}
                        modalityFilter={staffModalityFilter} onModalityFilter={setStaffModalityFilter} categoryFilter={staffCategoryFilter} onCategoryFilter={setStaffCategoryFilter}
                        onQuickDayChange={['admin','superadmin'].includes(userRole)?quickDayChange:undefined}
                        onStartPlacement={['admin','superadmin'].includes(userRole)?placement.start:undefined} onEndDrag={placement.endDrag} onInfo={setInfoStaffId}
                        onSave={saveSchedules} saving={saveStatus==='saving'} saveError={saveErrorMessage}
                        canUndo={draft.canUndo} canRedo={draft.canRedo} onUndo={()=>historyAction('undo')} onRedo={()=>historyAction('redo')}
                        renderEditor={person => <>
                            {focusedItem?.hasAlert && <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">{focusedItem.alertLabel}. Revisa los detalles antes de guardar.</p>}
                            {getApprovedRequestsForStaffDay(person.id, selectedDay).length > 0 && <div className="mb-3 rounded-lg border border-green-200 bg-green-50 p-3 text-xs text-green-900"><strong>Solicitudes revisadas de este día</strong>{getApprovedRequestsForStaffDay(person.id, selectedDay).map(request => <p key={request.id} className="mt-1">{formatApprovedRequestShift(request)}</p>)}</div>}
                            <ScheduleFocusShiftEditor
                                person={{ ...person, modality: getEffectiveModality(person, focusDate) }} shift={focusedShift} schedule={schedules[person.id] || {}}
                                day={selectedDay} date={focusDate} positions={positions} draftReady={draft.ready} ceased={focusedItem?.ceased}
                                dailyHours={focusedItem?.dailyHours} weeklyHours={focusedItem?.weeklyHours} closingCounts={calcularCierres(schedules[person.id] || {})}
                                onChange={(field, value) => handleChange(person.id, field, value)} onApply={patch => applyApprovedShift(person, patch)}
                                onRetryAvailability={() => setAvailabilityReload(value => value + 1)}
                            />
                        </>}
                    />}
                </div>

                {currentCoverageSelection && <HeatmapCoverageCandidatesDialog
                    key={`${coverageScope}-${currentCoverageSelection.positionKey}-${currentCoverageSelection.start}-${currentCoverageSelection.end}`}
                    selection={currentCoverageSelection} result={coverageCandidates} onClose={closeCoverageSearch} onViewCandidate={viewCoverageCandidate}
                    onApplyCandidate={addCoverageCandidate}
                />}

                {placement.state?.interaction==='keyboard' && <CoveragePlacementDialog key={placement.state.token} placement={placement.state} positions={safeRequirements.positions||[]} onTarget={placement.target} onOption={placement.chooseOption} onApply={placement.apply} onClose={placement.cancel}/>}
                {previewWeek && <ScheduleWeekDialog staff={activeStaff} schedules={schedules} weekStart={weekStartDate} dirty={hasUnsavedChanges} onClose={()=>setPreviewWeek(false)}/>}
                {infoStaffId && activeStaff.some(person=>person.id===infoStaffId) && <StaffInfoDialog key={infoStaffId} person={activeStaff.find(person=>person.id===infoStaffId)} schedules={schedules} weekStart={weekStartDate} date={focusDate} onClose={()=>setInfoStaffId(null)} onCategory={['admin','superadmin'].includes(userRole)?async(id,workCategory)=>{await setDoc(doc(db,'staff_profiles',id),{workCategory},{merge:true});setStaff(previous=>previous.map(person=>person.id===id?{...person,workCategory}:person));}:undefined}/>}

                {/* Tooltip global para horarios de estudio */}
                {tooltipOpen && (
                    <div
                        ref={tooltipRef}
                        className="fixed z-[9999] bg-white border-2 border-blue-200 rounded-lg shadow-xl p-3"
                        style={{
                            pointerEvents: 'auto',
                            width: '520px',
                            maxWidth: 'calc(100vw - 20px)',
                            maxHeight: '440px',
                            overflowY: 'auto',
                            top: `${tooltipPosition.top}px`,
                            left: `${tooltipPosition.left}px`,
                            transform: 'translateX(-50%)'
                        }}
                        onMouseEnter={() => {
                            // Mantener el tooltip abierto cuando el mouse está sobre él
                        }}
                        onMouseLeave={() => {
                            setTooltipOpen(null);
                        }}
                    >
                        {(() => {
                            const person = filteredStaff.find(p => p.id === tooltipOpen);
                            if (!person) return null;
                            const personSchedule = schedules[person.id] || {};
                            const formatAssignedShift = (day) => {
                                const shift = personSchedule[day];
                                if (!shift) return { text: 'S/A', tone: 'text-gray-400 italic' };
                                if (shift.off) return { text: 'Descanso', tone: 'text-green-700 font-bold' };
                                if (shift.feriado) return { text: 'Feriado', tone: 'text-yellow-700 font-bold' };
                                if (!shift.start || !shift.end) return { text: 'S/A', tone: 'text-gray-400 italic' };
                                const realShift = getShiftWithExtras(shift);
                                return {
                                    text: `${realShift?.start || shift.start} - ${realShift?.end || shift.end}`,
                                    tone: 'text-blue-700 font-semibold'
                                };
                            };

                            return (
                                <>
                                    <strong className="block mb-1.5 text-[11px] font-bold text-gray-800 border-b border-gray-200 pb-1 flex items-center gap-1.5">
                                        <Clock className="w-3 h-3 text-blue-600" />
                                        Estudio y Turno - {person.name} {person.lastName}
                                    </strong>

                                    <div className="space-y-0.5 text-[11px]">
                                        <div className="grid grid-cols-[36px_1fr_1fr_1.15fr] gap-1.5 text-[8px] uppercase tracking-wider font-black text-gray-400 pb-1 border-b border-gray-100">
                                            <span>Dia</span>
                                            <span>Estudio</span>
                                            <span className="border-l border-dashed border-blue-300 pl-1.5">Turno</span>
                                            <span className="border-l border-dashed border-green-300 pl-1.5">Solicitud aprobada</span>
                                        </div>
                                        {weekdays.map(day => {
                                            const daySchedule = person.study_schedule?.[day];
                                            const isFree = daySchedule?.free === true;
                                            const hasBlocks = daySchedule?.blocks && daySchedule.blocks.length > 0;
                                            const assignedShift = formatAssignedShift(day);
                                            const dayRequests = getApprovedRequestsForStaffDay(person.id, day);

                                            return (
                                                <div key={day} className={`grid grid-cols-[36px_1fr_1fr_1.15fr] gap-1.5 items-start py-0.5 border-b border-gray-50 last:border-b-0 ${dayRequests.length > 0 ? 'bg-green-50/60 rounded' : ''}`}>
                                                    <span className="font-semibold text-gray-700 text-[11px]">
                                                        {weekdayLabels[day].slice(0, 3)}:
                                                    </span>
                                                    <div className="min-w-0">
                                                        {isFree ? (
                                                            <span className="text-green-700 font-semibold text-[11px]">
                                                                ✓ Libre
                                                            </span>
                                                        ) : hasBlocks ? (
                                                            <div className="space-y-0.5">
                                                                {daySchedule.blocks.map((block, i) => (
                                                                    <div key={i} className="text-orange-700 font-medium text-[11px]">
                                                                        {block.start || block.startTime} - {block.end || block.endTime}
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        ) : (
                                                            <span className="text-gray-500 italic text-[11px]">Sin clases</span>
                                                        )}
                                                    </div>
                                                    <div className="min-w-0 border-l border-dashed border-blue-300 pl-1.5">
                                                        <span className={`block text-[11px] break-words ${assignedShift.tone}`}>
                                                            {assignedShift.text}
                                                        </span>
                                                    </div>
                                                    <div className="min-w-0 border-l border-dashed border-green-300 pl-1.5">
                                                        {dayRequests.length === 0 ? (
                                                            <span className="text-gray-400 italic text-[10px]">—</span>
                                                        ) : (
                                                            <div className="space-y-1">
                                                                {dayRequests.map(request => (
                                                                    <div key={request.id} className={rangeRequestConflictsWithShift(request, personSchedule[day]) ? 'text-red-700' : 'text-green-800'}>
                                                                        <span className="block font-extrabold text-[10px] leading-tight">
                                                                            {formatApprovedRequestShift(request)}
                                                                        </span>
                                                                        {request.reason && (
                                                                            <span className="block text-[9px] leading-tight break-words" title={request.reason}>
                                                                                {request.reason}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>

                                    {/* Resumen compacto */}
                                    <div className="mt-2 pt-1.5 border-t border-gray-200 flex justify-between text-xs font-semibold">
                                        <span className="text-green-700">
                                            Libres: {weekdays.filter(d => person.study_schedule?.[d]?.free).length}
                                        </span>
                                        <span className="text-orange-700">
                                            Clases: {weekdays.filter(d => person.study_schedule?.[d]?.blocks?.length > 0).length}
                                        </span>
                                    </div>
                                </>
                            );
                        })()}
                    </div>
                )}

                {showStudyConflictsModal && (
                    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4">
                        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[85vh] overflow-hidden flex flex-col">
                            <div className="bg-gradient-to-r from-amber-500 to-orange-600 p-4 flex justify-between items-center text-white">
                                <h3 className="text-lg font-bold flex items-center gap-2">
                                    <AlertCircle className="w-5 h-5" />
                                    Conflictos de la semana
                                </h3>
                                <button onClick={() => setShowStudyConflictsModal(false)} className="p-1 hover:bg-white/20 rounded-lg transition-colors">
                                    <X className="w-5 h-5" />
                                </button>
                            </div>

                            <div className="p-5 overflow-y-auto bg-slate-50">
                                {weeklyStudyConflicts.length === 0 ? (
                                    <div className="bg-white border border-emerald-100 rounded-xl p-8 text-center">
                                        <CheckCircle className="w-10 h-10 text-emerald-500 mx-auto mb-3" />
                                        <p className="font-black text-slate-900">No se encontraron conflictos en esta semana.</p>
                                        <p className="text-sm text-slate-500 mt-1">Los turnos asignados no chocan con estudios ni quedan fuera del plan BUK.</p>
                                    </div>
                                ) : (
                                    <div className="space-y-3">
                                        {weeklyStudyConflicts.map(conflict => (
                                            <button
                                                key={conflict.id}
                                                onClick={() => handleGoToStudyConflict(conflict)}
                                                className="w-full bg-white border border-orange-100 hover:border-orange-300 hover:shadow-md rounded-xl p-4 text-left transition-all"
                                            >
                                                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                                                    <div>
                                                        <p className="font-black text-slate-900">{conflict.name}</p>
                                                        <p className="text-sm text-slate-600 mt-1">
                                                            <span className="font-bold text-orange-700">{conflict.dayLabel}</span>
                                                            <span className="mx-2 text-slate-300">|</span>
                                                            {conflict.shiftText}
                                                            {conflict.position && <><span className="mx-2 text-slate-300">|</span>{conflict.position}</>}
                                                        </p>
                                                        {conflict.message && <p className="text-xs text-slate-500 mt-1">{conflict.message}</p>}
                                                    </div>
                                                    <div className="flex flex-wrap gap-2">
                                                        {conflict.reasons.map(reason => (
                                                            <span key={reason} className={`px-3 py-1 rounded-full border text-xs font-black uppercase ${reason === 'buk' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-orange-50 text-orange-700 border-orange-100'}`}>
                                                                {reason === 'estudia' ? 'Día libre estudio' : reason === 'buk' ? 'Fuera del plan BUK' : reason === 'disponibilidad' ? 'Disponibilidad sin verificar' : 'Cruce horario'}
                                                            </span>
                                                        ))}
                                                        <span className="px-3 py-1 rounded-full bg-blue-50 text-blue-700 border border-blue-100 text-xs font-black uppercase">
                                                            Ir al turno
                                                        </span>
                                                    </div>
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>

                            <div className="p-4 bg-white border-t flex justify-end">
                                <button
                                    onClick={() => setShowStudyConflictsModal(false)}
                                    className="px-5 py-2.5 border border-gray-300 rounded-xl text-sm font-bold text-gray-700 hover:bg-gray-50 transition-colors"
                                >
                                    Cerrar
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Modal para selección de turno */}
                {showTurnoModal && (
                    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                        <div className="bg-white rounded-2xl shadow-2xl p-6 w-full max-w-md">
                            <div className="flex justify-between items-center mb-6">
                                <h3 className="text-xl font-bold text-gray-800 flex items-center gap-2">
                                    <Download className="w-5 h-5" />
                                    Exportar PDF de Posiciones
                                </h3>
                                <button
                                    onClick={() => setShowTurnoModal(false)}
                                    className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
                                >
                                    <X className="w-5 h-5 text-gray-600" />
                                </button>
                            </div>

                            <div className="space-y-4 mb-6">
                                <label className="flex items-center gap-3 p-4 border-2 border-gray-200 rounded-lg cursor-pointer hover:border-purple-300 hover:bg-purple-50 transition-all">
                                    <input
                                        type="radio"
                                        value="mañana"
                                        checked={turnoPDF === 'mañana'}
                                        onChange={() => setTurnoPDF('mañana')}
                                        className="w-5 h-5 text-purple-600 focus:ring-2 focus:ring-purple-500"
                                    />
                                    <span className="font-medium text-gray-700">Turno Mañana</span>
                                </label>

                                <label className="flex items-center gap-3 p-4 border-2 border-gray-200 rounded-lg cursor-pointer hover:border-purple-300 hover:bg-purple-50 transition-all">
                                    <input
                                        type="radio"
                                        value="tarde"
                                        checked={turnoPDF === 'tarde'}
                                        onChange={() => setTurnoPDF('tarde')}
                                        className="w-5 h-5 text-purple-600 focus:ring-2 focus:ring-purple-500"
                                    />
                                    <span className="font-medium text-gray-700">Turno Tarde</span>
                                </label>

                                <label className="flex items-center gap-3 p-4 border-2 border-gray-200 rounded-lg cursor-pointer hover:border-purple-300 hover:bg-purple-50 transition-all">
                                    <input
                                        type="radio"
                                        value="ambos"
                                        checked={turnoPDF === 'ambos'}
                                        onChange={() => setTurnoPDF('ambos')}
                                        className="w-5 h-5 text-purple-600 focus:ring-2 focus:ring-purple-500"
                                    />
                                    <span className="font-medium text-gray-700">Todo el día</span>
                                </label>
                            </div>

                            <div className="flex justify-end gap-3">
                                <button
                                    className="px-5 py-2.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium transition-colors"
                                    onClick={() => setShowTurnoModal(false)}
                                >
                                    Cancelar
                                </button>
                                <button
                                    className="px-5 py-2.5 rounded-lg bg-gradient-to-r from-purple-500 to-purple-600 text-white font-medium shadow-md hover:shadow-lg transform hover:scale-105 transition-all duration-200 flex items-center gap-2"
                                    onClick={async () => {
                                        // Calcular fecha exacta
                                        let dateText = '';
                                        if (weekStartDate) {
                                            const dayIndex = weekdays.indexOf(selectedDay);
                                            if (dayIndex !== -1) {
                                                const [y, m, d] = weekStartDate.split('-').map(Number);
                                                const date = new Date(y, m - 1, d);
                                                date.setDate(date.getDate() + dayIndex);
                                                dateText = date.toLocaleDateString('es-ES', {
                                                    weekday: 'long',
                                                    year: 'numeric',
                                                    month: 'long',
                                                    day: 'numeric'
                                                });
                                                // Capitalizar primera letra
                                                dateText = dateText.charAt(0).toUpperCase() + dateText.slice(1);
                                            }
                                        }

                                        // Forzar el uso del estado más reciente
                                        const currentSchedule = schedules;
                                        await exportGroupedPositionsPDF(activeStaff, currentSchedule, selectedDay, dateText, turnoPDF, positions);
                                        setShowTurnoModal(false);
                                    }}
                                >
                                    <Download className="w-4 h-4" />
                                    Descargar
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Modal de Solicitudes Aprobadas */}
                {showApprovedRequestsModal && (
                    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4">
                        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden animate-fadeIn">
                            <div className="bg-gradient-to-r from-orange-500 to-orange-600 p-4 flex justify-between items-center text-white">
                                <h3 className="text-lg font-bold flex items-center gap-2">
                                    <ClipboardList className="w-5 h-5" />
                                    Solicitudes para esta Semana
                                </h3>
                                <button onClick={() => setShowApprovedRequestsModal(false)} className="p-1 hover:bg-white/20 rounded-lg transition-colors">
                                    <X className="w-5 h-5" />
                                </button>
                            </div>
                            <div className="p-6 max-h-[70vh] overflow-y-auto">
                                {approvedRequestsError ? (
                                    <div className="text-center py-10 text-red-600 bg-red-50 border border-red-200 rounded-xl">
                                        <AlertCircle className="w-10 h-10 mx-auto mb-2 opacity-50" />
                                        <p className="font-semibold">{approvedRequestsError}</p>
                                    </div>
                                ) : approvedRequests.length === 0 ? (
                                    <div className="text-center py-10 text-gray-400">
                                        <AlertCircle className="w-10 h-10 mx-auto mb-2 opacity-20" />
                                        <p>No hay solicitudes aprobadas para esta semana.</p>
                                    </div>
                                ) : (
                                    <div className="space-y-4">
                                        {approvedRequests.map(req => {
                                            const person = staff.find(s => s.id === req.staffId);
                                            return (
                                                <div key={req.id} className="border-2 border-gray-50 rounded-2xl p-4 hover:border-orange-100 transition-all flex items-start gap-4">
                                                    <div className="w-10 h-10 bg-orange-50 rounded-full flex items-center justify-center shrink-0">
                                                        <Users className="w-5 h-5 text-orange-600" />
                                                    </div>
                                                    <div className="flex-1">
                                                        <div className="flex justify-between items-start">
                                                            <div>
                                                                <p className="font-bold text-gray-800">{person ? `${person.name} ${person.lastName}` : 'Cargando...'}</p>
                                                                <p className="text-xs text-gray-500 capitalize">{weekdayLabels[req.date ? weekdays[new Date(req.date + 'T00:00:00').getDay() === 0 ? 6 : new Date(req.date + 'T00:00:00').getDay() - 1] : 'monday']} {req.date?.split('-').reverse().join('/')}</p>
                                                            </div>
                                                            <span className="text-[10px] font-bold bg-green-100 text-green-600 px-2 py-0.5 rounded-full uppercase">APROBADA</span>
                                                        </div>
                                                        <p className="text-xs text-blue-600 font-bold mt-1 uppercase">
                                                            {req.shiftType === 'apertura' && 'Apertura'}
                                                            {req.shiftType === 'medio' && 'Medio'}
                                                            {req.shiftType === 'cierre' && 'Cierre'}
                                                            {req.shiftType === 'rango' && `Rango Especial (${req.startTime} - ${req.endTime})`}
                                                        </p>
                                                        <div className="mt-2 bg-gray-50 p-3 rounded-xl">
                                                            <p className="text-xs text-gray-600 italic leading-relaxed font-medium">"{req.reason}"</p>
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                            <div className="p-4 bg-gray-50 border-t flex justify-end">
                                <button
                                    onClick={() => setShowApprovedRequestsModal(false)}
                                    className="px-6 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold text-gray-700 hover:bg-gray-100 transition-all shadow-sm"
                                >
                                    Cerrar
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Modal de Replicar Horario */}
                {showReplicateModal && (
                    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[9999] flex items-center justify-center p-4">
                        <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden animate-in fade-in zoom-in duration-300">
                            <div className="bg-gradient-to-r from-blue-600 to-indigo-600 p-4 flex justify-between items-center text-white">
                                <h3 className="text-lg font-bold flex items-center gap-2">
                                    <Copy className="w-5 h-5" />
                                    Replicar Horario (Semana Pasada)
                                </h3>
                                <button onClick={() => setShowReplicateModal(false)} className="p-1 hover:bg-white/20 rounded-lg transition-colors">
                                    <X className="w-5 h-5" />
                                </button>
                            </div>

                            <div className="p-6 grid grid-cols-1 md:grid-cols-2 gap-6 max-h-[70vh] overflow-y-auto">
                                {/* Colaboradores */}
                                <div>
                                    <div className="flex justify-between items-center mb-3">
                                        <h4 className="font-bold text-gray-700 flex items-center gap-2">
                                            <Users className="w-4 h-4 text-blue-500" />
                                            1. Colaboradores
                                        </h4>
                                        <button
                                            onClick={() => {
                                                if (replicateTargetStaff.length === filteredStaff.length) {
                                                    setReplicateTargetStaff([]);
                                                } else {
                                                    setReplicateTargetStaff(filteredStaff.map(p => p.id));
                                                }
                                            }}
                                            className="text-xs font-bold text-blue-600 hover:underline"
                                        >
                                            {replicateTargetStaff.length === filteredStaff.length ? 'Desmarcar todos' : 'Marcar todos'}
                                        </button>
                                    </div>
                                    <div className="space-y-2 border border-gray-100 rounded-xl p-3 bg-gray-50 max-h-[40vh] overflow-y-auto">
                                        {filteredStaff.map(person => (
                                            <label key={person.id} className="flex items-center gap-3 p-2 hover:bg-white rounded-lg cursor-pointer transition-colors border border-transparent hover:border-gray-200">
                                                <input
                                                    type="checkbox"
                                                    checked={replicateTargetStaff.includes(person.id)}
                                                    onChange={() => {
                                                        setReplicateTargetStaff(prev =>
                                                            prev.includes(person.id) ? prev.filter(id => id !== person.id) : [...prev, person.id]
                                                        );
                                                    }}
                                                    className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500"
                                                />
                                                <span className="text-sm font-medium text-gray-700">{person.name} {person.lastName}</span>
                                            </label>
                                        ))}
                                    </div>
                                </div>

                                {/* Días */}
                                <div>
                                    <h4 className="font-bold text-gray-700 mb-3 flex items-center gap-2">
                                        <Calendar className="w-4 h-4 text-purple-500" />
                                        2. Días de destino
                                    </h4>
                                    <div className="space-y-2 border border-gray-100 rounded-xl p-3 bg-gray-50">
                                        {weekdays.map(day => (
                                            <label
                                                key={day}
                                                className="flex items-center gap-3 p-2 rounded-lg cursor-pointer transition-colors border hover:bg-white border-transparent hover:border-gray-200"
                                            >
                                                <input
                                                    type="checkbox"
                                                    checked={replicateTargetDays.includes(day)}
                                                    onChange={() => {
                                                        setReplicateTargetDays(prev =>
                                                            prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day]
                                                        );
                                                    }}
                                                    className="w-4 h-4 text-purple-600 rounded border-gray-300 focus:ring-purple-500"
                                                />
                                                <span className="text-sm font-medium text-gray-700">
                                                    {weekdayLabels[day]}
                                                </span>
                                            </label>
                                        ))}
                                    </div>

                                    <div className="mt-6 p-4 bg-blue-50 rounded-xl border border-blue-100">
                                        <p className="text-xs text-blue-800 leading-relaxed">
                                            <span className="font-bold">Nota:</span> Se copiará el horario exacto de la <span className="font-bold">semana pasada</span> para los días y colaboradores seleccionados hacia la semana actual.
                                        </p>
                                    </div>
                                </div>
                            </div>

                            <div className="p-4 bg-gray-50 border-t flex justify-end gap-3">
                                <button
                                    onClick={() => setShowReplicateModal(false)}
                                    className="px-6 py-2 bg-white border border-gray-300 rounded-xl text-sm font-bold text-gray-700 hover:bg-gray-100 transition-all shadow-sm"
                                >
                                    Cancelar
                                </button>
                                <button
                                    onClick={handleReplicate}
                                    className="px-6 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-xl text-sm font-bold hover:shadow-lg transform hover:scale-105 transition-all"
                                >
                                    Confirmar Replicación
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
