'use strict';

/**
 * Planificador PURO de series recurrentes (sin base de datos ni reloj).
 *
 * Modelo: una recurrencia es una serie definida por
 *   anchorDate + k·intervalo   (k entero, puede ser negativo)
 * con un horario fijo (startTime/endTime). Las citas existentes son "hechos" sobre la serie:
 *
 *   - Fila en la clave exacta (fecha, startTime) con cualquier status/active:
 *       · scheduled/completed activa  → sesión vigente del slot
 *       · cancelada o inactiva         → slot salteado a propósito (no se recrea)
 *   - Sesión real (scheduled/completed activa) a ±ventana días del slot → reagendamiento
 *     puntual: cubre el slot (no se crea otra sesión en ese período).
 *
 * El generador nunca cancela nada: solo crea lo que falta para que los próximos
 * N slots desde hoy tengan sesión.
 */

/**
 * - coverWindowDays: una sesión real a ±N días de un slot lo cubre (reagendamiento puntual).
 *   Es menor que medio intervalo para que dos slots vecinos nunca compartan una sesión.
 * - samePeriodWindowDays: al editar la agenda, una sesión existente a ±N días de la nueva
 *   fecha deja "dos sesiones en el mismo período" (menos de un intervalo entre ellas).
 */
const FREQUENCY_RULES = {
  weekly: { intervalDays: 7, coverWindowDays: 3, samePeriodWindowDays: 6 },
  twice_weekly: { intervalDays: 7, coverWindowDays: 3, samePeriodWindowDays: 6 },
  biweekly: { intervalDays: 14, coverWindowDays: 6, samePeriodWindowDays: 13 },
  monthly: { intervalMonths: 1, coverWindowDays: 14, samePeriodWindowDays: 27 },
};

const DEFAULT_TARGET_FUTURE_COUNT = 2;
const DEFAULT_MAX_SLOTS = 12;

function getFrequencyRule(frequency) {
  const rule = FREQUENCY_RULES[frequency];
  if (!rule) {
    throw new Error(`Frecuencia no válida: ${frequency}`);
  }
  return rule;
}

