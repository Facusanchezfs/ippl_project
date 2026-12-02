'use strict';

/**
 * Tests del planificador de recurrencias (puro, sin base de datos).
 * Correr con:  npm test   (usa el runner nativo node:test, sin dependencias)
 *
 * Los escenarios reproducen los casos reales del incidente de dic-2026
 * (Julia Sampedro / Gisela Saint Paul).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  addMonthsClamped,
  firstSlotIndexOnOrAfter,
  slotDateAt,
  seriesDatesFrom,
  planRecurrenceSlots,
  findSamePeriodConflict,
  suggestNextDateAfterConflict,
  assignFuturesToSlots,
} = require('../recurrencePlanner');

let nextId = 1;
const row = (date, startTime, status = 'scheduled', active = true) => ({
  id: nextId++,
  date,
  startTime,
  status,
  active,
});

const plan = (overrides) =>
  planRecurrenceSlots({
    frequency: 'weekly',
    startTime: '15:00',
    endTime: '15:30',
    existingRows: [],
    vacations: [],
    today: '2026-12-02',
    nowTime: '10:00',
    ...overrides,
  });

const created = (p) => p.toCreate.map((s) => s.date);

// ---------------------------------------------------------------------------
// Aritmética de la serie
// ---------------------------------------------------------------------------

test('serie semanal: slots hacia adelante y hacia atrás desde el ancla', () => {
  assert.equal(slotDateAt('2026-11-13', 'weekly', 3), '2026-12-04');
  assert.equal(slotDateAt('2027-01-29', 'weekly', -8), '2026-12-04');
});

test('firstSlotIndexOnOrAfter funciona con el ancla en el futuro', () => {
  const k = firstSlotIndexOnOrAfter('2027-01-29', 'weekly', '2026-12-02');
  assert.equal(slotDateAt('2027-01-29', 'weekly', k), '2026-12-04');
});

test('quincenal conserva la paridad aunque el ancla esté lejos (Natacha: 16/04/2027)', () => {
  assert.deepEqual(seriesDatesFrom('2027-04-16', 'biweekly', '2026-12-02', 2), [
    '2026-12-11',
    '2026-12-25',
  ]);
});

test('mensual recorta a fin de mes (31/01 → 28/02 → 31/03)', () => {
  assert.equal(addMonthsClamped('2027-01-31', 1), '2027-02-28');
  assert.equal(slotDateAt('2027-01-31', 'monthly', 2), '2027-03-31');
  assert.deepEqual(seriesDatesFrom('2027-01-31', 'monthly', '2027-02-01', 2), [
    '2027-02-28',
    '2027-03-31',
  ]);
});

// ---------------------------------------------------------------------------
// Generador: casos reales
// ---------------------------------------------------------------------------

test('Priscila (rec 64), después del saneamiento: recupera 04/12 y 11/12', () => {
  // Ancla del backfill = primera futura = 29/01/2027 (misma serie de viernes 15:00).
  const p = plan({
    anchorDate: '2027-01-29',
    existingRows: [row('2027-01-29', '15:00'), row('2027-02-05', '15:00')],
  });
  assert.deepEqual(created(p), ['2026-12-04', '2026-12-11']);
});

test('Priscila, ANTES del saneamiento: las filas envenenadas bloquean los slots (por eso hay que borrarlas)', () => {
  const poisoned = ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25', '2027-01-01'].map((d) =>
    row(d, '15:00', 'cancelled', false)
  );
  const p = plan({ anchorDate: '2027-01-29', existingRows: poisoned, maxSlots: 5 });
  assert.deepEqual(created(p), []);
  assert.ok(p.decisions.every((d) => d.decision === 'skipped'));
});

test('Natacha (rec 63, quincenal): recupera 11/12 y 25/12', () => {
  const p = plan({
    frequency: 'biweekly',
    anchorDate: '2027-04-16',
    startTime: '13:00',
    endTime: '13:30',
    existingRows: [row('2027-04-16', '13:00')],
  });
  assert.deepEqual(created(p), ['2026-12-11', '2026-12-25']);
});

test('Natalia (rec 39): sin citas futuras NO vuelve al viernes de la cita base', () => {
  // Ancla corregida: lunes 16:30. El bug viejo creaba viernes 12:30 (horario de la base).
  const p = plan({
    anchorDate: '2026-11-23',
    startTime: '16:30',
    endTime: '17:00',
    today: '2026-11-30',
    nowTime: '01:30',
    existingRows: [
      row('2026-11-23', '16:30', 'completed'),
      row('2026-11-30', '16:30', 'cancelled', true), // cancelación aprobada
    ],
  });
  assert.deepEqual(created(p), ['2026-12-07', '2026-12-14']);
  assert.equal(p.decisions[0].decision, 'skipped');
});

test('Pamela (rec 42): los viernes del bug cubren el período y no se duplica la semana', () => {
  const p = plan({
    anchorDate: '2026-11-30',
    startTime: '14:30',
    endTime: '15:00',
    existingRows: [
      row('2026-11-30', '14:30', 'completed'),
      row('2026-12-04', '14:30'),
      row('2026-12-11', '14:30'),
    ],
  });
  assert.deepEqual(created(p), []);
  assert.deepEqual(
    p.decisions.map((d) => d.decision),
    ['covered', 'covered']
  );
});

test('Pamela, después de aprobar las cancelaciones de los viernes: vuelve a los lunes', () => {
  const p = plan({
    anchorDate: '2026-11-30',
    startTime: '14:30',
    endTime: '15:00',
    existingRows: [
      row('2026-11-30', '14:30', 'completed'),
      row('2026-12-04', '14:30', 'cancelled', true),
      row('2026-12-11', '14:30', 'cancelled', true),
    ],
  });
  assert.deepEqual(created(p), ['2026-12-07', '2026-12-14']);
});

// ---------------------------------------------------------------------------
// Generador: reglas generales
// ---------------------------------------------------------------------------

test('no duplica: una cita vigente en el slot exacto cuenta como sesión', () => {
  const p = plan({ anchorDate: '2026-12-04', existingRows: [row('2026-12-04', '15:00')] });
  assert.deepEqual(created(p), ['2026-12-11']);
  assert.equal(p.decisions[0].decision, 'live');
});

test('nunca intenta insertar sobre una clave ocupada (cualquier status/active)', () => {
  const rows = [
    row('2026-12-04', '15:00', 'cancelled', false),
    row('2026-12-11', '15:00', 'scheduled', false), // soft-delete
  ];
  const p = plan({ anchorDate: '2026-12-04', existingRows: rows });
  const occupied = new Set(rows.map((r) => r.date));
  assert.ok(p.toCreate.every((s) => !occupied.has(s.date)));
  assert.deepEqual(created(p), ['2026-12-18', '2026-12-25']);
});

test('reagendamiento puntual (lunes → jueves) cubre su semana y no se propaga a la serie', () => {
  const p = plan({
    anchorDate: '2026-11-30',
    startTime: '16:00',
    endTime: '16:30',
    existingRows: [row('2026-12-10', '13:16')], // sesión movida al jueves
  });
  assert.deepEqual(created(p), ['2026-12-14']);
  assert.equal(p.toCreate[0].startTime, '16:00');
});

test('vacaciones aprobadas: saltea el slot sin crear cita', () => {
  const p = plan({
    anchorDate: '2026-12-04',
    vacations: [{ startDate: '2026-12-01', endDate: '2026-12-06' }],
  });
  assert.deepEqual(created(p), ['2026-12-11', '2026-12-18']);
  assert.equal(p.decisions[0].decision, 'vacation');
});

test('hoy con el horario ya pasado: no crea la cita de hoy', () => {
  const p = plan({ anchorDate: '2026-12-04', today: '2026-12-04', nowTime: '18:00' });
  assert.deepEqual(created(p), ['2026-12-11', '2026-12-18']);
  assert.equal(p.decisions[0].decision, 'past_time');
});

test('hoy con el horario por venir: crea la cita de hoy', () => {
  const p = plan({ anchorDate: '2026-12-04', today: '2026-12-04', nowTime: '09:00' });
  assert.deepEqual(created(p), ['2026-12-04', '2026-12-11']);
});

test('twice_weekly: cada bloque es su propia serie semanal', () => {
  const lunes = plan({ frequency: 'twice_weekly', anchorDate: '2026-11-30', startTime: '10:00', endTime: '10:30' });
  const jueves = plan({ frequency: 'twice_weekly', anchorDate: '2026-12-03', startTime: '10:00', endTime: '10:30' });
  assert.deepEqual(created(lunes), ['2026-12-07', '2026-12-14']);
  assert.deepEqual(created(jueves), ['2026-12-03', '2026-12-10']);
});

test('tope de slots: si todo está salteado, se detiene sin crear', () => {
  const rows = [0, 1, 2].map((k) => row(slotDateAt('2026-12-04', 'weekly', k), '15:00', 'cancelled', true));
  const p = plan({ anchorDate: '2026-12-04', existingRows: rows, maxSlots: 3 });
  assert.equal(p.decisions.length, 3);
  assert.deepEqual(created(p), []);
});

test('acepta active numérico (1/0) y horarios HH:MM:SS', () => {
  const p = plan({
    anchorDate: '2026-12-04',
    existingRows: [{ id: 999, date: '2026-12-04', startTime: '15:00:00', status: 'scheduled', active: 1 }],
  });
  assert.deepEqual(created(p), ['2026-12-11']);
});

// ---------------------------------------------------------------------------
// Editar agenda: control de misma semana
// ---------------------------------------------------------------------------

test('misma semana: lunes 30/11 realizado + nueva fecha viernes 04/12 → conflicto', () => {
  const done = row('2026-11-30', '14:30', 'completed');
  const conflict = findSamePeriodConflict({ frequency: 'weekly', nextDate: '2026-12-04', rows: [done] });
  assert.equal(conflict, done);
  assert.equal(
    suggestNextDateAfterConflict({ frequency: 'weekly', nextDate: '2026-12-04', conflictDate: '2026-11-30' }),
    '2026-12-11'
  );
});

test('misma semana: las citas que se van a mover no cuentan como conflicto', () => {
  const future = row('2026-12-07', '14:30');
  const conflict = findSamePeriodConflict({
    frequency: 'weekly',
    nextDate: '2026-12-04',
    rows: [future],
    excludeIds: [future.id],
  });
  assert.equal(conflict, null);
});

test('misma semana: edición normal (última sesión hace 7 días) no avisa', () => {
  const done = row('2026-11-30', '14:30', 'completed');
  assert.equal(findSamePeriodConflict({ frequency: 'weekly', nextDate: '2026-12-07', rows: [done] }), null);
});

test('misma semana: viernes realizado + nueva fecha el lunes siguiente (3 días) → conflicto', () => {
  const done = row('2026-12-04', '15:00', 'completed');
  assert.equal(findSamePeriodConflict({ frequency: 'weekly', nextDate: '2026-12-07', rows: [done] }), done);
});

test('misma semana: canceladas e inactivas no cuentan, y fuera de la ventana tampoco', () => {
  const rows = [row('2026-11-30', '14:30', 'cancelled', true), row('2026-11-27', '14:30', 'completed')];
  assert.equal(findSamePeriodConflict({ frequency: 'weekly', nextDate: '2026-12-04', rows }), null);
});

// ---------------------------------------------------------------------------
// Editar agenda: mover citas (nunca cancelar)
// ---------------------------------------------------------------------------

const assigned = (result) => result.map((a) => [a.row.id, a.date]);

test('cambio solo de honorario (el disparador del incidente): ninguna cita se mueve ni se cancela', () => {
  const a = row('2026-12-07', '14:30');
  const b = row('2026-12-14', '14:30');
  const result = assignFuturesToSlots({
    frequency: 'weekly',
    nextDate: '2026-12-07',
    startTime: '14:30',
    futures: [a, b],
  });
  assert.deepEqual(assigned(result), [
    [a.id, '2026-12-07'],
    [b.id, '2026-12-14'],
  ]);
});

test('cambio de día lunes → viernes: las dos futuras pasan a la nueva serie', () => {
  const a = row('2026-12-07', '14:30');
  const b = row('2026-12-14', '14:30');
  const result = assignFuturesToSlots({
    frequency: 'weekly',
    nextDate: '2026-12-11',
    startTime: '14:30',
    futures: [a, b],
  });
  assert.deepEqual(assigned(result), [
    [a.id, '2026-12-11'],
    [b.id, '2026-12-18'],
  ]);
});

test('correr una semana: la que ya está en un slot destino se queda; la otra salta adelante', () => {
  const a = row('2026-12-04', '15:00');
  const b = row('2026-12-11', '15:00');
  const result = assignFuturesToSlots({
    frequency: 'weekly',
    nextDate: '2026-12-11',
    startTime: '15:00',
    futures: [a, b],
  });
  assert.deepEqual(assigned(result), [
    [b.id, '2026-12-11'],
    [a.id, '2026-12-18'],
  ]);
});

test('Priscila: las filas lejanas (29/01, 05/02) vuelven a 04/12 y 11/12', () => {
  const a = row('2027-01-29', '15:00');
  const b = row('2027-02-05', '15:00');
  const result = assignFuturesToSlots({
    frequency: 'weekly',
    nextDate: '2026-12-04',
    startTime: '15:00',
    futures: [a, b],
  });
  assert.deepEqual(assigned(result), [
    [a.id, '2026-12-04'],
    [b.id, '2026-12-11'],
  ]);
});

test('slot bloqueado (cancelación con solicitud): se saltea', () => {
  const a = row('2026-12-18', '15:00');
  const result = assignFuturesToSlots({
    frequency: 'weekly',
    nextDate: '2026-12-04',
    startTime: '15:00',
    futures: [a],
    blockedKeys: new Set(['2026-12-04|15:00']),
  });
  assert.deepEqual(assigned(result), [[a.id, '2026-12-11']]);
});

test('cambio a quincenal: las futuras quedan cada 14 días', () => {
  const a = row('2026-12-07', '14:30');
  const b = row('2026-12-14', '14:30');
  const result = assignFuturesToSlots({
    frequency: 'biweekly',
    nextDate: '2026-12-14',
    startTime: '14:30',
    futures: [a, b],
  });
  assert.deepEqual(assigned(result), [
    [b.id, '2026-12-14'],
    [a.id, '2026-12-28'],
  ]);
});
