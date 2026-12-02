-- =============================================================================
-- 05 · VERIFICACIÓN POSTERIOR (no escribe)
-- =============================================================================
-- Correr después de habilitar la generación y dejar pasar al menos un ciclo del
-- cron (o de `npm run recurring:generate:apply`). Repetir a las 24 h.
-- =============================================================================

-- 5.1 Filas envenenadas que quedan en recurrencias activas (esperado: 0 filas).
--     Excluye cancelaciones con solicitud y vacaciones (son salteos legítimos).
SELECT a.recurringAppointmentId AS rec, COUNT(*) AS filas, MIN(a.date), MAX(a.date)
FROM Appointments a
JOIN RecurringAppointments r ON r.id = a.recurringAppointmentId
WHERE r.active = 1
  AND a.status = 'cancelled' AND a.active = 0
  AND a.date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '-03:00'))
  AND NOT EXISTS (SELECT 1 FROM AppointmentCancellationRequests cr WHERE cr.appointmentId = a.id)
  AND NOT EXISTS (SELECT 1 FROM VacationRequests v
                  WHERE v.professionalId = a.professionalId AND v.status = 'approved'
                    AND a.date BETWEEN v.startDate AND v.endDate)
GROUP BY a.recurringAppointmentId;

-- 5.2 Recurrencias activas sin próxima cita o con la próxima demasiado lejos
--     (esperado: solo casos explicables por cancelaciones o vacaciones).
SELECT r.id AS rec, r.patientId, p.name, r.professionalId, r.frequency,
       MIN(a.date) AS proxima,
       DATEDIFF(MIN(a.date), DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '-03:00'))) AS dias
FROM RecurringAppointments r
JOIN Patients p ON p.id = r.patientId
LEFT JOIN Appointments a ON a.recurringAppointmentId = r.id AND a.active = 1
     AND a.status = 'scheduled'
     AND a.date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '-03:00'))
WHERE r.active = 1 AND p.active = 1 AND p.status <> 'inactive'
GROUP BY r.id, r.patientId, p.name, r.professionalId, r.frequency
HAVING MIN(a.date) IS NULL
    OR DATEDIFF(MIN(a.date), DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '-03:00')))
       > CASE r.frequency WHEN 'biweekly' THEN 14 WHEN 'monthly' THEN 31 ELSE 7 END
ORDER BY dias DESC;

-- 5.3 Próximas citas de los pacientes del incidente.
SELECT a.recurringAppointmentId AS rec, a.patientName, a.date, DAYNAME(a.date) AS dia,
       a.startTime, a.status, a.active, a.sessionCost, a.createdAt
FROM Appointments a
WHERE a.recurringAppointmentId IN (64, 188, 63, 42, 39)
  AND a.date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '-03:00'))
ORDER BY a.recurringAppointmentId, a.date, a.startTime;

-- 5.4 Futuras: pacientes con más de una sesión viva en la misma semana
--     (esperado: 0 filas, salvo twice_weekly o confirmaciones explícitas).
SELECT a.patientId, p.name, p.sessionFrequency, YEARWEEK(a.date, 3) AS semana, COUNT(*) AS n,
       GROUP_CONCAT(CONCAT(a.date, ' ', a.startTime, ' #', a.id) ORDER BY a.date SEPARATOR ' | ') AS detalle
FROM Appointments a
JOIN Patients p ON p.id = a.patientId
WHERE a.active = 1 AND a.status = 'scheduled'
  AND a.date >= DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '-03:00'))
  AND p.sessionFrequency IN ('weekly', 'biweekly', 'monthly')
GROUP BY a.patientId, p.name, p.sessionFrequency, YEARWEEK(a.date, 3)
HAVING COUNT(*) > 1
ORDER BY semana, p.name;

-- 5.5 AUTO_INCREMENT: anotarlo, esperar un ciclo del cron (15 min) y volver a correrlo.
--     Con el fix solo debe subir por las citas realmente creadas (ya no salta de a cientos).
SELECT AUTO_INCREMENT
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Appointments';

SELECT MAX(id) AS max_id, COUNT(*) AS filas FROM Appointments;
