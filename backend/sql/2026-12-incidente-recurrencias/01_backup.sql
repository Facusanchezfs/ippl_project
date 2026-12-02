-- =============================================================================
-- 01 · BACKUP (antes de tocar nada)
-- =============================================================================
-- Ejecutar como script (DBeaver: Alt+X). CREATE TABLE hace commit implícito:
-- por eso los backups van fuera de cualquier transacción.
-- Si las tablas ya existen (re-ensayo), borrarlas primero o cambiar el sufijo.
-- =============================================================================

CREATE TABLE bk20261202_Appointments AS SELECT * FROM Appointments;

CREATE TABLE bk20261202_RecurringAppointments AS SELECT * FROM RecurringAppointments;

-- Control: los conteos deben coincidir con las tablas originales.
SELECT
  (SELECT COUNT(*) FROM Appointments)                     AS appointments,
  (SELECT COUNT(*) FROM bk20261202_Appointments)          AS bk_appointments,
  (SELECT COUNT(*) FROM RecurringAppointments)            AS recurrences,
  (SELECT COUNT(*) FROM bk20261202_RecurringAppointments) AS bk_recurrences;
