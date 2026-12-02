'use strict';

/**
 * Agrega a RecurringAppointments la plantilla explícita de la serie:
 *   - anchorDate: una fecha cualquiera de la serie (las demás son anchor ± k·intervalo)
 *   - startTime / endTime: horario de la serie (HH:MM)
 *
 * Hasta ahora el generador usaba `baseAppointment` (fecha + horario de la primera cita,
 * que nunca se actualiza) como plantilla cuando una recurrencia se quedaba sin citas
 * futuras. Eso re-anclaba la serie al día/horario original (p. ej. viernes 07/08).
 *
 * Backfill: los tres campos salen SIEMPRE de la misma fila elegida, en este orden:
 *   1. la primera cita `scheduled` activa con fecha >= hoy (AR) de la recurrencia;
 *   2. si no hay, la última cita `completed` activa;
 *   3. si no hay, la cita base.
 */

const { getArgentinaCivilDateString } = require('../src/utils/civilDateUtils');

const pickRowSql = {
  firstFutureScheduled: `
    SELECT id, date, startTime, endTime FROM Appointments
    WHERE recurringAppointmentId = :recId AND active = 1 AND status = 'scheduled' AND date >= :today
    ORDER BY date ASC, startTime ASC, id ASC
    LIMIT 1`,
  lastCompleted: `
    SELECT id, date, startTime, endTime FROM Appointments
    WHERE recurringAppointmentId = :recId AND active = 1 AND status = 'completed'
    ORDER BY date DESC, startTime DESC, id DESC
    LIMIT 1`,
  base: `
    SELECT id, date, startTime, endTime FROM Appointments
    WHERE id = :baseId
    LIMIT 1`,
};

module.exports = {
  async up(queryInterface, Sequelize) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.addColumn(
        'RecurringAppointments',
        'anchorDate',
        { type: Sequelize.DATEONLY, allowNull: true, defaultValue: null, after: 'frequency' },
        { transaction }
      );
      await queryInterface.addColumn(
        'RecurringAppointments',
        'startTime',
        { type: Sequelize.STRING(5), allowNull: true, defaultValue: null, after: 'anchorDate' },
        { transaction }
      );
      await queryInterface.addColumn(
        'RecurringAppointments',
        'endTime',
        { type: Sequelize.STRING(5), allowNull: true, defaultValue: null, after: 'startTime' },
        { transaction }
      );

      const today = getArgentinaCivilDateString();
      const [recurrences] = await queryInterface.sequelize.query(
        'SELECT id, baseAppointmentId FROM RecurringAppointments',
        { transaction }
      );

      for (const rec of recurrences) {
        const run = async (sql) => {
          const [rows] = await queryInterface.sequelize.query(sql, {
            replacements: { recId: rec.id, baseId: rec.baseAppointmentId, today },
            transaction,
          });
          return rows[0] || null;
        };

        const row =
          (await run(pickRowSql.firstFutureScheduled)) ||
          (await run(pickRowSql.lastCompleted)) ||
          (await run(pickRowSql.base));

        if (!row) continue;

        // Copia los tres campos en SQL desde la MISMA fila (sin pasar la fecha por JS,
        // para no introducir corrimientos de zona horaria).
        await queryInterface.sequelize.query(
          `UPDATE RecurringAppointments r
             JOIN Appointments a ON a.id = :rowId
              SET r.anchorDate = a.date, r.startTime = a.startTime, r.endTime = a.endTime
            WHERE r.id = :recId`,
          {
            replacements: { rowId: row.id, recId: rec.id },
            transaction,
          }
        );
      }

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      await queryInterface.removeColumn('RecurringAppointments', 'endTime', { transaction });
      await queryInterface.removeColumn('RecurringAppointments', 'startTime', { transaction });
      await queryInterface.removeColumn('RecurringAppointments', 'anchorDate', { transaction });
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
