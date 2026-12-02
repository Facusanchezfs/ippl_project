'use strict';

const { Op } = require('sequelize');
const {
  Appointment,
  AppointmentCancellationRequest,
  RecurringAppointment,
  Patient,
} = require('../../models');
const { computeEndTimeFromStartAndDuration } = require('../utils/timeRangeUtils');
const { getArgentinaCivilDateString, getArgentinaTimeHHMM } = require('../utils/civilDateUtils');
const {
  getFrequencyRule,
  addDays,
  normalizeYmd,
  normalizeHHMM,
  slotKey,
  slotDateAt,
  isLiveSession,
  findSamePeriodConflict,
  suggestNextDateAfterConflict,
  assignFuturesToSlots,
} = require('./recurrencePlanner');
const { resolveRecurrenceTemplate } = require('./recurrenceTemplateService');

const MSG_INACTIVE_PATIENT_NO_RECURRING =
  'No se puede gestionar la agenda recurrente mientras el paciente está inactivo. Activa al paciente primero.';

const SAME_PERIOD_SESSION = 'SAME_PERIOD_SESSION';

class ScheduleApplyError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} message mensaje para el usuario
   * @param {object|null} [details] datos estructurados para el frontend (p. ej. { code })
   */
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function toMinutes(hhmm) {
  const [h, m] = String(hhmm || '').split(':').map((x) => parseInt(x, 10));
  return (isNaN(h) ? 0 : h) * 60 + (isNaN(m) ? 0 : m);
}

function formatDateEs(ymd) {
  const [y, m, d] = String(ymd).split('-');
  return `${d}/${m}/${y}`;
}

/**
 * Aplica una edición de agenda recurrente (ADMIN) dentro de una transacción ya abierta.
 * No hace commit ni rollback.
 *
 * Comportamiento:
 * - La recurrencia pasa a tener como plantilla `nextDate` + `startTime`/`endTime` (+ frecuencia).
 * - Las citas futuras `scheduled` de la recurrencia se MUEVEN a la nueva serie
 *   (fecha/horario/costo). Nunca se cancelan: así no quedan filas muertas bloqueando
 *   slots del índice único (causa de la cascada de dic-2026).
 * - Filas muertas futuras (canceladas/inactivas, sin pago ni solicitud de cancelación) que
 *   estén justo en un slot destino se eliminan; las que no se pueden tocar se respetan
 *   como slot salteado.
 * - Si no hay citas futuras, se crea una nueva en `nextDate` (la cita base no se toca).
 * - Si `nextDate` cae en el mismo período que una sesión ya existente de la recurrencia
 *   (completada o que no se mueve), se rechaza con 409 SAME_PERIOD_SESSION salvo
 *   `allowSamePeriod: true`.
 *
 * @param {object} opts
 * @param {import('sequelize').Transaction} opts.transaction
 * @param {string|number} opts.recurrenceId
 * @param {string} [opts.frequency] si se omite se conserva la actual
 * @param {string} opts.nextDate YYYY-MM-DD
 * @param {string} opts.startTime HH:mm
 * @param {30|60} opts.duration
 * @param {number} opts.sessionCost
 * @param {boolean} [opts.allowSamePeriod=false]
 * @param {boolean} [opts.syncPatient=true] reflejar frecuencia y costo en Patients
 * @returns {Promise<object>} metadatos para auditoría
 */
