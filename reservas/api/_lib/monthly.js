// Ranking del mes del Club: cuentas de fechas y puestos (sin acceso a la base de datos).
// Los puntos del mes salen SIEMPRE de movimientos con fecha (citas cobradas, ropa, amigos, bienvenida);
// nunca se acumulan a mano, así que se pueden recalcular en cualquier momento.
import * as T from "./time.js";

export const monthOf = (date) => String(date).slice(0, 7);
export const shiftMonth = (m, n) => {
  const [y, mo] = m.split("-").map(Number);
  const i = y * 12 + (mo - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
};
const firstDay = (m) => m + "-01";
// Días que quedan del mes (hoy incluido): el último día de mes devuelve 1.
export const daysLeft = (date) => Math.round((T.absMin(firstDay(shiftMonth(monthOf(date), 1)), "00:00") - T.absMin(date, "00:00")) / 1440);

// Un movimiento fechado → { month, min } con `min` = minutos desde el inicio de su mes.
export function stampInfo(stamp) {
  const [date, hhmm = "00:00"] = String(stamp).split(" ");
  const month = monthOf(date);
  return { month, min: T.absMin(date, /^\d\d:\d\d$/.test(hhmm) ? hhmm : "00:00") - T.absMin(firstDay(month), "00:00") };
}

// Puntos por mes a partir de movimientos [{ when: "AAAA-MM-DD HH:MM", pts }].
// Devuelve { "2026-12": [puntos, minuto del último movimiento] }: el último movimiento es
// cuando alcanzó su total, y es lo que desempata (gana quien llegó antes). Solo meses con puntos > 0.
export function byMonth(moves) {
  const out = {};
  for (const mv of moves) {
    if (!mv.when || !(mv.pts > 0)) continue;
    const { month, min } = stampInfo(mv.when);
    const x = (out[month] ||= [0, 0]);
    x[0] += mv.pts;
    x[1] = Math.max(x[1], min);
  }
  return out;
}
// Solo se guardan los 3 últimos meses con datos (el actual, el anterior y uno de margen).
export const lastMonths = (m, n = 3) => Object.fromEntries(Object.keys(m).sort().slice(-n).map((k) => [k, m[k]]));

// Nota en la lista ordenada: puntos × K + (K−1 − minuto). A igualdad de puntos, sube el que llegó antes.
const K = 100000;
export const score = (pts, min) => pts * K + (K - 1 - Math.min(min, K - 1));
export const pointsOfScore = (s) => Math.floor(Number(s) / K);

// Ganadores de un mes: `rows` = [{ email, pts, … }] ya ordenadas (mejor primero).
// Solo cuentan los que llegan a `minPoints`; el puesto 1..n sale de la posición (el desempate ya está en el orden).
export function pickWinners(rows, prizes, minPoints) {
  const places = [...prizes].sort((a, b) => a.place - b.place);
  const eligible = rows.filter((r) => r.pts >= minPoints);
  return places.flatMap((pz) => (eligible[pz.place - 1] ? [{ place: pz.place, prize: pz, ...eligible[pz.place - 1] }] : []));
}
