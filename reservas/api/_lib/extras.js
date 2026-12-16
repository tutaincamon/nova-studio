// Extras de una reserva (barba, cejas…). Funciones puras: el servidor es quien
// decide precio y minutos desde EXTRAS (config.js); del cliente solo se lee la
// lista de ids.
import { EXTRAS } from "./config.js";

// ¿El servicio ya incluye la barba? Por el campo `includesBeard` o, si el servicio
// viene de la base de datos con una versión vieja, por su id o su nombre.
export const hasBeard = (s) => !!s && (s.includesBeard === true || /barba/i.test(`${s.id} ${s.name}`));

// Extras que se pueden ofrecer con ese servicio.
export const extrasFor = (s) => EXTRAS.filter((e) => !(e.id === "barba" && hasBeard(s)));

// Valida ids de extras. Devuelve { list: [{id,name,price,minutes}], total, minutes }
// o { error } con el motivo (id desconocido, repetido, barba con corte y barba…).
export function readExtras(ids, s) {
  if (ids == null || (Array.isArray(ids) && !ids.length)) return { list: [], total: 0, minutes: 0 };
  if (!Array.isArray(ids)) return { error: "Los extras no son válidos." };
  if (ids.length > EXTRAS.length) return { error: "Hay demasiados extras." };
  const seen = new Set(),
    list = [];
  for (const id of ids) {
    const e = typeof id === "string" ? EXTRAS.find((x) => x.id === id) : null;
    if (!e) return { error: "Hay un extra que no existe." };
    if (seen.has(e.id)) return { error: "Hay un extra repetido." };
    seen.add(e.id);
    if (!extrasFor(s).some((x) => x.id === e.id)) return { error: `«${e.name}» ya va incluido en ese servicio.` };
    list.push({ id: e.id, name: e.name, price: e.price, minutes: Math.max(0, Math.round(Number(e.minutes) || 0)) });
  }
  return { list, total: Math.round(list.reduce((a, e) => a + e.price, 0) * 100) / 100, minutes: list.reduce((a, e) => a + e.minutes, 0) };
}
