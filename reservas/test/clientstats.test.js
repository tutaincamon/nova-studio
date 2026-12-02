// Estadísticas de clientes: funciones puras (api/_lib/clientstats.js) y rutas del dueño.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import handler from "../api/handler.js";
import { cmd, pipe } from "../api/_lib/store.js";
import * as T from "../api/_lib/time.js";
import * as CS from "../api/_lib/clientstats.js";

const NOW = { date: "2026-12-02", time: "12:00", stamp: "2026-12-02 12:00" };
let n = 0;
const bk = (date, who = {}, extra = {}) => ({
  id: "S" + ++n,
  kind: "booking",
  status: "confirmed",
  attendance: "done",
  date,
  start: "10:00",
  end: "10:30",
  service: { id: "corte", name: "Corte de pelo", price: 15, duration: 30 },
  provider: { id: "airam", name: "Airam" },
  email: "ana@x.es",
  name: "Ana",
  phone: "",
  ...who,
  ...extra,
});
const ago = (days) => T.addDays(NOW.date, -days);

describe("clientstats (funciones puras)", () => {
  test("media mensual, ticket y gasto medio del periodo", () => {
    // Ana: 6 visitas en 3 meses; Beto: 3 → 9 visitas, 2 clientes, 3 meses.
    const list = [
      ...[5, 20, 40, 60, 75, 85].map((d) => bk(ago(d), { email: "ana@x.es" })),
      ...[10, 30, 50].map((d) => bk(ago(d), { email: "beto@x.es", name: "Beto" }, { service: { id: "cb", name: "Corte y barba", price: 25, duration: 45 } })),
    ];
    const s = CS.periodStats(list, NOW, { months: 3 });
    assert.equal(s.clients, 2);
    assert.equal(s.visits, 9);
    assert.equal(s.visitsPerClientPerMonth, 1.5);
    assert.equal(s.revenue, 6 * 15 + 3 * 25);
    assert.equal(s.avgTicketPerVisit, 18.33);
    assert.equal(s.avgSpendPerClientPerMonth, 27.5);
    assert.equal(CS.periodFrom("2026-12-02", 3), "2026-09-02");
    assert.equal(CS.periodFrom("2026-05-31", 3), "2026-02-28");
  });

  test("el cobro de caja manda sobre el precio; las incluidas en membresía valen 0 €", () => {
    const list = [bk(ago(3), {}, { pay: { amount: 12 } }), bk(ago(6), {}, { membership: { included: true } }), bk(ago(9))];
    const s = CS.periodStats(list, NOW, { months: 1 });
    assert.equal(s.revenue, 12 + 0 + 15);
    assert.equal(s.included, 1);
    assert.equal(s.avgTicketPerVisit, 9);
  });

  test("no cuentan: canceladas, no presentados, futuras ni bloqueos", () => {
    const list = [
      bk(ago(2)),
      bk(ago(3), {}, { status: "canceled" }),
      bk(ago(4), {}, { attendance: "absent" }),
      bk(ago(5), {}, { status: "canceled", late: true }),
      bk(T.addDays(NOW.date, 2)),
      bk(NOW.date, {}, { start: "18:00" }), // hoy, aún no ha empezado
      { ...bk(ago(6)), kind: "block" },
    ];
    const s = CS.periodStats(list, NOW, { months: 1 });
    assert.equal(s.visits, 1);
    assert.equal(s.revenue, 15);
    assert.equal(s.avgTicketPerVisit, 15);
    // No presentados: el «absent» y la cancelada tarde, aparte; 2 de 3 citas esperadas.
    assert.equal(s.noShows.count, 2);
    assert.equal(s.noShows.pct, 66.7);
    const d = CS.clientDetail(list, NOW, "ana@x.es");
    assert.equal(d.visits, 1);
    assert.deepEqual(d.noShowList.map((h) => h.state).sort(), ["absent", "late"]);
  });

  test("retención 30/60/90 solo con ventanas cumplidas; pct null si no hay elegibles", () => {
    const list = [
      // Antigua: su primera visita es de hace un año, no es nueva.
      bk(ago(300), { email: "vieja@x.es", name: "Vieja" }),
      bk(ago(20), { email: "vieja@x.es", name: "Vieja" }),
      // N1: primera hace 100 días, vuelve a los 25 → vuelve en 30, 60 y 90.
      bk(ago(100), { email: "n1@x.es", name: "N1" }),
      bk(ago(75), { email: "n1@x.es", name: "N1" }),
      // N2: primera hace 80, vuelve a los 50 → no en 30, sí en 60 y 90 (esta última aún sin cumplir: 80 < 90).
      bk(ago(80), { email: "n2@x.es", name: "N2" }),
      bk(ago(30), { email: "n2@x.es", name: "N2" }),
      // N3: primera hace 70, nunca vuelve.
      bk(ago(70), { email: "n3@x.es", name: "N3" }),
      // N4: primera hace 10: ninguna ventana cumplida.
      bk(ago(10), { email: "n4@x.es", name: "N4" }),
    ];
    const r = CS.periodStats(list, NOW, { months: 6 }).retention;
    assert.equal(r.new, 4);
    assert.deepEqual(r.d30, { eligible: 3, returned: 1, pct: 33 });
    assert.deepEqual(r.d60, { eligible: 3, returned: 2, pct: 67 });
    assert.deepEqual(r.d90, { eligible: 1, returned: 1, pct: 100 });
    const none = CS.periodStats([bk(ago(5))], NOW, { months: 1 }).retention;
    assert.equal(none.new, 1);
    assert.deepEqual(none.d30, { eligible: 0, returned: 0, pct: null });
  });

  test("tramos de frecuencia 1, 2, 3 y 4+ con porcentajes que suman 100", () => {
    const mk = (email, count) => Array.from({ length: count }, (_, i) => bk(ago(2 + i * 3), { email, name: email }));
    // En 1 mes: a=1, b=2, c=3, d=4, e=6 visitas (cae en 4+), f=1.
    const list = [...mk("a@x.es", 1), ...mk("b@x.es", 2), ...mk("c@x.es", 3), ...mk("d@x.es", 4), ...mk("e@x.es", 6), ...mk("f@x.es", 1)];
    const f = CS.periodStats(list, NOW, { months: 1 }).frequency;
    assert.deepEqual(f.map((x) => [x.key, x.clients]), [["1", 2], ["2", 1], ["3", 1], ["4+", 2]]);
    assert.equal(f.reduce((a, x) => a + x.pct, 0), 100);
    // Sin clientes: todo a 0 y la media a 0.
    const empty = CS.periodStats([], NOW, { months: 3 });
    assert.equal(empty.clients, 0);
    assert.equal(empty.visitsPerClientPerMonth, 0);
    assert.equal(empty.frequency.reduce((a, x) => a + x.pct, 0), 0);
    // En 3 meses, 3 visitas = 1 al mes.
    assert.equal(CS.periodStats(mk("a@x.es", 3), NOW, { months: 3 }).frequency[0].clients, 1);
  });

  test("identidad: correo en minúsculas, móvil si no hay correo y unión invitado + cuenta real", () => {
    const list = [
      bk(ago(2), { email: "Ana@X.es", name: "Ana" }),
      bk(ago(4), { email: "ana@x.es", name: "Ana María" }),
      // Invitado con el móvil de Luis, que tiene cuenta real (índice phone:).
      bk(ago(6), { email: "g.34611222333@guest.nova.local", name: "Luis", phone: "611 222 333" }),
      bk(ago(8), { email: "luis@x.es", name: "Luis Pérez", phone: "" }),
      // Invitado sin cuenta real: un cliente por su móvil.
      bk(ago(3), { email: "g.34699888777@guest.nova.local", name: "Turista", phone: "699 888 777" }),
      bk(ago(5), { email: "", name: "Turista 2", phone: "+34 699 888 777" }),
      // Sin correo ni móvil: por nombre.
      bk(ago(7), { email: "", name: "Sin Datos", phone: "" }),
    ];
    const phones = { 34611222333: "luis@x.es" };
    assert.deepEqual(CS.phonesNeeded(list).sort(), ["34611222333", "34699888777"]);
    const all = CS.clientList(list, NOW, { phones }).list;
    assert.equal(all.length, 4);
    const ana = all.find((c) => c.id === "ana@x.es");
    assert.equal(ana.visits, 2);
    assert.equal(ana.name, "Ana"); // el último no vacío (la más reciente)
    const luis = all.find((c) => c.id === "luis@x.es");
    assert.equal(luis.visits, 2);
    assert.equal(luis.phone, "34611222333");
    const tur = all.find((c) => c.id === "tel:34699888777");
    assert.equal(tur.visits, 2);
    assert.equal(tur.email, ""); // el correo de invitado no se enseña
    assert.ok(all.find((c) => c.id === "nombre:sin datos"));
    // Sin el índice, el invitado y la cuenta real son dos clientes.
    assert.equal(CS.clientList(list, NOW).total, 5);
  });

  test("lista: buscador sin acentos (nombre, correo, móvil) y orden por última visita", () => {
    const list = [
      bk(ago(9), { email: "jose@x.es", name: "José Ángel", phone: "600 111 222" }),
      bk(ago(1), { email: "maria@x.es", name: "María", phone: "600 333 444" }),
      bk(ago(4), { email: "pepe@y.es", name: "Pepe" }),
    ];
    assert.deepEqual(CS.clientList(list, NOW).list.map((c) => c.name), ["María", "Pepe", "José Ángel"]);
    assert.deepEqual(CS.clientList(list, NOW, { q: "jose angel" }).list.map((c) => c.name), ["José Ángel"]);
    assert.deepEqual(CS.clientList(list, NOW, { q: "MARÍA" }).list.map((c) => c.name), ["María"]);
    assert.deepEqual(CS.clientList(list, NOW, { q: "@y.es" }).list.map((c) => c.name), ["Pepe"]);
    assert.deepEqual(CS.clientList(list, NOW, { q: "333 444" }).list.map((c) => c.name), ["María"]);
    assert.equal(CS.clientList(list, NOW, { q: "zzz" }).total, 0);
  });

  test("ficha: habituales, gasto, ticket y media mensual del cliente", () => {
    const list = [
      bk(ago(60), {}, { provider: { id: "noa", name: "Noah" } }),
      bk(ago(30), {}, { provider: { id: "noa", name: "Noah" } }),
      bk(ago(10), {}, { service: { id: "cb", name: "Corte y barba", price: 25, duration: 45 }, provider: { id: "noa", name: "Noah" } }),
      bk(ago(2)),
    ];
    const d = CS.clientDetail(list, NOW, "ANA@x.es");
    assert.equal(d.visits, 4);
    assert.equal(d.totalSpent, 70);
    assert.equal(d.avgTicket, 17.5);
    assert.equal(d.usualService, "Corte de pelo");
    assert.equal(d.usualProvider, "Noah");
    assert.equal(d.lastVisit, ago(2));
    assert.equal(d.firstVisit, ago(60));
    assert.equal(d.visitsPerMonth, 2.03); // 4 visitas en 60 días (≈1,97 meses)
    assert.equal(d.history[0].date, ago(2));
    assert.equal(CS.clientDetail(list, NOW, "nadie@x.es"), null);
  });
});