/** Normaliza DATEONLY (string 'YYYY-MM-DD…' o Date) a 'YYYY-MM-DD'. */
function normalizeYmd(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

/** Normaliza 'H:MM', 'HH:MM' o 'HH:MM:SS' a 'HH:MM'. */
function normalizeHHMM(value) {
  if (value == null || value === '') return null;
  const m = String(value).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

function ymdToUtcMs(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function utcMsToYmd(ms) {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDays(ymd, days) {
  return utcMsToYmd(ymdToUtcMs(ymd) + days * 86400000);
}

/** Días de `a` menos `b` (enteros). */
function diffDays(a, b) {
  return Math.round((ymdToUtcMs(a) - ymdToUtcMs(b)) / 86400000);
}

function daysInMonth(year, month1) {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

/** Suma meses conservando el día del ancla y recortando a fin de mes (31/01 + 1 → 28/02). */
function addMonthsClamped(ymd, months) {
  const [y, m, d] = ymd.split('-').map(Number);
  const total = m - 1 + months;
  const ny = y + Math.floor(total / 12);
  const nm = (((total % 12) + 12) % 12) + 1;
  const nd = Math.min(d, daysInMonth(ny, nm));
  return `${ny}-${String(nm).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

/** Fecha del slot k de la serie. */
function slotDateAt(anchorDate, frequency, k) {
  const rule = getFrequencyRule(frequency);
  if (rule.intervalMonths) {
    return addMonthsClamped(anchorDate, k * rule.intervalMonths);
  }
  return addDays(anchorDate, k * rule.intervalDays);
}

/** Primer índice k cuyo slot cae en `fromYmd` o después. */
function firstSlotIndexOnOrAfter(anchorDate, frequency, fromYmd) {
  const rule = getFrequencyRule(frequency);
  let k;
  if (rule.intervalMonths) {
    const [ay, am] = anchorDate.split('-').map(Number);
    const [fy, fm] = fromYmd.split('-').map(Number);
    k = Math.floor(((fy - ay) * 12 + (fm - am)) / rule.intervalMonths) - 1;
  } else {
    k = Math.ceil(diffDays(fromYmd, anchorDate) / rule.intervalDays) - 1;
  }
  while (slotDateAt(anchorDate, frequency, k) < fromYmd) k++;
  while (slotDateAt(anchorDate, frequency, k - 1) >= fromYmd) k--;
  return k;
}

/** `count` fechas consecutivas de la serie a partir de `fromYmd` (inclusive). */
function seriesDatesFrom(anchorDate, frequency, fromYmd, count) {
  const out = [];
  let k = firstSlotIndexOnOrAfter(anchorDate, frequency, fromYmd);
  for (let i = 0; i < count; i++) {
    out.push(slotDateAt(anchorDate, frequency, k + i));
  }
  return out;
}

function slotKey(date, startTime) {
  return `${date}|${startTime}`;
}

function isLiveSession(row) {
  return row.active === true && (row.status === 'scheduled' || row.status === 'completed');
}

function normalizeRow(row) {
  return {
    id: row.id,
    date: normalizeYmd(row.date),
    startTime: normalizeHHMM(row.startTime),
    status: row.status,
    active: row.active === true || row.active === 1 || row.active === '1',
  };
}

function isOnVacation(vacations, date) {
  return (vacations || []).some((v) => {
    const s = normalizeYmd(v.startDate);
    const e = normalizeYmd(v.endDate);
    return s && e && s <= date && date <= e;
  });
}

/**
 * Decide qué citas crear para una recurrencia.
 *
 * @param {object} p
 * @param {string} p.frequency
 * @param {string} p.anchorDate   YYYY-MM-DD
 * @param {string} p.startTime    HH:MM
 * @param {string} p.endTime      HH:MM
 * @param {Array}  p.existingRows citas de la recurrencia ({id,date,startTime,status,active}),
 *                                al menos desde hoy − ventana.
 * @param {Array}  [p.vacations]  vacaciones aprobadas del profesional ({startDate,endDate})
 * @param {string} p.today        fecha civil AR YYYY-MM-DD
 * @param {string} p.nowTime      hora civil AR HH:MM
 * @param {number} [p.targetFutureCount=2] sesiones próximas a garantizar
 * @param {number} [p.maxSlots=12] tope de slots a examinar
 * @returns {{ toCreate: Array<{date,startTime,endTime}>, decisions: Array<{date,decision,rowId?}> }}
 */
function planRecurrenceSlots({
  frequency,
  anchorDate,
  startTime,
  endTime,
  existingRows = [],
  vacations = [],
  today,
  nowTime,
  targetFutureCount = DEFAULT_TARGET_FUTURE_COUNT,
  maxSlots = DEFAULT_MAX_SLOTS,
}) {
  const rule = getFrequencyRule(frequency);
  const anchor = normalizeYmd(anchorDate);
  const start = normalizeHHMM(startTime);
  const end = normalizeHHMM(endTime);
  const todayYmd = normalizeYmd(today);
  const now = normalizeHHMM(nowTime) || '00:00';

  if (!anchor || !start || !end || !todayYmd) {
    throw new Error('planRecurrenceSlots: anchorDate, startTime, endTime y today son obligatorios');
  }

  const rows = existingRows.map(normalizeRow).filter((r) => r.date && r.startTime);
  const byKey = new Map(rows.map((r) => [slotKey(r.date, r.startTime), r]));
  const liveRows = rows.filter(isLiveSession);
  const claimed = new Set();

  const toCreate = [];
  const decisions = [];
  let sessions = 0;
  let examined = 0;
  let k = firstSlotIndexOnOrAfter(anchor, frequency, todayYmd);

  while (sessions < targetFutureCount && examined < maxSlots) {
    const date = slotDateAt(anchor, frequency, k);
    k++;
    examined++;

    if (date === todayYmd && start <= now) {
      decisions.push({ date, decision: 'past_time' });
      continue;
    }

    const exact = byKey.get(slotKey(date, start));
    if (exact) {
      if (isLiveSession(exact)) {
        claimed.add(exact.id);
        sessions++;
        decisions.push({ date, decision: 'live', rowId: exact.id });
      } else {
        decisions.push({ date, decision: 'skipped', rowId: exact.id });
      }
      continue;
    }

    const nearby = liveRows
      .filter((r) => !claimed.has(r.id) && Math.abs(diffDays(r.date, date)) <= rule.coverWindowDays)
      .sort((a, b) => Math.abs(diffDays(a.date, date)) - Math.abs(diffDays(b.date, date)));
    if (nearby.length > 0) {
      claimed.add(nearby[0].id);
      sessions++;
      decisions.push({ date, decision: 'covered', rowId: nearby[0].id });
      continue;
    }

    if (isOnVacation(vacations, date)) {
      decisions.push({ date, decision: 'vacation' });
      continue;
    }

    toCreate.push({ date, startTime: start, endTime: end });
    sessions++;
    decisions.push({ date, decision: 'create' });
  }

  return { toCreate, decisions };
}

/**
 * Busca una sesión real de la recurrencia (que NO se va a mover) dentro de la ventana
 * del nuevo `nextDate`. Si existe, aplicar la agenda dejaría 2 sesiones en el mismo período.
 *
 * @returns {object|null} la fila en conflicto
 */
function findSamePeriodConflict({ frequency, nextDate, rows = [], excludeIds = [] }) {
  const rule = getFrequencyRule(frequency);
  const target = normalizeYmd(nextDate);
  const exclude = new Set(excludeIds.map(String));
  const candidates = rows
    .map((r) => ({ original: r, norm: normalizeRow(r) }))
    .filter(
      ({ norm }) =>
        norm.date &&
        isLiveSession(norm) &&
        !exclude.has(String(norm.id)) &&
        Math.abs(diffDays(norm.date, target)) <= rule.samePeriodWindowDays
    )
    .sort((a, b) => Math.abs(diffDays(a.norm.date, target)) - Math.abs(diffDays(b.norm.date, target)));
  return candidates.length > 0 ? candidates[0].original : null;
}

/**
 * Primer slot de la nueva serie (ancla = nextDate) que queda fuera de la ventana del conflicto.
 */
function suggestNextDateAfterConflict({ frequency, nextDate, conflictDate }) {
  const rule = getFrequencyRule(frequency);
  const target = normalizeYmd(nextDate);
  const conflict = normalizeYmd(conflictDate);
  for (let k = 0; k < 6; k++) {
    const d = slotDateAt(target, frequency, k);
    if (Math.abs(diffDays(d, conflict)) > rule.samePeriodWindowDays && d >= target) return d;
  }
  return slotDateAt(target, frequency, 1);
}

/**
 * Reparte las citas futuras existentes sobre la nueva serie (ancla = nextDate) al editar
 * la agenda: se MUEVEN, no se cancelan, así no quedan filas muertas ocupando slots.
 *
 * - Los slots cuya clave exacta está ocupada por una fila que no se puede tocar
 *   (`blockedKeys`) se saltean.
 * - Una cita que ya está sobre un slot destino se queda donde está.
 * - El resto se asigna en orden cronológico a los slots libres.
 *
 * @param {object} p
 * @param {string} p.frequency
 * @param {string} p.nextDate
 * @param {string} p.startTime
 * @param {Array}  p.futures       citas futuras scheduled de la recurrencia
 * @param {Set<string>} [p.blockedKeys] claves 'YYYY-MM-DD|HH:MM' no utilizables
 * @returns {Array<{ row: object, date: string }>}
 */
function assignFuturesToSlots({ frequency, nextDate, startTime, futures = [], blockedKeys = new Set() }) {
  const target = normalizeYmd(nextDate);
  const start = normalizeHHMM(startTime);
  const sorted = [...futures].sort((a, b) => {
    const ka = slotKey(normalizeYmd(a.date), normalizeHHMM(a.startTime));
    const kb = slotKey(normalizeYmd(b.date), normalizeHHMM(b.startTime));
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  const slots = [];
  for (let k = 0; slots.length < sorted.length && k < sorted.length + 52; k++) {
    const date = slotDateAt(target, frequency, k);
    if (!blockedKeys.has(slotKey(date, start))) slots.push(date);
  }

  const slotSet = new Set(slots);
  const kept = sorted.filter(
    (r) => normalizeHHMM(r.startTime) === start && slotSet.has(normalizeYmd(r.date))
  );
  const keptDates = new Set(kept.map((r) => normalizeYmd(r.date)));
  const freeSlots = slots.filter((d) => !keptDates.has(d));
  const movers = sorted.filter((r) => !kept.includes(r));

  const result = kept.map((row) => ({ row, date: normalizeYmd(row.date) }));
  movers.forEach((row, i) => {
    if (i < freeSlots.length) result.push({ row, date: freeSlots[i] });
  });
  return result.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

module.exports = {
  FREQUENCY_RULES,
  DEFAULT_TARGET_FUTURE_COUNT,
  DEFAULT_MAX_SLOTS,
  getFrequencyRule,
  normalizeYmd,
  normalizeHHMM,
  addDays,
  diffDays,
  addMonthsClamped,
  slotDateAt,
  firstSlotIndexOnOrAfter,
  seriesDatesFrom,
  slotKey,
  isLiveSession,
  planRecurrenceSlots,
  findSamePeriodConflict,
  suggestNextDateAfterConflict,
  assignFuturesToSlots,
};
