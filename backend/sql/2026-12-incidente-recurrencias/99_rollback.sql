-- =============================================================================
-- 99 · ROLLBACK DE DATOS
-- =============================================================================
-- A) Reponer solo las filas envenenadas borradas en el paso 03
--    (vuelve exactamente al estado previo de esas filas; conservan sus ids):
-- =============================================================================

START TRANSACTION;

INSERT INTO Appointments
SELECT f.* FROM fix20261202_poisoned f
WHERE NOT EXISTS (SELECT 1 FROM Appointments a WHERE a.id = f.id);

SELECT ROW_COUNT() AS repuestas;

COMMIT;

-- =============================================================================
-- B) Volver TODO al backup del paso 01 (Appointments + RecurringAppointments).
--    Solo en el ensayo local o ante un problema grave: pisa cualquier cambio
--    posterior al backup. Las columnas anchorDate/startTime/endTime se quitan
--    con la migración: `npx sequelize-cli db:migrate:undo --config config/config.js`
--    (deshace la última migración).
-- =============================================================================
-- SET FOREIGN_KEY_CHECKS = 0;
-- DELETE FROM Appointments;
-- INSERT INTO Appointments SELECT * FROM bk20261202_Appointments;
-- SET FOREIGN_KEY_CHECKS = 1;

-- =============================================================================
-- C) Limpieza final de tablas auxiliares (cuando ya no se necesiten).
-- =============================================================================
-- DROP TABLE fix20261202_poisoned;
-- DROP TABLE bk20261202_Appointments;
-- DROP TABLE bk20261202_RecurringAppointments;