// ── Rutas ──────────────────────────────────────────────────────────────────
let ipn = 0;
function http(method, route, { cookie, body } = {}) {
  const hdrs = new Map();
  let status = 200,
    out = "";
  const req = { method, url: "/api/handler?route=" + route, headers: { "content-type": "application/json", "x-forwarded-for": "198.51.105." + (++ipn % 250), host: "nova.test", ...(cookie ? { cookie } : {}) }, body: body ?? (method === "POST" ? {} : undefined) };
  const res = { setHeader: (k, v) => hdrs.set(String(k).toLowerCase(), v), getHeader: (k) => hdrs.get(String(k).toLowerCase()), end: (b) => (out = b == null ? "" : String(b)) };
  Object.defineProperty(res, "statusCode", { get: () => status, set: (v) => (status = v) });
  return handler(req, res).then(() => {
    let json = null;
    try {
      json = out ? JSON.parse(out) : null;
    } catch {}
    return { status, json };
  });
}
async function staff(provider) {
  const hdrs = new Map();
  const req = { method: "POST", url: "/api/handler?route=staff/login", headers: { "content-type": "application/json", "x-forwarded-for": "198.51.105.250", host: "nova.test" }, body: { provider, pin: "1234" } };
  const res = { setHeader: (k, v) => hdrs.set(String(k).toLowerCase(), v), getHeader: (k) => hdrs.get(String(k).toLowerCase()), end: () => {}, statusCode: 200 };
  await handler(req, res);
  return [].concat(hdrs.get("set-cookie")).find((c) => c.startsWith("nova_staff=")).split(";")[0];
}

