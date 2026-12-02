// Ventajas de liga que se aplican solas (ver LEAGUES en config.js). Funciones puras.
import { LEAGUES } from "./config.js";

// Liga que corresponde a unos puntos ganados (la misma regla que el ranking y la app).
export function leagueAt(earned) {
  const pts = Number(earned) || 0;
  let i = LEAGUES.length - 1;
  while (i > 0 && pts < LEAGUES[i].min) i--;
  return { ...LEAGUES[i], index: i };
}
// Lo que la tienda necesita de la liga del socio: { id, name, pct, early }.
export function leaguePerks(earned) {
  const lg = leagueAt(earned);
  const pct = Number(lg.shopDiscountPct);
  const early = Number(lg.dropEarlyHours);
  return { id: lg.id, name: lg.name, pct: pct > 0 && pct < 100 ? pct : 0, early: early > 0 ? early : 0 };
}
