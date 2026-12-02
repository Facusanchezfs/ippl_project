-- =============================================================================
-- 04 · REVISAR LA PLANTILLA (ancla) DE CADA RECURRENCIA (no escribe)
-- =============================================================================
-- Requisito: migración 20261202120000-add-anchor-to-recurring-appointments aplicada.
-- =============================================================================

-- 4.1 Recurrencias activas sin plantilla (debería dar 0 filas).
SELECT id, patientId, professionalId, frequency, anchorDate, startTime, endTime
FROM RecurringAppointments
WHERE active = 1 AND (anchorDate IS NULL OR startTime IS NULL OR endTime IS NULL);

-- 4.2 Recurrencias cuya plantilla NO coincide en día u horario con la última sesión
--     realizada. Hay que revisarlas una por una:
--       · cambio de día legítimo (p. ej. Romina pasó a lunes 17:00) → OK, no tocar;
--       · ancla tomada de una cita creada por el bug (Pamela rec 42, Natalia rec 39:
--         viernes) → corregir desde la app (ver README, paso 6).
SELECT r.id AS rec, p.name AS paciente, r.professionalId AS prof, r.frequency,
       r.anchorDate, DAYNAME(r.anchorDate) AS ancla_dia, r.startTime AS ancla_hora,
       lc.date AS ult_realizada, DAYNAME(lc.date) AS ult_dia, lc.startTime AS ult_hora
FROM RecurringAppointments r
JOIN Patients p ON p.id = r.patientId
LEFT JOIN (
  SELECT recurringAppointmentId, date, startTime,
         ROW_NUMBER() OVER (PARTITION BY recurringAppointmentId
                            ORDER BY date DESC, startTime DESC, id DESC) AS rn
  FROM Appointments
  WHERE status = 'completed' AND active = 1
) lc ON lc.recurringAppointmentId = r.id AND lc.rn = 1
WHERE r.active = 1
  AND (lc.date IS NULL
       OR DAYOFWEEK(r.anchorDate) <> DAYOFWEEK(lc.date)
       OR r.startTime <> lc.startTime)
ORDER BY r.professionalId, p.name;

-- 4.3 Plantilla de los pacientes del incidente (valores esperados en el README).
SELECT r.id AS rec, p.name AS paciente, r.frequency, r.anchorDate,
       DAYNAME(r.anchorDate) AS dia, r.startTime, r.endTime
FROM RecurringAppointments r
JOIN Patients p ON p.id = r.patientId
WHERE r.id IN (64, 188, 63, 42, 39, 36, 30, 45, 43)
ORDER BY r.id;