async function applyAdminRecurringScheduleUpdate({
  transaction: t,
  recurrenceId,
  frequency,
  nextDate,
  startTime,
  duration,
  sessionCost,
  allowSamePeriod = false,
  syncPatient = true,
}) {
  const todayStr = getArgentinaCivilDateString();
  const nowTime = getArgentinaTimeHHMM();

  if (!nextDate || nextDate < todayStr) {
    throw new ScheduleApplyError(400, 'nextDate no puede estar en el pasado');
  }
  if (duration !== 30 && duration !== 60) {
    throw new ScheduleApplyError(400, 'duration debe ser 30 o 60');
  }
  if (Number(sessionCost) < 0) {
    throw new ScheduleApplyError(400, 'sessionCost debe ser mayor o igual a 0');
  }

  const recurrence = await RecurringAppointment.findOne({
    where: { id: recurrenceId },
    transaction: t,
    lock: t.LOCK.UPDATE,
  });
  if (!recurrence) {
    throw new ScheduleApplyError(404, 'Configuración de recurrencia no encontrada');
  }
  if (!recurrence.active) {
    throw new ScheduleApplyError(
      400,
      'La recurrencia está inactiva. Creá una agenda nueva para el paciente.'
    );
  }

  const patient = await Patient.findByPk(recurrence.patientId, {
    transaction: t,
    lock: t.LOCK.UPDATE,
  });
  if (!patient || !patient.active) {
    throw new ScheduleApplyError(404, 'Paciente no encontrado');
  }
  if (patient.status === 'inactive') {
    throw new ScheduleApplyError(400, MSG_INACTIVE_PATIENT_NO_RECURRING);
  }

  const newFrequency = frequency || recurrence.frequency;
  let rule;
  try {
    rule = getFrequencyRule(newFrequency);
  } catch {
    throw new ScheduleApplyError(400, `Frecuencia no válida: ${newFrequency}`);
  }

  let endTime;
  try {
    ({ endTime } = computeEndTimeFromStartAndDuration(startTime, duration));
  } catch (err) {
    throw new ScheduleApplyError(400, err.message || 'endTime inválido para la duración indicada');
  }
  const newStart = normalizeHHMM(startTime);

  const oldTemplate = await resolveRecurrenceTemplate(recurrence, {
    today: todayStr,
    transaction: t,
  });
  const oldFrequency = recurrence.frequency;

  // Filas de la recurrencia relevantes: desde antes de hoy (ventana de "mismo período")
  // en adelante.
  const rows = await Appointment.findAll({
    where: {
      recurringAppointmentId: recurrence.id,
      date: { [Op.gte]: addDays(todayStr, -(rule.samePeriodWindowDays + 1)) },
    },
    attributes: [
      'id',
      'date',
      'startTime',
      'endTime',
      'status',
      'active',
      'attended',
      'paymentAmount',
      'sessionCost',
    ],
    order: [['date', 'ASC'], ['startTime', 'ASC']],
    transaction: t,
    lock: t.LOCK.UPDATE,
  });

  const isUpcomingScheduled = (r) => {
    const d = normalizeYmd(r.date);
    return (
      Boolean(r.active) &&
      r.status === 'scheduled' &&
      (d > todayStr || (d === todayStr && normalizeHHMM(r.startTime) >= nowTime))
    );
  };
  const futures = rows.filter(isUpcomingScheduled);
  const futureIds = new Set(futures.map((r) => String(r.id)));

  // 1) Control de "dos sesiones en el mismo período".
  if (!allowSamePeriod) {
    const conflict = findSamePeriodConflict({
      frequency: newFrequency,
      nextDate,
      rows: rows.map((r) => ({
        id: r.id,
        date: r.date,
        startTime: r.startTime,
        status: r.status,
        active: r.active,
      })),
      excludeIds: [...futureIds],
    });
    if (conflict) {
      const conflictDate = normalizeYmd(conflict.date);
      const suggestedNextDate = suggestNextDateAfterConflict({
        frequency: newFrequency,
        nextDate,
        conflictDate,
      });
      throw new ScheduleApplyError(
        409,
        `El paciente ya tiene una sesión el ${formatDateEs(conflictDate)} (${conflict.status === 'completed' ? 'realizada' : 'agendada'}) en el mismo período que ${formatDateEs(nextDate)}.`,
        {
          code: SAME_PERIOD_SESSION,
          conflictAppointmentId: conflict.id,
          conflictDate,
          conflictStartTime: normalizeHHMM(conflict.startTime),
          conflictStatus: conflict.status,
          requestedNextDate: nextDate,
          suggestedNextDate,
        }
      );
    }
  }

  // 2) Superposición con otras citas del profesional en nextDate (incluye citas sueltas).
  const sameDay = await Appointment.findAll({
    where: {
      active: true,
      professionalId: recurrence.professionalId,
      date: nextDate,
      status: 'scheduled',
      [Op.or]: [
        { recurringAppointmentId: null },
        { recurringAppointmentId: { [Op.ne]: recurrence.id } },
      ],
    },
    attributes: ['id', 'startTime', 'endTime'],
    transaction: t,
    lock: t.LOCK.UPDATE,
  });
  const ns = toMinutes(newStart);
  const ne = toMinutes(endTime);
  if (sameDay.some((a) => ns < toMinutes(a.endTime) && toMinutes(a.startTime) < ne)) {
    throw new ScheduleApplyError(409, 'El horario seleccionado no está disponible');
  }

  // 3) Filas que no se mueven: ¿se pueden eliminar si ocupan un slot destino?
  const others = rows.filter((r) => !futureIds.has(String(r.id)));
  const otherIds = others.map((r) => r.id);
  const referenced = new Set(
    otherIds.length === 0
      ? []
      : (
          await AppointmentCancellationRequest.findAll({
            where: { appointmentId: { [Op.in]: otherIds } },
            attributes: ['appointmentId'],
            transaction: t,
          })
        ).map((r) => String(r.appointmentId))
  );
  const isRemovableDeadRow = (r) =>
    !isLiveSession({ status: r.status, active: Boolean(r.active) }) &&
    normalizeYmd(r.date) >= todayStr &&
    r.attended == null &&
    !(Number(r.paymentAmount) > 0) &&
    !referenced.has(String(r.id)) &&
    String(r.id) !== String(recurrence.baseAppointmentId);

  const othersByKey = new Map(
    others.map((r) => [slotKey(normalizeYmd(r.date), normalizeHHMM(r.startTime)), r])
  );
  const blockedKeys = new Set(
    others
      .filter((r) => !isRemovableDeadRow(r))
      .map((r) => slotKey(normalizeYmd(r.date), normalizeHHMM(r.startTime)))
  );

  const freeSlotAt = async (date) => {
    const key = slotKey(date, newStart);
    const dead = othersByKey.get(key);
    if (dead && isRemovableDeadRow(dead)) {
      await Appointment.destroy({ where: { id: dead.id }, transaction: t });
      othersByKey.delete(key);
      return 1;
    }
    return 0;
  };

  let removedDeadRows = 0;
  let movedCount = 0;
  let createdAppointmentId = null;
  const cost = sessionCost != null ? Number(sessionCost) : null;

  if (futures.length > 0) {
    // 4a) Mover las citas futuras a la nueva serie.
    const assignments = assignFuturesToSlots({
      frequency: newFrequency,
      nextDate,
      startTime: newStart,
      futures: futures.map((r) => ({ id: r.id, date: r.date, startTime: r.startTime, ref: r })),
      blockedKeys,
    });
    for (const { row, date } of assignments) {
      removedDeadRows += await freeSlotAt(date);
      await row.ref.update(
        { date, startTime: newStart, endTime, sessionCost: cost },
        { transaction: t }
      );
      movedCount++;
    }
  } else {
    // 4b) Sin citas futuras: crear la primera de la nueva serie (la base no se toca).
    let target = null;
    for (let k = 0; k < 52 && !target; k++) {
      const d = slotDateAt(nextDate, newFrequency, k);
      if (!blockedKeys.has(slotKey(d, newStart))) target = d;
    }
    if (!target) {
      throw new ScheduleApplyError(409, 'No hay un horario libre en la nueva serie');
    }
    removedDeadRows += await freeSlotAt(target);
    const created = await Appointment.create(
      {
        patientId: patient.id,
        patientName: patient.name,
        professionalId: recurrence.professionalId,
        professionalName: patient.professionalName || null,
        date: target,
        startTime: newStart,
        endTime,
        type: 'regular',
        status: 'scheduled',
        notes: null,
        audioNote: null,
        sessionCost: cost,
        attended: null,
        paymentAmount: null,
        remainingBalance: cost,
        recurringAppointmentId: recurrence.id,
        active: true,
      },
      { transaction: t }
    );
    createdAppointmentId = created.id;
  }

  // 5) La recurrencia pasa a tener la nueva plantilla.
  await recurrence.update(
    { frequency: newFrequency, anchorDate: nextDate, startTime: newStart, endTime },
    { transaction: t }
  );

  // 6) Reflejar en el paciente.
  if (syncPatient) {
    const patientUpdates = {};
    if (patient.sessionFrequency !== newFrequency) {
      patientUpdates.sessionFrequency = newFrequency;
    }
    const existingCost = patient.sessionCost != null ? Number(patient.sessionCost) : null;
    if (cost !== null && cost !== existingCost) {
      patientUpdates.sessionCost = cost;
    }
    if (Object.keys(patientUpdates).length > 0) {
      await patient.update(patientUpdates, { transaction: t });
    }
  }

  const oldStart = oldTemplate?.startTime ?? null;
  const oldEnd = oldTemplate?.endTime ?? null;
  return {
    recurrence,
    patientId: recurrence.patientId,
    endTime,
    oldFrequency,
    oldDate: oldTemplate?.anchorDate ?? null,
    oldStart,
    oldEnd,
    oldCost: futures[0]?.sessionCost ?? patient.sessionCost ?? null,
    oldDurationMinutes: oldStart && oldEnd ? toMinutes(oldEnd) - toMinutes(oldStart) : null,
    movedCount,
    removedDeadRows,
    createdAppointmentId,
  };
}

module.exports = {
  applyAdminRecurringScheduleUpdate,
  ScheduleApplyError,
  MSG_INACTIVE_PATIENT_NO_RECURRING,
  SAME_PERIOD_SESSION,
};
