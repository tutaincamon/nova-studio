// Precios rebajados SOLO A LA BAJA: franjas flojas y última hora, configurables solo por el dueño.
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import handler from "../api/handler.js";
import { getJSON } from "../api/_lib/store.js";
import * as P from "../api/_lib/pricing.js";
import * as T from "../api/_lib/time.js";
import * as Boost from "../api/_lib/boost.js";

let ipn = 0;
function http(method, route, { body, cookie } = {}) {
  const hdrs = new Map();
  let status = 200,
    out = "";
  const req = { method, url: "/api/handler?route=" + route, headers: { "content-type": "application/json", "x-forwarded-for": "198.51.120." + (++ipn % 250), host: "nova.test", ...(cookie ? { cookie } : {}) }, body: body ?? (method === "POST" ? {} : undefined) };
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
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.cookies.find((c) => c.startsWith("nova_staff=")).split(";")[0];
}
// Primer día de cada tipo a partir de dentro de 5 días.
const nextDay = (wd, from = 5) => {
  for (let i = from; ; i++) {
    const d = T.addDays(T.nowLocal().date, i);
    if (T.weekday(d) === wd) return d;
  }
};
const TUE = nextDay(2),
  WED = nextDay(3, 12),
  THU = nextDay(4, 12),
  FRI = nextDay(5),
  SAT = nextDay(6);
let phoneN = 0;
const newPhone = () => "+34 6" + String(30000000 + ++phoneN * 7919).slice(0, 8);
const book = (date, start, extra = {}, provider = "airam") =>
  http("POST", "book", { body: { service: "corte", provider, date, start, terms: true, name: "Cliente Prueba", phone: newPhone(), ...extra } });
const cfg = (patch = {}) => ({
  enabled: true,
  offpeak: { enabled: true, type: "pct", value: 15, slots: [{ days: [2, 3, 4], from: "10:00", to: "13:00" }], ...(patch.offpeak || {}) },
  lastMinute: { enabled: false, hoursBefore: 3, type: "pct", value: 10, ...(patch.lastMinute || {}) },
  ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
});

describe("precios rebajados: reglas puras", () => {
  test("apagado por defecto y sin rebaja", () => {
    const d = P.normalize(null);
    assert.equal(d.enabled, false);
    assert.equal(d.offpeak.value, 15);
    assert.deepEqual(d.offpeak.slots, [{ days: [2, 3, 4], from: "10:00", to: "13:00" }]);
    assert.equal(d.lastMinute.enabled, false);
    assert.equal(d.lastMinute.hoursBefore, 3);
    assert.equal(P.discountFor(d, 15, TUE, "10:30", 600), null);
  });
  test("franja floja: dentro sí, fuera y en el límite superior no", () => {
    const c = cfg();
    assert.deepEqual(P.discountFor(c, 15, TUE, "10:30", 9999), { kind: "offpeak", amount: 2.25, price: 12.75 });
    assert.equal(P.discountFor(c, 15, TUE, "13:00", 9999), null);
    assert.equal(P.discountFor(c, 15, FRI, "10:30", 9999), null);
    assert.equal(P.discountFor(c, 15, SAT, "10:30", 9999), null);
  });
  test("importe fijo en euros", () => {
    const c = cfg({ offpeak: { type: "eur", value: 2 } });
    assert.equal(P.discountFor(c, 15, TUE, "10:00", 9999).price, 13);
  });
  test("última hora: solo dentro de las horas antes y nunca en el pasado", () => {
    const c = cfg({ offpeak: { enabled: false }, lastMinute: { enabled: true, hoursBefore: 3, value: 10 } });
    assert.deepEqual(P.discountFor(c, 20, FRI, "17:00", 120), { kind: "lastminute", amount: 2, price: 18 });
    assert.deepEqual(P.discountFor(c, 20, FRI, "17:00", 180)?.kind, "lastminute");
    assert.equal(P.discountFor(c, 20, FRI, "17:00", 181), null);
    assert.equal(P.discountFor(c, 20, FRI, "17:00", -5), null);
  });
  test("no se acumulan: gana la mayor", () => {
    const c = cfg({ lastMinute: { enabled: true, hoursBefore: 3, value: 25 } });
    const d = P.discountFor(c, 20, TUE, "11:00", 60);
    assert.equal(d.kind, "lastminute");
    assert.equal(d.price, 15); // 25 %, no 15 % + 25 %
    const small = cfg({ lastMinute: { enabled: true, hoursBefore: 3, value: 5 } });
    const e = P.discountFor(small, 20, TUE, "11:00", 60);
    assert.equal(e.kind, "offpeak");
    assert.equal(e.price, 17);
  });
  test("tope: nunca baja del 50 % ni sube del base", () => {
    const c = cfg({ offpeak: { type: "eur", value: 50 } });
    assert.equal(P.discountFor(c, 15, TUE, "10:00", 9999).price, 7.5);
    for (const base of [5, 15, 19, 36, 99.99]) {
      const d = P.discountFor(cfg({ offpeak: { value: 50 } }), base, TUE, "10:00", 9999);
      assert.ok(d.price >= base * 0.5 - 0.01 && d.price <= base, `${base} → ${d.price}`);
    }
    assert.equal(P.discountFor(cfg(), 0, TUE, "10:00", 9999), null);
  });
  test("validación estricta", () => {
    const bad = (patch) => assert.throws(() => P.validate(cfg(patch)));
    bad({ offpeak: { type: "x" } });
    bad({ offpeak: { value: 51 } });
    bad({ offpeak: { value: 0 } });
    bad({ offpeak: { value: "abc" } });
    bad({ offpeak: { slots: [{ days: [7], from: "10:00", to: "13:00" }] } });
    bad({ offpeak: { slots: [{ days: [2, 2], from: "10:00", to: "13:00" }] } });
    bad({ offpeak: { slots: [{ days: [2], from: "13:00", to: "10:00" }] } });
    bad({ offpeak: { slots: [{ days: [2], from: "25:00", to: "26:00" }] } });
    bad({ lastMinute: { hoursBefore: 0 } });
    bad({ lastMinute: { hoursBefore: 2.5 } });
    bad({ lastMinute: { type: "pct", value: 80 } });
    assert.throws(() => P.validate(null));
    assert.throws(() => P.validate({ ...cfg(), enabled: "si" }));
    // lo que se guarda no arrastra campos de más
    const ok = P.validate({ ...cfg(), hack: 1, offpeak: { ...cfg().offpeak, extra: 1 } });
    assert.equal("hack" in ok, false);
    assert.equal("extra" in ok.offpeak, false);
  });
});

