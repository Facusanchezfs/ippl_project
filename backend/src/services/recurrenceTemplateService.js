'use strict';

const { Op } = require('sequelize');
const { Appointment } = require('../../models');
const { normalizeYmd, normalizeHHMM } = require('./recurrencePlanner');

/**
 * Devuelve la plantilla (ancla + horario) de una recurrencia.
 *
 * Fuente principal: las columnas `anchorDate/startTime/endTime` de RecurringAppointments.
 * Si una recurrencia vieja todavía no las tiene, se elige UNA fila con el mismo criterio
 * que la migración 20261202120000 (los tres campos salen de esa misma fila):
 *   1. primera cita `scheduled` activa con fecha >= hoy;
 *   2. última cita `completed` activa;
 *   3. la cita base (solo como último recurso, para recurrencias sin historial).
 *
 * @returns {Promise<{anchorDate:string,startTime:string,endTime:string,source:string}|null>}
 */
async function resolveRecurrenceTemplate(recurrence, { today, transaction } = {}) {
  const fromColumns = {
    anchorDate: normalizeYmd(recurrence.anchorDate),
    startTime: normalizeHHMM(recurrence.startTime),
    endTime: normalizeHHMM(recurrence.endTime),
  };
  if (fromColumns.anchorDate && fromColumns.startTime && fromColumns.endTime) {
    return { ...fromColumns, source: 'recurrence' };
  }

  const attributes = ['id', 'date', 'startTime', 'endTime'];

  const firstFuture = await Appointment.findOne({
    where: {
      recurringAppointmentId: recurrence.id,
      active: true,
      status: 'scheduled',
      date: { [Op.gte]: today },
    },
    order: [['date', 'ASC'], ['startTime', 'ASC'], ['id', 'ASC']],
    attributes,
    transaction,
  });

  const lastCompleted = firstFuture
    ? null
    : await Appointment.findOne({
        where: { recurringAppointmentId: recurrence.id, active: true, status: 'completed' },
        order: [['date', 'DESC'], ['startTime', 'DESC'], ['id', 'DESC']],
        attributes,
        transaction,
      });

  const base =
    firstFuture || lastCompleted || !recurrence.baseAppointmentId
      ? null
      : await Appointment.findByPk(recurrence.baseAppointmentId, { attributes, transaction });

  const row = firstFuture || lastCompleted || base;
  if (!row) return null;

  const source = firstFuture ? 'first_future_scheduled' : lastCompleted ? 'last_completed' : 'base';
  const template = {
    anchorDate: normalizeYmd(row.date),
    startTime: normalizeHHMM(row.startTime),
    endTime: normalizeHHMM(row.endTime),
    source,
  };
  if (!template.anchorDate || !template.startTime || !template.endTime) return null;
  return template;
}

/**
 * Último costo conocido de la serie (para nuevas citas cuando el paciente no tiene
 * `sessionCost`). Toma la cita más reciente de la recurrencia con costo cargado.
 */
async function resolveLastKnownSessionCost(recurrenceId, { transaction } = {}) {
  const row = await Appointment.findOne({
    where: { recurringAppointmentId: recurrenceId, sessionCost: { [Op.ne]: null } },
    order: [['date', 'DESC'], ['startTime', 'DESC'], ['id', 'DESC']],
    attributes: ['sessionCost', 'type'],
    transaction,
  });
  return row ? { sessionCost: row.sessionCost, type: row.type } : { sessionCost: null, type: null };
}

module.exports = {
  resolveRecurrenceTemplate,
  resolveLastKnownSessionCost,
};
