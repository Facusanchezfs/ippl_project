-- =============================================================================
-- 02 · IDENTIFICAR FILAS ENVENENADAS (no borra nada)
-- =============================================================================
-- Requisito: la migración 20261202120000-add-anchor-to-recurring-appointments
-- NO es necesaria para este paso, pero el orden recomendado es migrar primero.
--
-- "Hoy" se calcula como fecha civil de Argentina (UTC-3, sin horario de verano),
-- porque la base trabaja en UTC: CURDATE() después de las 21 h AR ya es "mañana".
--
-- Criterio (filas que bloquean slots y que nadie necesita):
--   - recurrencia ACTIVA
--   - status = 'cancelled' y active = 0
--   - fecha >= hoy (AR)
--   - no es la cita base de la recurrencia
--   - sin asistencia ni pago
--   - sin solicitud de cancelación que la referencie (FK)
--   - fuera de vacaciones aprobadas del profesional
-- =============================================================================

CREATE TABLE fix20261202_poisoned AS
SELECT a.*
FROM Appointments a
JOIN RecurringAppointments r ON r.id = a.recurringAppointmentId
WHERE r.active = 1
  AND a.status = 'cancelled'
  AND a.active = 0
  AND a.date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '-03:00'))
  AND a.id <> r.baseAppointmentId
  AND a.attended IS NULL
  AND COALESCE(a.paymentAmount, 0) = 0
  AND NOT EXISTS (
    SELECT 1 FROM AppointmentCancellationRequests cr WHERE cr.appointmentId = a.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM VacationRequests v
    WHERE v.professionalId = a.professionalId
      AND v.status = 'approved'
      AND a.date BETWEEN v.startDate AND v.endDate
  );

-- Resumen: en prod (Resultado 14) eran ~44 recurrencias y del orden de 370 filas.
SELECT COUNT(*) AS filas, COUNT(DISTINCT recurringAppointmentId) AS recurrencias
FROM fix20261202_poisoned;

-- Detalle por recurrencia.
SELECT p.recurringAppointmentId AS rec, p.patientId, p.patientName, p.professionalId,
       COUNT(*) AS filas, MIN(p.date) AS desde, MAX(p.date) AS hasta
FROM fix20261202_poisoned p
GROUP BY p.recurringAppointmentId, p.patientId, p.patientName, p.professionalId
ORDER BY filas DESC;

-- Control de los casos del incidente (deben aparecer):
--   rec 64 Priscila, 188 Carmela, 63 Natacha (Julia, prof 14)
--   rec 36 Lucas, 30 Alan, 39 Natalia, 42 Pamela, 32 Cielo, 40 Nerita (Gisela, prof 11)
SELECT recurringAppointmentId AS rec, COUNT(*) AS filas
FROM fix20261202_poisoned
WHERE recurringAppointmentId IN (64, 188, 63, 36, 30, 39, 42, 32, 40)
GROUP BY recurringAppointmentId
ORDER BY recurringAppointmentId;
