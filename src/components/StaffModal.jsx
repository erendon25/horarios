// ✅ StaffModal.jsx
import { useRef, useState } from 'react';
import { supabase } from '../lib/supabase/client';
import { saveStaffFromModal } from '../services/staffProfileSave';
import { WORK_CATEGORIES, workCategory } from '../services/coverageInsights';
import { db } from '../supabase';
import { doc, setDoc } from '../lib/supabase/firestoreCompat';

function StaffModal({ staff = null, userData, onClose, onSaved }) {
  const [form, setForm] = useState({
    name: staff?.name || '',
    lastName: staff?.lastName || '',
    email: staff?.email || '',
    modality: staff ? (staff.modality ?? '') : 'Full-Time',
    dni: staff?.dni || '',
    gender: staff?.gender || '',
    joinDate: staff?.joinDate || '',
    sanitaryCardDate: staff?.sanitaryCardExpiry ?? staff?.sanitaryCardDate ?? '',
    cessationDate: staff?.cessationDate || '',
    isTrainee: staff?.isTrainee || false,
    trainingEndDate: staff?.trainingEndDate || '',
    modalityChangeDate: staff?.modalityChangeDate || '',
    nextModality: staff?.nextModality || '',
    position: staff?.position || 'COLABORADOR',
    sanitaryCardUnlock: staff?.sanitaryCardUnlock || false,
    workCategory: workCategory(staff),
  });
  const [loading, setLoading] = useState(false);
  const savedProfileId = useRef(staff?.id ?? null);
  const saving = useRef(false);

  function handleChange(e) {
    const { name, value } = e.target;
    setForm(prev => ({ ...prev, [name]: value }));
  }

  async function handleSave(e) {
    e.preventDefault();
    if (saving.current) return;
    if (!form.name || !form.lastName) return alert('Nombre y apellido son obligatorios');
    saving.current = true;
    setLoading(true);

    try {
      const savedId = await saveStaffFromModal(supabase, {
        form,
        staff,
        storeId: staff?.storeId || userData?.storeId,
        staffId: savedProfileId.current,
        onProfileSaved: id => { savedProfileId.current = id; },
      });

      // The category lives in the profile's extra data, saved the same way as
      // the schedule editor does, so both screens read the same value.
      if (form.workCategory !== workCategory(staff)) {
        try {
          await setDoc(doc(db, 'staff_profiles', savedId), { workCategory: form.workCategory }, { merge: true });
        } catch (categoryError) {
          throw new Error(`El perfil ya se guardó, pero no la categoría de trabajo: ${categoryError?.message || 'error desconocido'}. Puedes reintentar en este formulario.`);
        }
      }

      onSaved();
    } catch (err) {
      console.error('Error al guardar perfil:', err);
      alert(err?.message || 'No se pudo guardar el colaborador. Inténtalo de nuevo.');
    } finally {
      saving.current = false;
      setLoading(false);
    }
  }

  const inputCls = "w-full border border-gray-300 p-2 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-400 text-sm";
  const labelCls = "block text-sm font-medium text-gray-600 mb-1";

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center px-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg relative overflow-hidden">

        {/* Header */}
        <div className="bg-gradient-to-r from-blue-600 to-blue-700 px-6 py-4 flex items-center justify-between">
          <h2 className="text-xl font-bold text-white">
            {staff ? 'Editar' : 'Agregar'} Colaborador
          </h2>
          <button onClick={onClose} className="text-white hover:text-blue-200 text-2xl font-bold leading-none">&times;</button>
        </div>

        <form onSubmit={handleSave} className="p-6 space-y-4 max-h-[70dvh] overflow-y-auto">

          {/* Nombre + Apellido */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Nombre *</label>
              <input type="text" name="name" value={form.name} onChange={handleChange} className={inputCls} placeholder="Ej: Aydan" />
            </div>
            <div>
              <label className={labelCls}>Apellido *</label>
              <input type="text" name="lastName" value={form.lastName} onChange={handleChange} className={inputCls} placeholder="Ej: Cari Sanchez" />
            </div>
          </div>

          <div>
            <label className={labelCls}>Correo de acceso</label>
            <input
              type="email"
              name="email"
              value={form.email}
              onChange={handleChange}
              className={inputCls}
              placeholder="nombre@empresa.com"
            />
            <p className="text-xs text-gray-400 mt-1">
              Opcional. Si queda vacío, el colaborador elegirá su tienda y su nombre al registrarse; el DNI confirmará su identidad.
            </p>
          </div>

          {/* DNI + Sexo */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>DNI</label>
              <input type="text" name="dni" value={form.dni} onChange={handleChange} className={inputCls} placeholder="Ej: 73221235" maxLength={15} />
            </div>
            <div>
              <label className={labelCls}>Sexo</label>
              <select name="gender" value={form.gender} onChange={handleChange} className={inputCls}>
                <option value="">— Seleccionar —</option>
                <option value="MASCULINO">MASCULINO</option>
                <option value="FEMENINO">FEMENINO</option>
              </select>
            </div>
          </div>

          {/* Modalidad + Fecha de ingreso */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Modalidad Actual</label>
              <select name="modality" value={form.modality} onChange={handleChange} className={inputCls}>
                <option value="">— Seleccionar —</option>
                <option>Full-Time</option>
                <option>Part-Time</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Fecha de Ingreso</label>
              <input type="date" name="joinDate" value={form.joinDate} onChange={handleChange} className={inputCls} />
            </div>
          </div>

          {/* Programar cambio de modalidad */}
          <div className="p-3 bg-blue-50 border border-blue-100 rounded-xl space-y-3">
            <p className="text-xs font-bold text-blue-800 uppercase tracking-wider flex items-center gap-1">
              <span className="text-lg">⚡</span> Programar cambio de modalidad
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[10px] font-bold text-blue-600 uppercase mb-1">Nueva Modalidad</label>
                <select name="nextModality" value={form.nextModality} onChange={handleChange} className={inputCls}>
                  <option value="">— Ninguno —</option>
                  <option>Full-Time</option>
                  <option>Part-Time</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-bold text-blue-600 uppercase mb-1">A partir del día</label>
                <input type="date" name="modalityChangeDate" value={form.modalityChangeDate} onChange={handleChange} className={inputCls} />
              </div>
            </div>
            {form.modalityChangeDate && form.nextModality && (
              <p className="text-[10px] text-blue-500 font-medium">
                INFO: El sistema usará {form.nextModality} para este colaborador a partir del{' '}
                {new Date(form.modalityChangeDate + 'T00:00:00').toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' })} inclusive.
              </p>
            )}
          </div>

          {/* Cargo / Posición */}
          <div>
            <label className={labelCls}>Cargo / Posición</label>
            <select name="position" value={form.position} onChange={handleChange} className={inputCls}>
              <option value="COLABORADOR">COLABORADOR</option>
              <option value="ENTRENADOR">ENTRENADOR / TRAINER</option>
              <option value="ASISTENTE">ASISTENTE</option>
              <option value="GERENTE">GERENTE</option>
            </select>
          </div>

          <div>
            <label htmlFor="staff-work-category" className={labelCls}>Categoría de trabajo</label>
            <select id="staff-work-category" name="workCategory" value={form.workCategory} onChange={handleChange} className={inputCls}>
              <option value="">Sin categorizar</option>
              {Object.entries(WORK_CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <p className="text-xs text-gray-400 mt-1">
              Define en qué áreas del mapa de cobertura puede trabajar. Multifuncional habilita Producción y Servicio.
            </p>
          </div>

          <div>
            <label className={labelCls}>Fecha de vencimiento del carnet sanitario</label>
            <input type="date" name="sanitaryCardDate" value={form.sanitaryCardDate} onChange={handleChange} className={inputCls} />
          </div>

          {/* Desbloqueo manual de carnet sanitario */}
          <div
            onClick={() => setForm(prev => ({ ...prev, sanitaryCardUnlock: !prev.sanitaryCardUnlock }))}
            className={`flex items-center gap-3 p-3 rounded-xl border-2 cursor-pointer transition-all select-none ${form.sanitaryCardUnlock
              ? 'border-green-400 bg-green-50'
              : 'border-gray-200 bg-gray-50 hover:border-gray-300'
              }`}
          >
            <div className={`w-10 h-6 rounded-full relative transition-colors ${form.sanitaryCardUnlock ? 'bg-green-500' : 'bg-gray-300'}`}>
              <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${form.sanitaryCardUnlock ? 'left-5' : 'left-1'}`} />
            </div>
            <div>
              <p className={`text-sm font-semibold ${form.sanitaryCardUnlock ? 'text-green-700' : 'text-gray-600'}`}>
                🔓 Desbloquear ingreso de disponibilidad
              </p>
              <p className="text-xs text-gray-400 mt-0.5">Permite ingresar disponibilidad aunque el carnet esté vencido</p>
            </div>
          </div>

          {/* Fecha de cese — solo si NO es trainee */}
          {!form.isTrainee && (
            <div>
              <label className="block text-sm font-medium text-red-600 mb-1">
                Fecha de Cese <span className="font-normal text-gray-400">(dejar vacío si está activo)</span>
              </label>
              <input
                type="date"
                name="cessationDate"
                value={form.cessationDate}
                onChange={handleChange}
                className="w-full border border-red-300 p-2 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-400 text-sm"
              />
              {form.cessationDate && (
                <p className="text-xs text-gray-500 mt-1">
                  ⚠️ Dejará de contarse a partir del{' '}
                  {new Date(form.cessationDate + 'T00:00:00').toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' })}.
                </p>
              )}
            </div>
          )}

          {/* Trainee toggle */}
          <div
            onClick={() => setForm(prev => ({ ...prev, isTrainee: !prev.isTrainee, cessationDate: '', trainingEndDate: '' }))}
            className={`flex items-center gap-3 p-3 rounded-xl border-2 cursor-pointer transition-all select-none ${form.isTrainee
              ? 'border-orange-400 bg-orange-50'
              : 'border-gray-200 bg-gray-50 hover:border-gray-300'
              }`}
          >
            <div className={`w-10 h-6 rounded-full relative transition-colors ${form.isTrainee ? 'bg-orange-500' : 'bg-gray-300'}`}>
              <div className={`absolute top-1 w-4 h-4 bg-white rounded-full shadow transition-all ${form.isTrainee ? 'left-5' : 'left-1'}`} />
            </div>
            <div>
              <p className={`text-sm font-semibold ${form.isTrainee ? 'text-orange-700' : 'text-gray-600'}`}>
                🎓 Colaborador de Entrenamiento
              </p>
              <p className="text-xs text-gray-400 mt-0.5">No cuenta en los totales de plantilla</p>
            </div>
          </div>

          {/* Fecha de fin de entrenamiento — solo si es trainee */}
          {form.isTrainee && (
            <div>
              <label className="block text-sm font-medium text-orange-600 mb-1">
                Fecha de Fin de Entrenamiento <span className="font-normal text-gray-400">(dejar vacío si no se sabe aún)</span>
              </label>
              <input
                type="date"
                name="trainingEndDate"
                value={form.trainingEndDate}
                onChange={handleChange}
                className="w-full border border-orange-300 p-2 rounded-lg focus:outline-none focus:ring-2 focus:ring-orange-400 text-sm"
              />
              {form.trainingEndDate && (
                <p className="text-xs text-orange-500 mt-1">
                  🎓 Dejará de aparecer en el sistema a partir del{' '}
                  {new Date(form.trainingEndDate + 'T00:00:00').toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' })}.
                </p>
              )}
            </div>
          )}

          {/* Botones */}
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-lg text-sm font-medium transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-6 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-sm font-semibold disabled:opacity-50 transition-colors"
            >
              {loading ? 'Guardando...' : 'Guardar'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default StaffModal;
