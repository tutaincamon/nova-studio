// Datos de ejemplo para MODO_DEMO=1: que la app se vea «viva» al abrirla.
//
// AISLAMIENTO: con MODO_DEMO=1 store.js usa el prefijo «bnova-demo:» (o
// STORE_PREFIX si existe) y manda las claves compartidas con la tienda web a
// «bnova-demo:shared:…». Esta semilla solo escribe por ahí: nunca toca «bnova:*»
// ni «supply:*» / «preventa:*» reales. Sin MODO_DEMO=1 no hace nada.
//
// Es determinista (sin azar: todo sale de la fecha de hoy) e idempotente: la
// marca `demoseed:ready` evita sembrar dos veces. Si falla a medias no se
// marca y se reintenta en la siguiente petición. Se dispara en la primera
// petición a la API (ver handler.js), así que también corre en Vercel.
//
// Qué crea: ~10 clientes @demo.nova.test, 3 socios NOVA+, citas del mes
// anterior y del actual (las pasadas, cobradas; las próximas, por cobrar),
// algunas hechas por el equipo (by: "staff") y otras por la app (by: "client"),
// cancelaciones de la app (unas con su hueco ocupado después por otra cita) y
// 4 pedidos de la tienda de la app.
import { cmd, pipe, setJSON, demoOn } from "./store.js";
import { SERVICES, PROVIDERS, MEMBERSHIP } from "./config.js";
import * as T from "./time.js";
import * as M from "./membership.js";
import * as Sup from "./supply.js";

export const DEMO_DOMAIN = "@demo.nova.test";
const READY = "demoseed:ready";

const CLIENTS = [
  ["Jonay Suárez", "jonay"],
  ["Yeray Vega", "yeray"],
  ["Kevin Santana", "kevin"],
  ["Adrián Melián", "adrian"],
  ["Iván Rodríguez", "ivan"],
  ["Carlos Pérez", "carlos"],
  ["Aythami Díaz", "aythami"],
  ["Dani Cabrera", "dani"],
  ["Saúl Trujillo", "saul"],
  ["Néstor Batista", "nestor"],
].map(([name, id], i) => ({ name, email: id + DEMO_DOMAIN, no: 200 + i, ref: id.toUpperCase().slice(0, 5) + "D" + i }));
const MEMBERS = [0, 2, 5]; // índices de CLIENTS que son socios NOVA+

const shiftMonth = (key, n) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const open = (date) => ![0, 1].includes(T.weekday(date)); // domingo y lunes cierra
const minStamp = (a, b) => (a < b ? a : b);
const maxStamp = (a, b) => (a > b ? a : b);

// Las pruebas automáticas (node --test) parten de una base vacía: allí no se
// siembra sola; solo si se pide con { force: true } (ver test/demo-resumen.test.js).
let running = null;
export async function ensureDemoSeed({ force = false } = {}) {
  if (!demoOn() || (process.env.NODE_TEST_CONTEXT && !force)) return false;
  running ||= run().finally(() => (running = null));
  return running;
}

async function run() {
  if (await cmd("GET", READY)) return false;
  // Un solo sembrador a la vez (varias instancias serverless pueden llegar juntas).
  if ((await cmd("SET", "lock:demoseed", "1", "NX", "EX", 120)) !== "OK") return false;
  try {
    if (await cmd("GET", READY)) return false;
    await seed();
    await cmd("SET", READY, T.nowLocal().stamp);
    return true;
  } finally {
    await cmd("DEL", "lock:demoseed");
  }
}

