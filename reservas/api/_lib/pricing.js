// Precios rebajados, SOLO A LA BAJA y configurables por el dueño. Funciones puras.
//
// Dos tipos de rebaja sobre el precio del SERVICIO:
//  · «offpeak»    franjas flojas (días de la semana + desde/hasta).
//  · «lastminute» una única rebaja si la cita empieza dentro de ≤ N horas (sin escaleras).
// Si coinciden, se aplica solo la mayor (no se acumulan). Topes: descuento máximo
// 50 % y el precio nunca baja del 50 % del base ni sube del base.
// Decisión: la rebaja NO afecta a los extras (se cobran siempre a su precio).
// Tampoco se acumula con la membresía (una cita incluida ya va a 0 €): el
// llamador no aplica rebaja a esas citas. Es lo mejor para el cliente sin sumar promos.
import { minutesUntil, weekday } from "./time.js";

export const MAX_PCT = 50; // descuento máximo (% del precio base)
export const MIN_FRACTION = 1 - MAX_PCT / 100; // el precio nunca baja de esta parte del base

export const DEFAULTS = {
  enabled: false,
  // Franjas flojas: martes a jueves por la mañana (coherente con POINTS.boost.offpeak).
  offpeak: { enabled: true, type: "pct", value: 15, slots: [{ days: [2, 3, 4], from: "10:00", to: "13:00" }] },
  // Última hora: apagada. Una sola rebaja moderada si la cita empieza en ≤ hoursBefore horas.
  lastMinute: { enabled: false, hoursBefore: 3, type: "pct", value: 10 },
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const cents = (n) => Math.round(n * 100) / 100;
const clone = (x) => JSON.parse(JSON.stringify(x));

// Valida la entrada del dueño (estricta): lanza Error con un mensaje en español.
// Devuelve la config limpia, completa y sin campos extra.
export function validate(input) {
  const bad = (m) => {
    throw new Error(m);
  };
  if (!input || typeof input !== "object" || Array.isArray(input)) bad("Los precios rebajados no son válidos.");
  const bool = (v, name) => (typeof v === "boolean" ? v : bad(`«${name}» tiene que ser sí o no.`));
  const rule = (r, name, withSlots) => {
    if (!r || typeof r !== "object") bad(`Falta la rebaja de ${name}.`);
    const type = r.type;
    if (type !== "pct" && type !== "eur") bad(`El tipo de rebaja de ${name} es % o €.`);
    const value = typeof r.value === "number" ? r.value : Number(String(r.value ?? "").replace(",", "."));
    if (!Number.isFinite(value)) bad(`El valor de la rebaja de ${name} no es un número.`);
    if (type === "pct" && (value < 1 || value > MAX_PCT)) bad(`La rebaja de ${name} va del 1 al ${MAX_PCT} %.`);
    if (type === "eur" && (value < 0.5 || value > 50)) bad(`La rebaja de ${name} va de 0,50 a 50 €.`);
    return { enabled: bool(r.enabled, name), type, value: cents(value) };
  };
  const off = rule(input.offpeak, "horas flojas");
  const slots = input.offpeak.slots;
  if (!Array.isArray(slots) || slots.length > 14) bad("Las franjas flojas no son válidas (máximo 14).");
  off.slots = slots.map((s) => {
    const days = s?.days;
    if (!Array.isArray(days) || !days.length || days.length > 7 || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6) || new Set(days).size !== days.length)
      bad("Cada franja necesita días válidos (0 = domingo … 6 = sábado, sin repetir).");
    if (!HHMM.test(String(s.from)) || !HHMM.test(String(s.to)) || s.from >= s.to) bad("Cada franja necesita una hora «desde» anterior a «hasta» (HH:MM).");
    return { days: [...days].sort((a, b) => a - b), from: s.from, to: s.to };
  });
  if (off.enabled && !off.slots.length) bad("Añade al menos una franja o apaga las horas flojas.");
  const last = rule(input.lastMinute, "última hora");
  const hb = input.lastMinute.hoursBefore;
  if (!Number.isInteger(hb) || hb < 1 || hb > 24) bad("«Horas antes» va de 1 a 24 (número entero).");
  last.hoursBefore = hb;
  return { enabled: bool(input.enabled, "Activar precios rebajados"), offpeak: off, lastMinute: { enabled: last.enabled, hoursBefore: last.hoursBefore, type: last.type, value: last.value } };
}

// Lo guardado en la base de datos, o los valores por defecto (apagado). Si lo guardado no
// pasa la validación (editado a mano, versión vieja), se vuelve a los valores por defecto.
export function normalize(saved) {
  if (!saved) return clone(DEFAULTS);
  try {
    return validate(saved);
  } catch {
    return clone(DEFAULTS);
  }
}

const amountOf = (rule, base) => {
  const raw = rule.type === "pct" ? (base * rule.value) / 100 : rule.value;
  return cents(Math.min(Math.max(raw, 0), base * (1 - MIN_FRACTION)));
};

// Rebaja para una cita de precio base `base` ese día y hora de inicio.
// Devuelve { kind, amount, price } o null si no hay rebaja.
// `minsUntil` (opcional) = minutos que faltan para la cita; por defecto se calcula con el reloj.
export function discountFor(cfg, base, date, start, minsUntil) {
  base = Number(base);
  if (!cfg?.enabled || !(base > 0) || !date || !HHMM.test(String(start))) return null;
  let best = null;
  const take = (kind, amount) => {
    if (amount > 0 && (!best || amount > best.amount)) best = { kind, amount };
  };
  const o = cfg.offpeak;
  if (o?.enabled) {
    const day = weekday(date);
    if ((o.slots || []).some((s) => (s.days || []).includes(day) && start >= s.from && start < s.to)) take("offpeak", amountOf(o, base));
  }
  const l = cfg.lastMinute;
  if (l?.enabled) {
    const m = minsUntil ?? minutesUntil(date, start);
    if (m >= 0 && m <= l.hoursBefore * 60) take("lastminute", amountOf(l, base));
  }
  if (!best) return null;
  return { ...best, price: cents(Math.min(base, Math.max(base - best.amount, base * MIN_FRACTION))) };
}
