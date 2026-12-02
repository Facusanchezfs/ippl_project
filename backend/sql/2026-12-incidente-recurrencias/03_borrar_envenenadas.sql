-- =============================================================================
-- 03 · BORRAR FILAS ENVENENADAS (escribe)
-- =============================================================================
-- Requisitos:
--   - 01_backup.sql y 02_identificar_envenenadas.sql ejecutados.
--   - La generación recurrente PAUSADA (RECURRING_GENERATION_ENABLED=false) o el
--     backend detenido, para que el cron no escriba en el medio.
--
-- Ejecutar sentencia por sentencia (Ctrl+Enter) para ver el ROW_COUNT antes del
-- COMMIT. Si ROW_COUNT no coincide con "filas" del paso 02 → ROLLBACK.
-- =============================================================================

START TRANSACTION;

DELETE a
FROM Appointments a
JOIN fix20261202_poisoned f ON f.id = a.id;

-- Debe ser igual a "filas" del paso 02.
SELECT ROW_COUNT() AS borradas;

-- Debe dar 0 si todo salió bien.
SELECT COUNT(*) AS quedan
FROM Appointments a
JOIN fix20261202_poisoned f ON f.id = a.id;

-- Si los números coinciden:
COMMIT;
-- Si no:
-- ROLLBACK;
