// Estadísticas de clientes (panel del dueño). Funciones PURAS: reciben un array de
// citas y la fecha de «ahora» ({ date: "2026-12-02", stamp: "2026-12-02 10:30" }) y
// no tocan el almacén. La carga de citas y las rutas están en handler.js.
//
// DEFINICIONES
//  · Visita = cita con kind "booking", status "confirmed", attendance distinto de
//    "absent" y ya pasada (fecha + hora de inicio < ahora). Ingreso de la visita =
//    lo cobrado en caja (pay.amount) o, si no hay cobro, el precio del servicio
//    (0 € si va incluida en la membresía: `included`).
//  · No presentado = cita pasada confirmada con attendance "absent", o cancelada
//    tarde (`late`). Nunca cuenta como visita ni entra en el ticket.
//  · Cliente (identidad) = correo en minúsculas; si es de invitado
//    (g.<móvil>@guest.nova.local) o no hay correo, el móvil (solo dígitos, con 34);
//    si `phones` (móvil → correo real, el índice `phone:`) lo une a una cuenta real,
//    se usa ese correo. Sin correo ni móvil válido, el nombre. Nombre: el último no vacío.
//  · Periodo = últimos N meses: desde el mismo día N meses atrás hasta hoy (ambos incluidos).
//  · Clientes activos = con al menos una visita en el periodo.
//  · visitsPerClientPerMonth = visitas del periodo / clientes activos / N.
//  · avgTicketPerVisit = ingreso de las visitas del periodo / visitas.
//  · avgSpendPerClientPerMonth = ingreso del periodo / clientes activos / N.
//  · noShows: nº de no presentados del periodo y pct = noShows / (visitas + noShows) × 100
//    (sobre las citas pasadas que se llegaron a esperar; las canceladas a tiempo no cuentan).
//  · Nuevo = cliente cuya PRIMERA visita (en las citas cargadas, hasta 24 meses atrás)
//    cae dentro del periodo. Vuelve a 30/60/90 días si tiene otra visita (fecha posterior)
//    a ≤ d días de la primera. Solo entran (`eligible`) los nuevos con la ventana ya cumplida
//    (primera visita + d ≤ hoy); `returned` = los que volvieron; pct = returned/eligible
//    (null si eligible = 0).
//  · frequency: para cada cliente activo, visitas del periodo / N, redondeado y limitado
//    a 1…4 (tramos «1», «2», «3», «4+»; quien viene menos de una vez al mes cae en «1»).
//    Se da nº de clientes y % por tramo (los % suman exactamente 100 si hay clientes).
//  · Cliente en la lista/ficha: visitas totales (todo lo cargado), media mensual = visitas
//    / meses entre su primera visita y hoy (mínimo 1), último día, gasto total y ticket medio.
import * as T from "./time.js";

export const HISTORY_MONTHS = 24;
const GUEST = /^g\.(\d+)@guest\.nova\.local$/;
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const cents = (n) => Math.round(n * 100) / 100;

export const phoneDigits = (s) => {
  let d = String(s || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  return d.length === 9 ? "34" + d : d;
};
export const isGuestMail = (e) => /@guest\.nova\.local$/i.test(String(e || ""));
const daysBetween = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);

// Mismo día de hace n meses (se ajusta al último día si el mes es más corto).
export function addMonths(date, n) {
  const [y, m, d] = date.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}
export const periodFrom = (today, months) => addMonths(today, -months);

const isPast = (b, now) => b.date + " " + b.start < now.stamp;
export const isVisit = (b, now) => b.kind === "booking" && b.status === "confirmed" && b.attendance !== "absent" && isPast(b, now);
export const isNoShow = (b, now) => b.kind === "booking" && isPast(b, now) && ((b.status === "confirmed" && b.attendance === "absent") || (b.status === "canceled" && !!b.late));
export const worth = (b) => (b.pay ? Number(b.pay.amount) || 0 : b.membership?.included ? 0 : Number(b.service?.price) || 0);

