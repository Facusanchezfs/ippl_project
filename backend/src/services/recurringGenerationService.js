'use strict';

const { Op } = require('sequelize');
const {
  RecurringAppointment,
  Appointment,
  Patient,
  User,
  VacationRequest,
  sequelize,
} = require('../../models');
const logger = require('../utils/logger');
const { getArgentinaCivilDateString, getArgentinaTimeHHMM } = require('../utils/civilDateUtils');
const {
  DEFAULT_TARGET_FUTURE_COUNT,
  DEFAULT_MAX_SLOTS,
  getFrequencyRule,
  addDays,
  planRecurrenceSlots,
} = require('./recurrencePlanner');
const {
  resolveRecurrenceTemplate,
  resolveLastKnownSessionCost,
} = require('./recurrenceTemplateService');

/** Normaliza DATEONLY / string / Date a YYYY-MM-DD */
function toYmd(dateVal) {
  if (dateVal == null) return '';
  if (typeof dateVal === 'string') {
    return dateVal.length >= 10 ? dateVal.slice(0, 10) : dateVal;
  }
  if (dateVal instanceof Date) {
    const y = dateVal.getFullYear();
    const m = String(dateVal.getMonth() + 1).padStart(2, '0');
    const d = String(dateVal.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(dateVal).slice(0, 10);
}

/**
 * Calcula la próxima fecha basada en la frecuencia de recurrencia.
 * Se mantiene por compatibilidad con otros módulos; el generador usa `recurrencePlanner`.
 * @param {Date|string} lastDate
 * @param {string} frequency 'weekly' | 'biweekly' | 'monthly' | 'twice_weekly'
 * @returns {string} YYYY-MM-DD
 */
function calculateNextDate(lastDate, frequency) {
  const ymd = toYmd(lastDate);
  const [year, month, day] = ymd.split('-').map(Number);
  const nextDate = new Date(year, month - 1, day);

  switch (frequency) {
    case 'weekly':
    case 'twice_weekly':
      nextDate.setDate(nextDate.getDate() + 7);
      break;
    case 'biweekly':
      nextDate.setDate(nextDate.getDate() + 14);
      break;
    case 'monthly':
      nextDate.setMonth(nextDate.getMonth() + 1);
      break;
    default:
      throw new Error(`Frecuencia no válida: ${frequency}`);
  }

  const y = nextDate.getFullYear();
  const m = String(nextDate.getMonth() + 1).padStart(2, '0');
  const d = String(nextDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Genera las citas que faltan para que cada recurrencia activa tenga sesión en sus
 * próximos `targetFutureCount` slots.
 *
 * Reglas (ver recurrencePlanner):
 * - Las fechas salen de la plantilla de la recurrencia (anchorDate ± k·intervalo, startTime/endTime).
 *   La cita base NO se usa como plantilla.
 * - Una fila existente en la clave exacta (fecha, hora), con cualquier status/active, decide el slot:
 *   nunca se intenta re-insertar (no más choques con el índice único).
 * - El generador nunca cancela citas.
 *
 * @param {object} [options]
 * @param {boolean} [options.dryRun=false] no escribe nada; devuelve el plan por recurrencia
 * @param {number} [options.targetFutureCount=2]
 * @param {number} [options.maxSlotsPerRecurrence=12] (alias legado: maxAttemptsPerRecurrence)
 * @param {Date} [options.now] reloj inyectable (tests / ensayos)
 */
async function generateRecurringAppointments(options = {}) {
  const dryRun = options.dryRun === true;
  const targetFutureCount = Math.max(
    1,
    Number.parseInt(options.targetFutureCount ?? DEFAULT_TARGET_FUTURE_COUNT, 10) ||
      DEFAULT_TARGET_FUTURE_COUNT
  );
  const maxSlots = Math.max(
    targetFutureCount,
    Number.parseInt(
      options.maxSlotsPerRecurrence ?? options.maxAttemptsPerRecurrence ?? DEFAULT_MAX_SLOTS,
      10
    ) || DEFAULT_MAX_SLOTS
  );
  const now = options.now instanceof Date ? options.now : new Date();
  const today = getArgentinaCivilDateString(now);
  const nowTime = getArgentinaTimeHHMM(now);

  try {
    const vacations = await VacationRequest.findAll({
      where: { status: 'approved', endDate: { [Op.gte]: today } },
      attributes: ['professionalId', 'startDate', 'endDate'],
    });
    const vacationsByProfessional = new Map();
    for (const v of vacations) {
      const key = String(v.professionalId);
      if (!vacationsByProfessional.has(key)) vacationsByProfessional.set(key, []);
      vacationsByProfessional.get(key).push({ startDate: v.startDate, endDate: v.endDate });
    }

    const recurrences = await RecurringAppointment.findAll({ where: { active: true } });

    logger.info(
      `[RecurringGeneration] ${dryRun ? '[DRY-RUN] ' : ''}Procesando ${recurrences.length} recurrencias activas (hoy=${today} ${nowTime})`
    );

    let createdCount = 0;
    let skippedCount = 0;
    let errorCount = 0;
    const plans = [];

    for (const recurrence of recurrences) {
      try {
        const patient = await Patient.findByPk(recurrence.patientId, {
          attributes: ['id', 'name', 'active', 'status', 'sessionCost'],
        });
        if (!patient || patient.active === false || patient.status === 'inactive') {
          skippedCount++;
          continue;
        }

        const professional = await User.findByPk(recurrence.professionalId, {
          attributes: ['id', 'name'],
        });
        const professionalVacations =
          vacationsByProfessional.get(String(recurrence.professionalId)) || [];

        const work = async (t) => {
          const rec = t
            ? await RecurringAppointment.findByPk(recurrence.id, {
                transaction: t,
                lock: t.LOCK.UPDATE,
              })
            : recurrence;
          if (!rec || !rec.active) return { kind: 'skip_inactive_recurrence' };

          const template = await resolveRecurrenceTemplate(rec, { today, transaction: t });
          if (!template) return { kind: 'error_no_template' };

          if (template.source !== 'recurrence') {
            logger.warn(
              `[RecurringGeneration] Recurrencia ${rec.id} sin plantilla; se usa ${template.source} (${template.anchorDate} ${template.startTime})`
            );
            if (!dryRun) {
              await rec.update(
                {
                  anchorDate: template.anchorDate,
                  startTime: template.startTime,
                  endTime: template.endTime,
                },
                { transaction: t }
              );
            }
          }

          const { coverWindowDays } = getFrequencyRule(rec.frequency);
          const existingRows = await Appointment.findAll({
            where: {
              recurringAppointmentId: rec.id,
              date: { [Op.gte]: addDays(today, -(coverWindowDays + 1)) },
            },
            attributes: ['id', 'date', 'startTime', 'status', 'active'],
            transaction: t,
          });

          const plan = planRecurrenceSlots({
            frequency: rec.frequency,
            anchorDate: template.anchorDate,
            startTime: template.startTime,
            endTime: template.endTime,
            existingRows,
            vacations: professionalVacations,
            today,
            nowTime,
            targetFutureCount,
            maxSlots,
          });

          if (dryRun) {
            return { kind: 'planned', plan, template };
          }

          if (plan.toCreate.length === 0) return { kind: 'ok', created: 0 };

          const last = await resolveLastKnownSessionCost(rec.id, { transaction: t });
          const sessionCost = patient.sessionCost ?? last.sessionCost;

          let created = 0;
          for (const slot of plan.toCreate) {
            try {
              const appt = await Appointment.create(
                {
                  patientId: rec.patientId,
                  patientName: patient.name || 'Paciente no encontrado',
                  professionalId: rec.professionalId,
                  professionalName: professional?.name || 'Profesional no encontrado',
                  date: slot.date,
                  startTime: slot.startTime,
                  endTime: slot.endTime,
                  type: last.type || 'regular',
                  status: 'scheduled',
                  notes: null,
                  audioNote: null,
                  sessionCost,
                  attended: null,
                  paymentAmount: null,
                  remainingBalance: sessionCost,
                  recurringAppointmentId: rec.id,
                  active: true,
                },
                { transaction: t }
              );
              created++;
              logger.info(
                `[RecurringGeneration] Creada cita id=${appt.id} recurrencia=${rec.id} paciente=${rec.patientId} ${slot.date} ${slot.startTime}`
              );
            } catch (error) {
              if (error?.name === 'SequelizeUniqueConstraintError') {
                // No debería ocurrir: el planificador ya mira la clave exacta.
                logger.error(
                  `[RecurringGeneration] Choque inesperado con índice único recurrencia=${rec.id} ${slot.date} ${slot.startTime}`
                );
                continue;
              }
              throw error;
            }
          }
          return { kind: 'ok', created };
        };

        const outcome = dryRun ? await work(null) : await sequelize.transaction(work);

        if (outcome.kind === 'skip_inactive_recurrence') {
          skippedCount++;
        } else if (outcome.kind === 'error_no_template') {
          errorCount++;
          logger.warn(
            `[RecurringGeneration] Recurrencia ${recurrence.id} sin plantilla ni citas de referencia`
          );
        } else if (outcome.kind === 'planned') {
          createdCount += outcome.plan.toCreate.length;
          plans.push({
            recurrenceId: recurrence.id,
            patientId: recurrence.patientId,
            patientName: patient.name,
            professionalId: recurrence.professionalId,
            professionalName: professional?.name || null,
            frequency: recurrence.frequency,
            anchorDate: outcome.template.anchorDate,
            startTime: outcome.template.startTime,
            endTime: outcome.template.endTime,
            anchorSource: outcome.template.source,
            toCreate: outcome.plan.toCreate,
            decisions: outcome.plan.decisions,
          });
        } else {
          createdCount += outcome.created;
        }
      } catch (error) {
        errorCount++;
        logger.error(`[RecurringGeneration] Error procesando recurrencia ${recurrence.id}:`, error);
      }
    }

    logger.info(
      `[RecurringGeneration] ${dryRun ? '[DRY-RUN] ' : ''}Proceso completado. ${dryRun ? 'A crear' : 'Creadas'}: ${createdCount}, Saltadas: ${skippedCount}, Errores: ${errorCount}`
    );

    const result = {
      total: recurrences.length,
      created: createdCount,
      skipped: skippedCount,
      errors: errorCount,
    };
    if (dryRun) result.plans = plans;
    return result;
  } catch (error) {
    logger.error('[RecurringGeneration] Error crítico en el servicio:', error);
    throw error;
  }
}

module.exports = {
  generateRecurringAppointments,
  calculateNextDate,
  toYmd,
};