async function seed() {
  const now = T.nowLocal();
  const today = now.date;
  const thisM = today.slice(0, 7);
  const prevM = shiftMonth(thisM, -1);
  const ops = [];
  const flush = async (all) => {
    while (ops.length >= (all ? 1 : 300)) await pipe(ops.splice(0, 300));
  };

  // ── Clientes ──
  for (const [i, c] of CLIENTS.entries()) {
    const u = { email: c.email, name: c.name, phone: "+34 600 000 0" + String(10 + i), no: c.no, created: T.addDays(today, -200 + i * 9) + " 10:00", verified: T.addDays(today, -120 + i * 5) + " 10:00", ref: c.ref, demo: true };
    ops.push(["SET", "user:" + c.email, JSON.stringify(u)], ["SADD", "users", c.email], ["SET", "refcode:" + c.ref, c.email]);
  }
  ops.push(["SET", "seq:member", String(200 + CLIENTS.length)]);

  // ── Citas ──
  let n = 0;
  const bookings = [];
  const svc = (id) => SERVICES.find((s) => s.id === id);
  const mk = (date, start, barber, client, serviceId, extra = {}) => {
    const s = svc(serviceId),
      p = PROVIDERS.find((x) => x.id === barber);
    const b = {
      id: "DM" + String(++n).padStart(5, "0"),
      kind: "booking",
      service: { id: s.id, name: s.name, price: s.price, duration: s.duration },
      provider: { id: p.id, name: p.name },
      date,
      start,
      end: T.toHHMM(T.toMin(start) + s.duration),
      status: "confirmed",
      attendance: date < today ? "done" : "unmarked",
      email: client.email,
      name: client.name,
      phone: "+34 600 000 000",
      by: "client",
      ...extra,
    };
    b.created ||= minStamp(T.addDays(date, -(1 + (n % 5))) + " 09:" + String(10 + (n % 40)), today + " 07:30");
    bookings.push(b);
    return b;
  };

  const SLOTS = ["10:00", "10:30", "11:00", "11:30", "12:00", "12:30", "13:00", "13:30", "16:00", "16:30", "17:00", "17:30", "18:00", "18:30", "19:00"];
  const days = [];
  for (let d = `${prevM}-01`; d <= T.addDays(today, 6); d = T.addDays(d, 1)) if (open(d)) days.push(d);
  const taken = new Set(); // barbero|fecha|hora
  const free = (barber, date, start) => !taken.has(`${barber}|${date}|${start}`);
  for (const [di, date] of days.entries()) {
    const sat = T.weekday(date) === 6;
    const slots = sat ? SLOTS.slice(0, 7) : SLOTS;
    for (const [bi, p] of PROVIDERS.entries()) {
      const per = 2 + ((di + bi) % 2); // 2 o 3 citas por barbero y día
      for (let k = 0; k < per; k++) {
        const start = slots[(di * 3 + bi * 5 + k * 4) % slots.length];
        if (!free(p.id, date, start)) continue;
        taken.add(`${p.id}|${date}|${start}`);
        const ci = (di + bi * 3 + k * 2) % CLIENTS.length;
        const sid = (di + k) % 3 === 0 ? "corte-barba" : "corte";
        // Una de cada cinco la apuntó el equipo a mano; el resto, la app.
        const by = (di + bi + k) % 5 === 4 ? "staff" : "client";
        mk(date, start, p.id, CLIENTS[ci], sid, by === "staff" ? { by } : {});
      }
    }
  }

  // Cancelaciones de la app: unas con su franja ocupada después por otra cita
  // (hueco recuperado) y otras que se quedan vacías.
  const monthDays = (m) => days.filter((d) => d.startsWith(m) && Number(d.slice(8)) >= 3).slice(2);
  const cancelPlan = [
    [prevM, 0, true],
    [prevM, 5, true],
    [prevM, 11, false],
    [thisM, 0, true],
    [thisM, 3, true],
    [thisM, 6, true],
    [thisM, 9, false],
  ];
  for (const [m, pos, recovered] of cancelPlan) {
    const list = monthDays(m);
    const date = list[Math.min(pos, list.length - 1)];
    if (!date) continue;
    const cand = bookings.find((b) => b.date === date && b.by === "client" && b.status === "confirmed" && !b.canceledAt);
    if (!cand) continue;
    const bounds = (m === thisM ? today + " 00:30" : `${prevM}-01 08:00`);
    const canceledAt = maxStamp(minStamp(T.addDays(date, -1) + " 12:00", today + " 00:30"), bounds);
    Object.assign(cand, { status: "canceled", canceledBy: "client", canceledAt, attendance: "unmarked" });
    if (recovered) {
      // Otra persona coge justo esa franja (mismo barbero, mismo día) unas horas después.
      const other = CLIENTS[(CLIENTS.findIndex((c) => c.email === cand.email) + 4) % CLIENTS.length];
      const created = maxStamp(minStamp(T.addDays(date, -1) + " 18:00", today + " 07:00"), canceledAt.slice(0, 11) + "13:00");
      mk(date, cand.start, cand.provider.id, other, cand.service.id, { created });
    }
  }

  // Cobros en caja de las citas ya pasadas (con la forma de pago alternada).
  let pi = 0;
  for (const b of bookings) {
    const idx = [
      ["SET", "bk:" + b.id, JSON.stringify(b)],
      ["SADD", "day:" + b.date, b.id],
      ["SADD", "ubk:" + b.email, b.id],
    ];
    if (b.status === "confirmed") idx.push(["HSET", `occ:${b.provider.id}:${b.date.slice(0, 7)}`, b.id, `${b.date}|${b.start}|${b.end}`]);
    if (b.status === "confirmed" && b.date < today) {
      const x = { id: "CD" + b.id.slice(2), provider: b.provider, items: [{ id: b.service.id, name: b.service.name, price: b.service.price }], amount: b.service.price, method: pi++ % 3 ? "tarjeta" : "efectivo", name: b.name, booking: b.id, date: b.date, time: b.end, created: b.date + " " + b.end, by: b.provider.id };
      b.pay = { id: x.id, amount: x.amount, method: x.method };
      idx[0] = ["SET", "bk:" + b.id, JSON.stringify(b)];
      idx.push(["SET", "pay:" + x.id, JSON.stringify(x)], ["SADD", "payday:" + x.date, x.id], ["SADD", "paymonth:" + x.date.slice(0, 7), x.id]);
    }
    ops.push(...idx);
    await flush();
  }

  // ── Cliente demo de liga alta (Estrella): compras de ropa que le dan puntos (4.200) ──
  // Sirve para ver el descuento de liga y el acceso anticipado. Entra con vip@demo.nova.test.
  const vip = { email: "vip" + DEMO_DOMAIN, name: "Marta Estrella", phone: "+34 600 000 099", no: 299, created: T.addDays(today, -300) + " 10:00", verified: T.addDays(today, -290) + " 10:00", ref: "MARTAD9", demo: true };
  const vp = { id: "SDEMOV1", email: vip.email, name: vip.name, amount: 2100, items: 40, points: 4200, date: T.addDays(today, -40), created: T.addDays(today, -40) + " 12:00", by: "demo" };
  ops.push(["SET", "user:" + vip.email, JSON.stringify(vip)], ["SADD", "users", vip.email], ["SET", "refcode:" + vip.ref, vip.email], ["SET", "sh:" + vp.id, JSON.stringify(vp)], ["SADD", "ush:" + vip.email, vp.id]);
  // Un drop de ejemplo: abre en 30 h (la liga Estrella lo compra desde hace 24 h antes: a las 6 h). Solo si no existe ya.
  const r0 = await Sup.leer({ ventas: 1 });
  if (!r0.prendas.some((p) => p.id === "sudadera-demo")) {
    const open = T.stampOfMs(Date.now() + 30 * 3600000);
    await Sup.guardarPrenda({ id: "sudadera-demo", nombre: "Sudadera", variante: "Negra (drop)", color: "negro", precio: 69, estado: "proximamente", tallas: ["M", "L", "XL"], foto: "sud-delante.jpg", descripcion: "Primer drop de invierno.", opensAt: open, stock: { M: 10, L: 10, XL: 10 } }, r0.prendas);
  }

  // ── Socios NOVA+ (suscripción simulada, como la de la demo de Stripe) ──
  const plan = M.planSnapshot(MEMBERSHIP.plans[0]);
  for (const [k, i] of MEMBERS.entries()) {
    const c = CLIENTS[i];
    const start = T.addDays(today, -(6 + k * 7));
    const sub = { email: c.email, name: c.name, plan, created: start, status: "active", demo: true, since: T.addDays(start, -30), periodStart: start, periodEnd: M.addMonths(start, 1), cancelAtPeriodEnd: false };
    await M.saveSub(sub);
    for (const at of [start, M.addMonths(start, -1)]) await M.recordRevenue({ id: `demo-${c.email}-${at}`, email: c.email, amount: plan.price, plan: plan.id, planName: plan.name, at, demo: true });
  }

  // ── Pedidos de la tienda de la app (3 este mes, 1 el anterior) ──
  const orders = [
    ["PDDEMO01", 5, 1, "camiseta-rosa", "L", 1, "entregado"],
    ["PDDEMO02", 3, 3, "camiseta-rosa", "XL", 2, "pagado"],
    ["PDDEMO03", 1, 6, "camiseta-rosa", "L", 1, "listo"],
    ["PDDEMO04", -15, 2, "camiseta-rosa", "XXL", 1, "entregado"],
  ];
  for (const [id, daysAgo, ci, prenda, talla, qty, estado] of orders) {
    const c = CLIENTS[ci];
    // Los del mes actual caen dentro del mes aunque hoy sea día 1 o 2.
    let date = daysAgo > 0 ? T.addDays(today, -Math.min(daysAgo, Number(today.slice(8)) - 1)) : T.addDays(`${thisM}-01`, daysAgo);
    const fecha = date + " 12:" + String(10 + ci * 3);
    const total = Math.round(47.5 * qty * 100) / 100;
    const item = { prenda, nombre: "Camiseta · Rosa", talla, cantidad: qty, base: 47.5, unit: 47.5, aplicado: "", importe: total };
    const v = await Sup.apuntarVenta({ id: "V" + id.slice(2), fecha, canal: "app", pedido: id, prenda, nombre: item.nombre, talla, cantidad: qty, importe: total, cliente: c.name, email: c.email, por: "cliente" });
    const o = {
      id,
      created: fecha,
      email: c.email,
      name: c.name,
      phone: "",
      items: [item],
      subtotal: total,
      discountPct: 0,
      total,
      pay: "demo",
      entrega: "local",
      booking: "",
      note: "",
      estado,
      history: [{ estado: "pendiente", at: fecha, by: "cliente" }, { estado: "pagado", at: fecha, by: "demo" }],
      paidAt: fecha,
      paidBy: "demo",
      ventas: [v.id],
    };
    ops.push(["SET", "sord:" + id, JSON.stringify(o)], ["SADD", "sordall", id], ["SADD", "usord:" + c.email, id]);
  }
  await flush(true);
  await setJSON("demoseed:info", { at: now.stamp, clients: CLIENTS.length, bookings: bookings.length });
}
