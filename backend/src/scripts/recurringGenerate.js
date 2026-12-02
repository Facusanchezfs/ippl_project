'use strict';

/**
 * Corre el generador de citas recurrentes a mano.
 *
 * Por defecto es DRY-RUN: lee la base y muestra, por recurrencia, qué citas crearía y
 * por qué (decisión por slot). No escribe nada.
 *
 * Uso:
 *   npm run recurring:generate:dry                      # dry-run, solo recurrencias con cambios
 *   npm run recurring:generate:dry -- --all             # dry-run, todas las recurrencias
 *   npm run recurring:generate:dry -- --patient=77      # dry-run de un paciente
 *   npm run recurring:generate:dry -- --json            # salida JSON completa
 *   npm run recurring:generate:dry -- --now=2026-12-02T09:00:00-03:00   # simular otro "ahora"
 *   npm run recurring:generate:apply                    # crea las citas (una pasada del CRON)
 *
 * En NODE_ENV=production, --apply exige además --confirm-production.
 */

require('dotenv').config();
const { sequelize } = require('../../models');
const { generateRecurringAppointments } = require('../services/recurringGenerationService');

function parseArgs(argv) {
  const args = { apply: false, all: false, json: false, confirmProduction: false };
  for (const a of argv) {
    if (a === '--apply') args.apply = true;
    else if (a === '--all') args.all = true;
    else if (a === '--json') args.json = true;
    else if (a === '--confirm-production') args.confirmProduction = true;
    else if (a.startsWith('--patient=')) args.patientId = a.split('=')[1];
    else if (a.startsWith('--now=')) args.now = a.slice('--now='.length);
  }
  return args;
}

function printPlan(plan) {
  const header =
    `rec ${plan.recurrenceId} | paciente ${plan.patientId} ${plan.patientName} | ` +
    `prof ${plan.professionalId} ${plan.professionalName ?? ''} | ${plan.frequency}`;
  console.log(header);
  console.log(
    `   plantilla: ancla ${plan.anchorDate} ${plan.startTime}-${plan.endTime} (origen: ${plan.anchorSource})`
  );
  for (const d of plan.decisions) {
    const row = d.rowId ? ` (cita ${d.rowId})` : '';
    console.log(`   ${d.date}  ${d.decision}${row}`);
  }
  if (plan.toCreate.length) {
    console.log(
      `   => CREARÍA: ${plan.toCreate.map((s) => `${s.date} ${s.startTime}`).join(', ')}`
    );
  }
  console.log('');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const isProduction = process.env.NODE_ENV === 'production';

  if (args.apply && isProduction && !args.confirmProduction) {
    console.error('NODE_ENV=production: agregá --confirm-production para escribir.');
    process.exitCode = 1;
    return;
  }

  let now;
  if (args.now) {
    now = new Date(args.now);
    if (Number.isNaN(now.getTime())) {
      console.error(`--now inválido: ${args.now}`);
      process.exitCode = 1;
      return;
    }
    if (args.apply) {
      console.error('--now solo se permite en dry-run.');
      process.exitCode = 1;
      return;
    }
  }

  console.log('==============================================================');
  console.log(`  Generador de citas recurrentes — ${args.apply ? 'APPLY (ESCRIBE)' : 'DRY-RUN (solo lectura)'}`);
  console.log(`  Base: ${process.env.DB_NAME || '(config)'} @ ${process.env.DB_HOST || '(config)'}  NODE_ENV=${process.env.NODE_ENV || 'development'}`);
  if (now) console.log(`  "Ahora" simulado: ${now.toISOString()}`);
  console.log('==============================================================');

  const result = await generateRecurringAppointments({ dryRun: !args.apply, now });

  if (!args.apply) {
    let plans = result.plans || [];
    if (args.patientId) plans = plans.filter((p) => String(p.patientId) === String(args.patientId));
    else if (!args.all) {
      plans = plans.filter((p) => p.toCreate.length > 0 || p.anchorSource !== 'recurrence');
    }

    if (args.json) {
      console.log(JSON.stringify({ ...result, plans }, null, 2));
    } else {
      plans.forEach(printPlan);
      console.log(
        `Recurrencias: ${result.total} | citas a crear: ${result.created} | saltadas: ${result.skipped} | errores: ${result.errors}` +
          (args.all || args.patientId ? '' : ` | mostradas (con cambios o sin plantilla): ${plans.length}`)
      );
    }
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

main()
  .catch((error) => {
    console.error('Error:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sequelize.close();
  });
