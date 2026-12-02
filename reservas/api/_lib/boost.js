// Puntos extra del Club (ver POINTS.boost en config.js). Funciones puras: sin base de datos.
import { POINTS } from "./config.js";
import { weekday } from "./time.js";

const B = () => POINTS.boost || {};
const hhmm = (s) => /^\d{2}:\d{2}$/.test(String(s || ""));

// Regla de horas flojas que aplica a esa fecha y hora de inicio (la de mayor mult), o null.
export function offpeakRule(date, start) {
  const b = B();
  if (!date || !hhmm(start) || (b.since && date < b.since)) return null;
  const day = weekday(date);
  let best = null;
  for (const r of b.offpeak || []) {
    const mult = Number(r.mult);
    if (!(mult > 1) || !(r.days || []).includes(day) || !hhmm(r.from) || !hhmm(r.to)) continue;
    if (start >= r.from && start < r.to && (!best || mult > best.mult)) best = { mult, label: r.label || `×${mult} puntos` };
  }
  return best;
}
// Regla premium del servicio (por id) o null. `date` solo sirve para respetar `since`.
export function premiumRule(serviceId, date) {
  const b = B(),
    r = (b.premiumServices || {})[serviceId];
  if (!r || (b.since && date && date < b.since)) return null;
  const mult = Number(r.mult) > 0 ? Number(r.mult) : 1,
    extra = Math.max(0, Math.round(Number(r.extra) || 0));
  return mult === 1 && !extra ? null : { mult, extra, label: r.label || "Premium" };
}
// Puntos de una cita: precio × perEuro × (horas flojas) × (premium) + extra premium.
// Devuelve { pts, mult (solo horas flojas), tags: ["×2 horas flojas", "Premium"] }.
export function bookingPoints(price, serviceId, date, start) {
  const base = price * POINTS.perEuro,
    off = offpeakRule(date, start),
    pr = premiumRule(serviceId, date),
    tags = [];
  let pts = base;
  if (off) (pts *= off.mult), tags.push(off.label);
  if (pr) (pts = pts * pr.mult + pr.extra), tags.push(pr.label);
  return { pts: Math.round(pts), mult: off?.mult || 1, tags };
}
// Puntos de una compra de ropa.
export function shopPoints(amount) {
  const m = Number(B().shopMult) > 1 ? Number(B().shopMult) : 1;
  return Math.round(amount * POINTS.perEuro * m);
}
// Frase corta para el cliente, generada desde la config (no miente si cambia).
const DAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
export function boostText() {
  const b = B(),
    out = [];
  for (const r of b.offpeak || []) {
    const days = [...new Set(r.days || [])].sort((a, c) => ((a + 6) % 7) - ((c + 6) % 7));
    if (!(Number(r.mult) > 1) || !days.length) continue;
    const idx = days.map((d) => (d + 6) % 7);
    const run = idx.every((x, i) => !i || x === idx[i - 1] + 1);
    const names = run && days.length > 2 ? `${DAYS[days[0]]} a ${DAYS[days[days.length - 1]]}` : days.map((d) => DAYS[d]).join(", ").replace(/, ([^,]+)$/, " y $1");
    const when = r.from === "00:00" ? `antes de las ${r.to}` : r.to >= "23:59" ? `desde las ${r.from}` : `de ${r.from} a ${r.to}`;
    const m = Number(r.mult);
    out.push(`Reserva ${names} ${when} y ganas ${m === 2 ? "el doble de" : "×" + m} puntos.`);
  }
  return out;
}
