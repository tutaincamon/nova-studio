// MODO_DEMO: semilla de ejemplo aislada (ni «bnova:*» ni «supply:*»), entrada con
// código de 6 cifras o solo con el correo, y «Resumen del mes» del dueño.
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// El prefijo se fija al cargar el almacén: el modo demo va puesto ANTES de importar.
process.env.MODO_DEMO = "1";
const { default: handler } = await import("../api/handler.js");
const { cmd, pipe, scanKeys, sharedPipe, prefix, memKeys, SHARED_DEMO } = await import("../api/_lib/store.js");
const { ensureDemoSeed, DEMO_DOMAIN } = await import("../api/_lib/demo-seed.js");
const { RESUMEN } = await import("../api/_lib/config.js");
const Sup = await import("../api/_lib/supply.js");
const T = await import("../api/_lib/time.js");
const root = fileURLToPath(new URL("..", import.meta.url));

let ipn = 0;
const nextIp = () => "198.51.103." + (++ipn % 250);
function http(method, route, { body, cookie, ip = nextIp() } = {}) {
  const hdrs = new Map();
  let status = 200,
    out = "";
  const req = { method, url: "/api/handler?route=" + route, headers: { "content-type": "application/json", "x-forwarded-for": ip, host: "nova.test", ...(cookie ? { cookie } : {}) }, body: body ?? (method === "POST" ? {} : undefined) };
  const res = { setHeader: (k, v) => hdrs.set(String(k).toLowerCase(), v), getHeader: (k) => hdrs.get(String(k).toLowerCase()), end: (b) => (out = b == null ? "" : String(b)) };
  Object.defineProperty(res, "statusCode", { get: () => status, set: (v) => (status = v) });
  return handler(req, res).then(() => {
    let json = null;
    try {
      json = out ? JSON.parse(out) : null;
    } catch {}
    return { status, json, cookies: [].concat(hdrs.get("set-cookie") || []) };
  });
}
async function staff(provider) {
  const r = await http("POST", "staff/login", { body: { provider, pin: "1234" } });
  assert.equal(r.status, 200);
  return r.cookies.find((c) => c.startsWith("nova_staff=")).split(";")[0];
}