// Claves `phone:<dígitos>` que hay que consultar para unir invitados con cuentas reales.
export function phonesNeeded(bookings) {
  const s = new Set();
  for (const b of bookings) {
    const g = GUEST.exec(String(b.email || "").toLowerCase());
    const d = g ? g[1] : !b.email ? phoneDigits(b.phone) : "";
    if (d.length >= 9) s.add(d);
  }
  return [...s];
}

// Identidad de la cita. `phones`: { dígitos: correo } (solo se usan correos reales).
export function clientKey(b, phones = {}) {
  const email = String(b.email || "").trim().toLowerCase();
  const g = GUEST.exec(email);
  const digits = g ? g[1] : email ? "" : phoneDigits(b.phone);
  if (email && !g) return email;
  if (digits.length >= 9) {
    const real = String(phones[digits] || "").toLowerCase();
    return real && !isGuestMail(real) ? real : "tel:" + digits;
  }
  const name = String(b.name || "").trim().toLowerCase();
  return name ? "nombre:" + name : "";
}

const mode = (arr) => {
  const c = new Map();
  let best = null;
  for (const x of arr) {
    c.set(x, (c.get(x) || 0) + 1);
    if (best === null || c.get(x) > c.get(best)) best = x;
  }
  return best;
};

// Agrupa las citas por cliente. Devuelve Map clave → ficha interna (visits, noShows ordenados por fecha).
export function groupClients(bookings, now, phones = {}) {
  const map = new Map();
  for (const b of bookings) {
    if (b.kind !== "booking") continue;
    const visit = isVisit(b, now),
      absent = !visit && isNoShow(b, now);
    if (!visit && !absent) continue;
    const key = clientKey(b, phones);
    if (!key) continue;
    let c = map.get(key);
    if (!c) map.set(key, (c = { id: key, name: "", email: "", phone: "", visits: [], noShows: [] }));
    (visit ? c.visits : c.noShows).push(b);
  }
  const by = (a, b) => (a.date + a.start).localeCompare(b.date + b.start);
  for (const c of map.values()) {
    c.visits.sort(by);
    c.noShows.sort(by);
    const all = [...c.visits, ...c.noShows].sort(by);
    for (const b of all) {
      if (String(b.name || "").trim()) c.name = String(b.name).trim();
      if (b.email && !isGuestMail(b.email)) c.email = String(b.email).trim().toLowerCase();
      if (phoneDigits(b.phone).length >= 9) c.phone = phoneDigits(b.phone);
    }
    if (!c.phone && c.id.startsWith("tel:")) c.phone = c.id.slice(4);
  }
  return map;
}

// Estadísticas del periodo (últimos `months` meses hasta hoy).
export function periodStats(bookings, now, { months = 3, phones = {} } = {}) {
  const from = periodFrom(now.date, months);
  const inP = (b) => b.date >= from && b.date <= now.date;
  const groups = [...groupClients(bookings, now, phones).values()];
  let visits = 0,
    income = 0,
    noShows = 0,
    included = 0;
  const active = [];
  const fresh = []; // nuevos del periodo: su primera visita histórica cae dentro
  for (const c of groups) {
    const v = c.visits.filter(inP);
    noShows += c.noShows.filter(inP).length;
    if (!v.length) continue;
    visits += v.length;
    included += v.filter((b) => b.membership?.included).length;
    income += v.reduce((a, b) => a + worth(b), 0);
    active.push({ c, n: v.length });
    if (inP(c.visits[0])) fresh.push(c);
  }
  const n = active.length;

  const win = (d) => {
    const ok = fresh.filter((c) => T.addDays(c.visits[0].date, d) <= now.date);
    const back = ok.filter((c) => c.visits.some((b) => b.date > c.visits[0].date && daysBetween(c.visits[0].date, b.date) <= d));
    return { eligible: ok.length, returned: back.length, pct: ok.length ? round((back.length / ok.length) * 100, 0) : null };
  };

  const raw = [0, 0, 0, 0];
  for (const { n: k } of active) raw[Math.min(4, Math.max(1, Math.round(k / months))) - 1]++;
  // Porcentajes enteros que suman 100 (mayor resto).
  const exact = raw.map((x) => (n ? (x / n) * 100 : 0));
  const pcts = exact.map(Math.floor);
  let left = n ? 100 - pcts.reduce((a, b) => a + b, 0) : 0;
  [...exact.keys()].sort((a, b) => exact[b] - pcts[b] - (exact[a] - pcts[a]) || a - b).forEach((i) => left-- > 0 && pcts[i]++);
  const labels = ["1 vez al mes o menos", "2 veces al mes", "3 veces al mes", "4 veces al mes o más"];

  return {
    range: months,
    from,
    to: now.date,
    clients: n,
    visits,
    included,
    revenue: cents(income),
    visitsPerClientPerMonth: n ? round(visits / n / months) : 0,
    avgTicketPerVisit: visits ? cents(income / visits) : 0,
    avgSpendPerClientPerMonth: n ? cents(income / n / months) : 0,
    noShows: { count: noShows, pct: visits + noShows ? round((noShows / (visits + noShows)) * 100, 1) : 0 },
    retention: { new: fresh.length, d30: win(30), d60: win(60), d90: win(90) },
    frequency: raw.map((clients, i) => ({ key: i === 3 ? "4+" : String(i + 1), label: labels[i], clients, pct: pcts[i] })),
  };
}

