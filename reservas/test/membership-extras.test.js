// Cita incluida en la membresía CON EXTRAS: el servicio cuenta 0 € para caja, pero los extras
// (que el socio sí paga) cuentan a su precio; la comisión se calcula sobre servicio normal + extras.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import handler from "../api/handler.js";
import { getJSON, pipe, setJSON } from "../api/_lib/store.js";
import * as T from "../api/_lib/time.js";
import * as E from "../api/_lib/earnings.js";
import { POINTS } from "../api/_lib/config.js";

function http(method, route, { body, cookie, ip = "198.51.100.61" } = {}) {
  const hdrs = new Map();
  let status = 200,
    out = "";
  const req = { method, url: "/api/handler?route=" + route, headers: { "content-type": "application/json", "x-forwarded-for": ip, host: "nova.test", ...(cookie ? { cookie } : {}) }, body };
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
let ipn = 0;
const nextIp = () => "198.51.103." + (++ipn % 250);
const staffCookie = async (provider) => {
  const r = await http("POST", "staff/login", { body: { provider, pin: "1234" }, ip: nextIp() });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.cookies.find((c) => c.startsWith("nova_staff=")).split(";")[0];
};
const ENV = ["MODO_DEMO", "VERCEL", "STAFF_PIN", "STAFF_PIN_EHEDEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "RESEND_API_KEY"];
const saved = {};
before(() => {
  for (const k of ENV) (saved[k] = process.env[k]), delete process.env[k];
  process.env.MODO_DEMO = "1";
});
after(() => {
  for (const k of ENV) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});
const today = () => T.nowLocal().date;
const r2 = (n) => Math.round(n * 100) / 100;

// Un mes pasado con una cita en un día laborable.
const month = E.shiftMonth(today().slice(0, 7), -3);
const wd = (() => {
  for (let d = month + "-01"; d.startsWith(month); d = T.addDays(d, 1)) if ([2, 3, 4, 5].includes(T.weekday(d))) return d;
})();
async function seed(id, start, extra = {}, price = 15) {
  const mins = T.toMin(start);
  const b = { id, kind: "booking", service: { id: "corte", name: "Corte de pelo", price, duration: 30 }, provider: { id: "noa", name: "Noa" }, date: wd, start, end: T.toHHMM(mins + 30), status: "confirmed", attendance: "done", created: wd + " 09:00", email: id.toLowerCase() + "@example.com", name: id, by: "client", ...extra };
  await pipe([["SET", "bk:" + id, JSON.stringify(b)], ["SADD", "ubk:" + b.email, id], ["SADD", "day:" + wd, id]]);
  return b;
}
const INCL = { membership: { included: true, plan: "club-nova", planName: "Club NOVA" } };

const EXTRAS_B = { extras: [{ id: "cejas", name: "Cejas", price: 3, minutes: 0 }, { id: "lavado", name: "Lavado", price: 3, minutes: 5 }], extrasTotal: 6 };

describe("cita incluida en la membresía con extras", { concurrency: 1 }, () => {
  test("Caja: el servicio cuenta 0 €, los extras cuentan a su precio y la comisión va sobre servicio + extras", async () => {
    const duenio = await staffCookie("airam");
    const get = async () => (await http("GET", "staff/summary&month=" + month, { cookie: duenio })).json.people.find((p) => p.id === "noa");
    const before = await get();
    await seed("EXT1", "10:00", { ...INCL, ...EXTRAS_B });
    const after = await get();
    assert.equal(r2(after.billed - before.billed), 6, "los extras entran en caja aunque no haya cobro registrado");
    assert.equal(r2(after.commission - before.commission), r2(((15 + 6) * after.pct) / 100), "comisión sobre 15 + 6");
    assert.equal(r2((after.includedCommission || 0) - (before.includedCommission || 0)), r2(((15 + 6) * after.pct) / 100));
    const row = (await http("GET", "staff/summary&month=" + month, { cookie: duenio })).json.people.find((p) => p.id === "noa").rows.find((x) => x.id === "EXT1");
    assert.equal(row.price, 6);
    assert.equal(row.base, 21);
    assert.equal(row.included, true);
  });

  test("Cobro precargado: el servicio va a 0 €, los extras se cobran y piden forma de pago", async () => {
    const duenio = await staffCookie("airam");
    const d = today();
    const b = { id: "EXT2", kind: "booking", service: { id: "corte", name: "Corte de pelo", price: 15, duration: 30 }, provider: { id: "noa", name: "Noa" }, date: d, start: "09:00", end: "09:30", status: "confirmed", created: d + " 08:00", email: "ext2@example.com", name: "EXT2", by: "client", ...INCL, ...EXTRAS_B };
    await pipe([["SET", "bk:EXT2", JSON.stringify(b)], ["SADD", "day:" + d, "EXT2"]]);
    const list = await http("GET", "staff/cobros", { cookie: duenio });
    const pend = list.json.pending.find((x) => x.id === "EXT2");
    assert.equal(pend.incl, true);
    assert.deepEqual(pend.extras, ["cejas", "lavado"]);
    const sin = await http("POST", "staff/cobros", { body: { provider: "noa", booking: "EXT2", service: "corte", extras: ["cejas", "lavado"], name: "EXT2" }, cookie: duenio });
    assert.equal(sin.status, 400, "los extras se pagan: hace falta la forma de pago");
    const ok = await http("POST", "staff/cobros", { body: { provider: "noa", booking: "EXT2", service: "corte", extras: ["cejas", "lavado"], method: "efectivo", name: "EXT2" }, cookie: duenio });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.cobro.amount, 6);
    assert.equal(ok.json.cobro.included, true);
    assert.equal(ok.json.cobro.normal, 21);
    assert.equal(ok.json.cobro.items.find((i) => i.id === "corte").price, 0);
    // Sin extras sigue siendo 0 € y sin forma de pago.
    await pipe([["SET", "bk:EXT3", JSON.stringify({ ...b, id: "EXT3", start: "09:30", end: "10:00", extras: undefined, extrasTotal: undefined })], ["SADD", "day:" + d, "EXT3"]]);
    const zero = await http("POST", "staff/cobros", { body: { provider: "noa", booking: "EXT3", service: "corte", name: "EXT3" }, cookie: duenio });
    assert.equal(zero.status, 200, JSON.stringify(zero.json));
    assert.equal(zero.json.cobro.amount, 0);
    assert.equal(zero.json.cobro.method, "membresia");
  });

});