describe("precios rebajados: servidor", { concurrency: 1 }, () => {
  // Al terminar, otra vez apagado (la base de datos de pruebas es de este proceso).
  after(async () => {
    await http("POST", "staff/pricing", { cookie: await staff("airam"), body: { pricing: cfg({ enabled: false }) } });
  });

  test("por defecto está apagada: precio normal y sin tachados", async () => {
    const owner = await staff("airam");
    const got = await http("GET", "staff/pricing", { cookie: owner });
    assert.equal(got.json.pricing.enabled, false);
    const r = await book(TUE, "10:30", { price: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const b = await getJSON("bk:" + r.json.id);
    assert.equal(b.service.price, 15);
    assert.equal(b.price, 15);
    assert.equal(b.discount, undefined);
    const av = await http("GET", `avail&service=corte&provider=airam&month=${TUE.slice(0, 7)}`);
    assert.deepEqual(av.json.deals, {});
  });

  test("solo el dueño lee y cambia la config: barbero 403, cliente sin acceso", async () => {
    const barber = await staff("ehedey");
    assert.equal((await http("GET", "staff/pricing", { cookie: barber })).status, 403);
    assert.equal((await http("POST", "staff/pricing", { cookie: barber, body: { pricing: cfg() } })).status, 403);
    for (const method of ["GET", "POST"]) {
      const anon = await http(method, "staff/pricing", { body: { pricing: cfg() } });
      assert.ok([401, 403].includes(anon.status), "cliente: " + anon.status);
    }
    const owner = await staff("airam");
    assert.equal((await http("GET", "staff/pricing", { cookie: owner })).json.pricing.enabled, false, "nada cambió");
    // y la config completa no sale en el catálogo público
    const cat = await http("GET", "catalog");
    assert.equal(JSON.stringify(cat.json).includes("hoursBefore"), false);
  });

  test("el dueño valida: entradas absurdas dan 400", async () => {
    const owner = await staff("airam");
    for (const pricing of [cfg({ offpeak: { value: 90 } }), cfg({ offpeak: { type: "usd" } }), cfg({ lastMinute: { hoursBefore: 99 } }), { enabled: true }]) {
      assert.equal((await http("POST", "staff/pricing", { cookie: owner, body: { pricing } })).status, 400);
    }
    assert.equal((await http("GET", "staff/pricing", { cookie: owner })).json.pricing.enabled, false);
  });

  test("franja floja: el servidor rebaja el servicio (no los extras) e ignora el precio del cliente", async () => {
    const owner = await staff("airam");
    const saved = await http("POST", "staff/pricing", { cookie: owner, body: { pricing: cfg() } });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const av = await http("GET", `avail&service=corte&provider=airam&month=${WED.slice(0, 7)}`);
    assert.deepEqual(av.json.deals[WED]["10:00"], { kind: "offpeak", price: 12.75, base: 15, amount: 2.25 });
    assert.equal(av.json.deals[WED]["13:00"], undefined);
    const r = await book(WED, "11:00", { price: 99, basePrice: 1, discount: { amount: 14 }, extras: ["barba"] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const b = await getJSON("bk:" + r.json.id);
    assert.equal(b.basePrice, 15);
    assert.deepEqual(b.discount, { kind: "offpeak", amount: 2.25 });
    assert.equal(b.service.price, 12.75);
    assert.equal(b.extrasTotal, 4);
    assert.equal(b.price, 16.75);
    const out = await book(WED, "15:00", { price: 1 });
    assert.equal((await getJSON("bk:" + out.json.id)).price, 15, "fuera de franja, precio base");
  });

  test("puntos previstos: avail y la reserva coinciden con la fórmula del cobro (rebaja + extras, × horas flojas)", async () => {
    const owner = await staff("airam");
    assert.equal((await http("POST", "staff/pricing", { cookie: owner, body: { pricing: cfg() } })).status, 200);
    const month = THU.slice(0, 7);
    const sin = await http("GET", `avail&service=corte&provider=airam&month=${month}`);
    const con = await http("GET", `avail&service=corte&provider=airam&month=${month}&extras=barba`);
    // 15 € → 12,75 € rebajado, ×2 en hora floja: 12,75 × 10 × 2 = 255 (sin extras) y 16,75 × 10 × 2 = 335 (con barba, 4 €).
    assert.equal(sin.json.points[THU]["12:00"].n, Boost.bookingPoints(12.75, "corte", THU, "12:00").pts);
    assert.equal(sin.json.points[THU]["12:00"].n, 255);
    assert.equal(sin.json.points[THU]["12:00"].m, 2);
    assert.equal(sin.json.points[THU]["12:00"].nd, 300, "sin rebaja (cita incluida en membresía)");
    assert.equal(con.json.points[THU]["12:00"].n, 335);
    assert.equal(con.json.base, Boost.bookingPoints(19, "corte", "", "").pts, "hora normal, sin rebaja, con extras");
    const r = await book(THU, "12:00", { extras: ["barba"] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.price, 16.75);
    assert.equal(r.json.points, 335, "la reserva devuelve lo mismo que avail");
    assert.equal(r.json.points, Boost.bookingPoints(r.json.price, "corte", THU, "12:00").pts);
  });

  test("reprogramar recalcula: sin rebaja vuelve al base, con rebaja la aplica", async () => {
    const owner = await staff("airam");
    const r = await book(THU, "10:30");
    const id = r.json.id;
    assert.equal((await getJSON("bk:" + id)).price, 12.75);
    assert.equal((await http("POST", `bookings/${id}/move`, { cookie: owner, body: { date: FRI, start: "10:30" } })).status, 200);
    let b = await getJSON("bk:" + id);
    assert.equal(b.price, 15);
    assert.equal(b.service.price, 15);
    assert.equal(b.discount, undefined);
    assert.equal(b.basePrice, 15);
    assert.equal((await http("POST", `bookings/${id}/move`, { cookie: owner, body: { date: TUE, start: "12:00" } })).status, 200);
    b = await getJSON("bk:" + id);
    assert.equal(b.price, 12.75);
    assert.equal(b.discount.kind, "offpeak");
  });

  test("el precio guardado es servicio rebajado + extras (base del cobro, puntos y estadísticas)", async () => {
    const r = await book(WED, "12:00", { extras: ["cejas"] });
    const b = await getJSON("bk:" + r.json.id);
    assert.equal(b.price, 15.75); // 12,75 + 3
    assert.equal(b.service.price + b.extrasTotal, b.price);
  });
});

describe("precios rebajados: última hora con reloj fijo", { concurrency: 1 }, () => {
  const RealDate = Date;
  const freeze = (date, hhmm) => {
    const ms = T.epochOf(date, hhmm);
    globalThis.Date = class extends RealDate {
      constructor(...a) {
        a.length ? super(...a) : super(ms);
      }
      static now() {
        return ms;
      }
    };
  };
  after(async () => {
    globalThis.Date = RealDate;
    await http("POST", "staff/pricing", { cookie: await staff("airam"), body: { pricing: cfg({ enabled: false }) } });
  });
  test("a ≤ 3 h se rebaja; a más no; con franja floja gana la mayor", async () => {
    const owner = await staff("airam");
    const day = nextDay(5, 6); // un viernes: sin franja floja
    freeze(day, "13:30");
    const set = await http("POST", "staff/pricing", { cookie: owner, body: { pricing: cfg({ offpeak: { enabled: false }, lastMinute: { enabled: true, hoursBefore: 3, value: 20 } }) } });
    assert.equal(set.status, 200, JSON.stringify(set.json));
    const near = await book(day, "15:00", {}, "noa");
    assert.equal(near.status, 200, JSON.stringify(near.json));
    const nb = await getJSON("bk:" + near.json.id);
    assert.equal(nb.price, 12);
    assert.deepEqual(nb.discount, { kind: "lastminute", amount: 3 });
    const far = await book(day, "17:30", {}, "noa"); // faltan 4 h
    assert.equal((await getJSON("bk:" + far.json.id)).price, 15);
    // Un miércoles: 10:30 está en franja floja (15 %) y a 1 h de la cita (20 %): solo el 20 %.
    const wed = nextDay(3, 6);
    freeze(wed, "09:30");
    const both = await book(wed, "10:30", {}, "ehedey");
    assert.equal(both.status, 200, JSON.stringify(both.json));
    const bb = await getJSON("bk:" + both.json.id);
    assert.equal(bb.discount.kind, "lastminute");
    assert.equal(bb.price, 12);
  });
});