// Una fila de la lista a partir de un cliente agrupado.
function rowOf(c, now) {
  const v = c.visits;
  const spent = cents(v.reduce((a, b) => a + worth(b), 0));
  const first = v[0]?.date;
  const months = first ? Math.max(1, daysBetween(first, now.date) / 30.44) : 1;
  return {
    id: c.id,
    name: c.name || c.email || "Cliente",
    email: c.email,
    phone: c.phone,
    visits: v.length,
    visitsPerMonth: v.length ? round(v.length / months) : 0,
    lastVisit: v.length ? v[v.length - 1].date : null,
    totalSpent: spent,
    avgTicket: v.length ? cents(spent / v.length) : 0,
    noShows: c.noShows.length,
  };
}

const plain = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// Lista de clientes, con buscador (nombre, correo o móvil, sin acentos) y por última visita.
export function clientList(bookings, now, { q = "", phones = {}, limit = 300 } = {}) {
  const term = plain(q).trim(),
    dig = term.replace(/\D/g, "");
  let rows = [...groupClients(bookings, now, phones).values()].map((c) => rowOf(c, now));
  if (term)
    rows = rows.filter((r) => plain(r.name).includes(term) || (r.email && plain(r.email).includes(term)) || (dig.length >= 3 && r.phone.includes(dig)));
  rows.sort((a, b) => (b.lastVisit || "").localeCompare(a.lastVisit || "") || a.name.localeCompare(b.name));
  return { total: rows.length, list: rows.slice(0, limit) };
}

// Ficha de un cliente (o null).
export function clientDetail(bookings, now, id, { phones = {} } = {}) {
  const c = groupClients(bookings, now, phones).get(String(id || "").trim().toLowerCase());
  if (!c) return null;
  const line = (b, state) => ({ id: b.id, date: b.date, start: b.start, service: b.service?.name || "", provider: b.provider?.name || "", price: state === "done" ? cents(worth(b)) : cents(Number(b.service?.price) || 0), included: !!b.membership?.included, state });
  const history = [...c.visits.map((b) => line(b, "done")), ...c.noShows.map((b) => line(b, b.status === "canceled" ? "late" : "absent"))].sort((a, b) => (b.date + b.start).localeCompare(a.date + a.start));
  const svc = mode(c.visits.map((b) => b.service?.name).filter(Boolean));
  const pro = mode(c.visits.map((b) => b.provider?.name).filter(Boolean));
  return {
    ...rowOf(c, now),
    firstVisit: c.visits[0]?.date || null,
    usualService: svc,
    usualProvider: pro,
    includedVisits: c.visits.filter((b) => b.membership?.included).length,
    history: history.slice(0, 100),
    noShowList: history.filter((h) => h.state !== "done"),
  };
}
