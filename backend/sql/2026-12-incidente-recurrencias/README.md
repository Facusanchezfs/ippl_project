# Incidente recurrencias dic-2026: ensayo local y saneamiento

Corrección del bug de "citas que se van a 2027" (Julia Sampedro) y "dos sesiones en la misma semana" (Gisela Saint Paul).

## Qué cambia en el código

- **Plantilla explícita de la serie.** `RecurringAppointments` tiene 3 columnas nuevas: `anchorDate`, `startTime` y `endTime`.
  - Se agregan con la migración `20261202120000-add-anchor-to-recurring-appointments`.
  - En el backfill, los tres campos salen de la misma fila, elegida en este orden: primera cita `scheduled` futura activa; si no hay, la última `completed`; si tampoco, la cita base.
- **Generador nuevo** (`recurrencePlanner.js` + `recurringGenerationService.js`).
  - Calcula las fechas desde el ancla. No usa la cita base como plantilla.
  - Mira la clave exacta `(fecha, hora)` sin importar `status` ni `active`, así que no vuelve a chocar contra el índice único.
  - Nunca cancela citas. El detector de cadencia se eliminó.
- **Editar agenda** (`adminRecurringScheduleApplyService.js`).
  - Mueve las citas futuras a la nueva serie, en lugar de cancelarlas con `active=0`.
  - Devuelve 409 `SAME_PERIOD_SESSION` si la nueva fecha queda a menos de un intervalo de otra sesión.
- **`frequencyRequests.js`:** `recurrenceId` corregido a `recurringId`.
- **Flag nuevo:** `RECURRING_GENERATION_ENABLED=false` pausa solo la generación; el auto-complete sigue funcionando.

## Ensayo local (en este orden)

0. **Restaurar el dump de producción** en la base local.
   - En `backend/.env`, agregar `RECURRING_GENERATION_ENABLED=false`.
   - No levantes el backend antes de migrar: el modelo nuevo espera las columnas nuevas.
1. **Backup:** `01_backup.sql`.
2. **Migración:** en `backend/`, correr `npm run db:migrate`.
3. **Identificar las filas envenenadas:** `02_identificar_envenenadas.sql`.
   - Tienen que aparecer las recurrencias 64, 188, 63, 36, 30, 39, 42, 32 y 40.
4. **Borrar:** `03_borrar_envenenadas.sql`. Comparar `ROW_COUNT` con el paso 3 antes del `COMMIT`.
5. **Revisar anclas:** `04_revisar_anclas.sql`.
   - En 4.1 tiene que dar 0 filas.
   - En 4.2 se listan los desajustes; Pamela (42) y Natalia (39) aparecen con ancla en viernes.
6. **Dry-run:** `npm run recurring:generate:dry`. Con "hoy" = 02/12/2026 se espera:

   | rec | Paciente | Ancla (backfill) | Crearía |
   |---|---|---|---|
   | 64 | Priscila | vie 29/01/2027 15:00 | **04/12 y 11/12** |
   | 188 | Carmela | vie 29/01/2027 16:00 | **04/12 y 11/12** |
   | 63 | Natacha (quincenal) | vie 16/04/2027 13:00 | **11/12 y 25/12** |
   | 42 | Pamela | vie 04/12 14:30 (bug) | nada: los viernes existentes cubren |
   | 39 | Natalia | vie 04/12 12:30 (bug) | nada: los viernes existentes cubren |

   Variantes útiles:
   - `npm run recurring:generate:dry -- --patient=77` muestra el detalle por slot de Priscila.
   - `npm run recurring:generate:dry -- --all` muestra todas las recurrencias.
   - `npm run recurring:generate:dry -- --json` devuelve la salida completa en JSON.
   - `npm run recurring:generate:dry -- --now=2026-12-07T09:00:00-03:00` simula otro "ahora".

7. **Corregir Pamela y Natalia desde la app** (levantar backend y frontend). El orden importa: primero se resuelven las solicitudes pendientes y después se edita la agenda, para que la solicitud no quede apuntando a una cita movida.
   - **Pamela (paciente 53, rec 42):**
     1. Aprobar las cancelaciones **285** (04/12) y **286** (11/12).
     2. Aprobar el cambio de frecuencia **28** (quincenal) con próxima fecha **lun 14/12 14:30**.
     3. No debería aparecer el aviso de misma semana: el 30/11 queda a 14 días.
   - **Natalia (paciente 50, rec 39):**
     1. Resolver la cancelación **284** (04/12) según lo que diga Gisela.
     2. "Editar agenda": semanal, **lun 07/12 16:30**. La cita del viernes 11/12 se mueve al lunes 07/12.
   - **Prueba del aviso:** en cualquier paciente semanal con una sesión realizada el lunes, editar la agenda poniendo el viernes de esa misma semana. Tiene que aparecer el panel "Dos sesiones en el mismo período" con tres botones: "Empezar el …", "Agendar igual" y "Elegir otra fecha".
   - **Prueba de solo honorario:** editar únicamente el costo de un paciente. Después, `SELECT` de sus citas futuras: tienen que seguir en las mismas fechas, con el costo nuevo y **sin filas `cancelled` con `active=0`**.
8. **Dry-run otra vez.**
   - Pamela: el generador crearía 28/12 (después de la cita del 14/12).
   - Natalia: crearía 14/12.
9. **Habilitar la generación.** Una de dos:
   - `npm run recurring:generate:apply`, que hace una sola pasada; o
   - quitar `RECURRING_GENERATION_ENABLED=false` y reiniciar el backend.
10. **Verificar:** `05_verificar.sql`, y repetirlo después de un ciclo del cron.

Si algo sale mal en local, lo más simple es volver a restaurar el dump. `99_rollback.sql` tiene la reposición puntual de las filas borradas.

## Producción (después del ensayo)

1. Backup completo de la base.
2. Desplegar con `RECURRING_GENERATION_ENABLED=false`.
3. `npm run db:migrate`.
4. Ejecutar `01` → `02` → `03` → `04`.
5. Hacer las correcciones del paso 7 desde la app.
6. `npm run recurring:generate:dry`.
   - En producción, `recurring:generate:apply` exige además `--confirm-production`.
7. Habilitar la generación (quitar el flag) y reiniciar.
8. Correr `05_verificar.sql`, y repetirlo a las 24 h.

## Notas

- **Horas:** la base guarda los timestamps en UTC. Los scripts calculan "hoy" como fecha civil de Argentina con `CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '-03:00')`.
- **AUTO_INCREMENT:** no se resetea. No puede bajar de `MAX(id)+1`, y con el fix deja de crecer de a cientos.
- **`purgeAppointmentsBeforeCurrentWeek.js`** sigue borrando las recurrencias cuya cita base es anterior a la semana actual. En la práctica, eso son **todas** las recurrencias activas. No usarlo en producción sin revisarlo.