describe("rutas staff/stats", () => {
  const today = T.nowLocal().date;
  const put = (b) => pipe([["SET", "bk:" + b.id, JSON.stringify(b)], ["SADD", "day:" + b.date, b.id]]);
  const base = (id, daysAgo, who, extra = {}) => ({ id, kind: "booking", status: "confirmed", attendance: "done", date: T.addDays(today, -daysAgo), start: "09:00", end: "09:30", service: { id: "corte", name: "Corte de pelo", price: 15, duration: 30 }, provider: { id: "airam", name: "Airam Marrero" }, ...who, ...extra });
  const NOMBRE = { email: "ñandú@clientes.test", name: "Ñandú <b>Rojo</b>", phone: "+34 612 345 678" };

  test("solo el dueño (401 sin sesión, 403 a un barbero)", async () => {
    const ehedey = await staff("ehedey");
    for (const r of ["staff/stats", "staff/stats/clients", "staff/stats/client&id=x"]) {
      assert.equal((await http("GET", r)).status, 401);
      assert.equal((await http("GET", r, { cookie: ehedey })).status, 403);
    }
  });

  test("range: 3 por defecto, 1/3/6 válidos y lo demás 400", async () => {
    const cookie = await staff("airam");
    const d = await http("GET", "staff/stats", { cookie });
    assert.equal(d.status, 200);
    assert.equal(d.json.range, 3);
    assert.equal(d.json.visits, 0);
    for (const r of [1, 3, 6]) assert.equal((await http("GET", "staff/stats&range=" + r, { cookie })).json.range, r);
    for (const r of ["2", "0", "12", "abc", ""]) assert.equal((await http("GET", "staff/stats&range=" + r, { cookie })).status, 400, r);
  });

  test("estadísticas, lista, buscador y ficha con citas reales del almacén", async () => {
    const cookie = await staff("airam");
    await put(base("RC1", 40, NOMBRE));
    await put(base("RC2", 10, NOMBRE, { pay: { amount: 20 } }));
    await put(base("RC3", 5, NOMBRE, { attendance: "absent" }));
    // Un invitado con el móvil de la cuenta anterior: se une a ella.
    await cmd("SET", "phone:34612345678", NOMBRE.email);
    await put(base("RC4", 3, { email: "g.34612345678@guest.nova.local", name: "Ñandú", phone: "612 345 678" }, { provider: { id: "noa", name: "Noah" } }));
    await put(base("RC5", 2, { email: "otra@clientes.test", name: "Otra Persona" }));

    const s = (await http("GET", "staff/stats&range=3", { cookie })).json;
    assert.equal(s.clients, 2);
    assert.equal(s.visits, 4);
    assert.equal(s.revenue, 15 + 20 + 15 + 15);
    assert.equal(s.noShows.count, 1);
    assert.equal(s.retention.new, 2);

    const list = (await http("GET", "staff/stats/clients", { cookie })).json;
    assert.equal(list.total, 2);
    assert.equal(list.list[0].name, "Otra Persona"); // la más reciente primero
    const q = (await http("GET", "staff/stats/clients&q=" + encodeURIComponent("nandu"), { cookie })).json;
    assert.equal(q.total, 1);
    assert.equal(q.list[0].visits, 3);
    assert.equal((await http("GET", "staff/stats/clients&q=" + encodeURIComponent("612345"), { cookie })).json.total, 1);
    assert.equal((await http("GET", "staff/stats/clients&q=nadie", { cookie })).json.total, 0);

    const f = await http("GET", "staff/stats/client&id=" + encodeURIComponent(q.list[0].id), { cookie });
    assert.equal(f.status, 200);
    assert.equal(f.json.visits, 3);
    assert.equal(f.json.totalSpent, 50);
    assert.equal(f.json.noShows, 1);
    assert.equal(f.json.noShowList.length, 1);
    assert.equal(f.json.history.length, 4);
    assert.equal(f.json.phone, "34612345678");
    assert.equal(f.json.usualService, "Corte de pelo");
    assert.equal((await http("GET", "staff/stats/client&id=nadie@x.es", { cookie })).status, 404);
  });
});