describe("MODO_DEMO", () => {
  before(async () => {
    // Primera petición a la API: siembra sola (el aviso de «estamos en pruebas» se quita un momento).
    const ctx = process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_TEST_CONTEXT;
    try {
      assert.equal((await http("GET", "catalog")).status, 200);
    } finally {
      process.env.NODE_TEST_CONTEXT = ctx;
    }
  });

  test("usa un prefijo aislado y deja la marca de semilla", async () => {
    assert.equal(prefix(), "bnova-demo:");
    assert.ok(await cmd("GET", "demoseed:ready"));
    assert.ok((await scanKeys("user:*")).length >= 10);
    assert.ok((await scanKeys("user:*")).every((k) => k.endsWith(DEMO_DOMAIN)));
  });

  test("no escribe en «bnova:*» ni en «supply:*» / «preventa:*» reales", async () => {
    const keys = memKeys();
    assert.ok(keys.length > 100);
    assert.ok(keys.every((k) => k.startsWith("bnova-demo:")), "todo bajo bnova-demo:");
    assert.ok(!keys.some((k) => k.startsWith("bnova:") || k.startsWith("supply:") || k.startsWith("preventa:")));
    // Las ventas de la semilla están en el espacio compartido aislado.
    assert.ok(keys.includes(SHARED_DEMO + Sup.K.ventas));
    assert.ok((await sharedPipe([["LRANGE", Sup.K.ventas, "0", "-1"]]))[0].length >= 4);
  });

  test("con STORE_PREFIX lo respeta (y lo compartido sigue aislado)", () => {
    const code = `const s = await import("./api/_lib/store.js"); await s.cmd("SET","a","1"); await s.sharedPipe([["SET","supply:x","1"]]); console.log(JSON.stringify([s.prefix(), s.memKeys()]));`;
    const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, env: { PATH: process.env.PATH, MODO_DEMO: "1", STORE_PREFIX: "otro:" } }).toString());
    assert.deepEqual(out, ["otro:", ["otro:a", "bnova-demo:shared:supply:x"]]);
  });

  test("es idempotente: no vuelve a sembrar", async () => {
    const before = (await scanKeys("*")).length;
    assert.equal(await ensureDemoSeed({ force: true }), false);
    await http("GET", "catalog");
    assert.equal((await scanKeys("*")).length, before);
  });

  test("sin MODO_DEMO no siembra nada y usa «bnova:»", () => {
    const code = `const d = await import("./api/_lib/demo-seed.js"); const s = await import("./api/_lib/store.js"); console.log(JSON.stringify([await d.ensureDemoSeed({ force: true }), s.prefix(), s.memKeys()]));`;
    const out = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, env: { PATH: process.env.PATH } }).toString());
    assert.deepEqual(out, [false, "bnova:", []]);
  });

  test("entrar: auth/request + auth/verify con un código de 6 cifras", async () => {
    const email = "visita@demo.nova.test";
    const a = await http("POST", "auth/request", { body: { email } });
    assert.equal(a.status, 200);
    assert.equal(a.json.direct, true);
    const v = await http("POST", "auth/verify", { body: { email, code: "000000" } });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    assert.equal(v.json.ok, true);
    assert.ok(v.cookies.length > 0);
    // Un código que no son 6 cifras no sirve.
    const bad = await http("POST", "auth/verify", { body: { email, code: "abc" } });
    assert.equal(bad.status, 400);
  });

  test("entrar solo con el correo (camino directo)", async () => {
    const r = await http("POST", "auth/request", { body: { email: "directo@demo.nova.test" } });
    assert.equal(r.status, 200);
    assert.equal(r.json.direct, true);
    assert.ok(r.cookies.length > 0);
  });

  describe("Resumen del mes", () => {
    const cur = () => T.nowLocal().date.slice(0, 7);

    test("solo el dueño", async () => {
      assert.equal((await http("GET", "staff/resumen")).status, 401);
      assert.equal((await http("GET", "staff/resumen", { cookie: await staff("ehedey") })).status, 403);
    });

    test("devuelve citas, huecos recuperados, tienda y Booksy con la semilla", async () => {
      const cookie = await staff("airam");
      const r = await http("GET", "staff/resumen", { cookie });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const x = r.json;
      assert.equal(x.month, cur());
      assert.ok(x.bookings.count > 0 && x.bookings.income > 0);
      assert.equal(x.bookings.count, x.bookings.kept + x.bookings.canceled);
      assert.ok(x.bookings.collected <= x.bookings.income);
      assert.ok(x.recovered.canceled >= 1 && x.recovered.count >= 1 && x.recovered.count <= x.recovered.canceled);
      assert.equal(x.recovered.income, x.recovered.list.reduce((a, h) => a + h.price, 0));
      assert.ok(x.shop.count >= 3 && x.shop.total > 0);
      assert.deepEqual(x.booksy, { monthly: RESUMEN.booksyMonthly, saved: RESUMEN.booksyMonthly, estimate: true });
      assert.equal(RESUMEN.booksyMonthly, 61.7);
    });

    test("el mes anterior también tiene datos y un mes raro da 400", async () => {
      const cookie = await staff("airam");
      const prev = new Date(Date.UTC(Number(cur().slice(0, 4)), Number(cur().slice(5)) - 2, 1)).toISOString().slice(0, 7);
      const r = await http("GET", "staff/resumen&month=" + prev, { cookie });
      assert.equal(r.status, 200);
      assert.ok(r.json.bookings.count > 0);
      assert.ok(r.json.shop.count >= 1);
      assert.equal((await http("GET", "staff/resumen&month=2026-13", { cookie })).status, 400);
    });

    test("hueco recuperado: solo si la otra cita se reservó DESPUÉS de cancelar y se solapa", async () => {
      const cookie = await staff("airam");
      const month = "2027-03";
      const base = { kind: "booking", provider: { id: "noa", name: "Noah" }, by: "client", service: { id: "corte", name: "Corte de pelo", price: 15, duration: 30 }, attendance: "unmarked" };
      const put = (b) => pipe([["SET", "bk:" + b.id, JSON.stringify(b)], ["SADD", "day:" + b.date, b.id]]);
      // Cancelada el 1 de marzo; la ocupa (solapada) otra reservada después.
      await put({ ...base, id: "TR1", date: "2027-03-10", start: "10:00", end: "10:30", status: "canceled", canceledAt: "2027-03-02 09:00", created: "2027-03-01 09:00", email: "a@demo.nova.test", name: "A" });
      await put({ ...base, id: "TR2", date: "2027-03-10", start: "10:15", end: "10:45", status: "confirmed", created: "2027-03-02 12:00", email: "b@demo.nova.test", name: "B" });
      // Cancelada; otra cita en esa franja pero reservada ANTES: no es un hueco recuperado.
      await put({ ...base, id: "TR3", date: "2027-03-11", start: "11:00", end: "11:30", status: "canceled", canceledAt: "2027-03-05 09:00", created: "2027-03-01 10:00", email: "c@demo.nova.test", name: "C" });
      await put({ ...base, id: "TR4", date: "2027-03-11", start: "11:00", end: "11:30", status: "confirmed", created: "2027-03-04 09:00", email: "d@demo.nova.test", name: "D" });
      // Cancelada; otro barbero a la misma hora: tampoco.
      await put({ ...base, id: "TR5", date: "2027-03-12", start: "12:00", end: "12:30", status: "canceled", canceledAt: "2027-03-06 09:00", created: "2027-03-01 11:00", email: "e@demo.nova.test", name: "E" });
      await put({ ...base, provider: { id: "airam", name: "Airam" }, id: "TR6", date: "2027-03-12", start: "12:00", end: "12:30", status: "confirmed", created: "2027-03-07 09:00", email: "f@demo.nova.test", name: "F" });
      const r = (await http("GET", "staff/resumen&month=" + month, { cookie })).json;
      assert.equal(r.recovered.canceled, 3);
      assert.equal(r.recovered.count, 1);
      assert.deepEqual(r.recovered.list.map((h) => [h.id, h.takenBy]), [["TR1", "TR2"]]);
      assert.equal(r.recovered.income, 15);
      assert.equal(r.bookings.count, 6);
      assert.equal(r.bookings.canceled, 3);
    });
  });

  test("fotoSegura y la tienda siguen igual", () => {
    assert.equal(Sup.fotoSegura("rosa-delante.jpg"), "rosa-delante.jpg");
    assert.equal(Sup.fotoSegura("../x"), "");
  });
});
