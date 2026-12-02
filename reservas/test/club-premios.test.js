// Premios que suben el ticket (kind "mejora"): catálogo, canje validado en servidor,
// entrega en el panel y cifras del resumen. Los premios antiguos siguen igual.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

const ENV = ["MODO_DEMO", "VERCEL", "STAFF_PIN", "STAFF_PIN_EHEDEY", "STRIPE_SECRET_KEY", "RESEND_API_KEY", "LOGIN_CON_CODIGO"];
const saved = {};
for (const k of ENV) (saved[k] = process.env[k]), delete process.env[k];
process.env.MODO_DEMO = "1";
process.env.LOGIN_CON_CODIGO = "0";
const { default: handler } = await import("../api/handler.js");
const { setJSON, cmd } = await import("../api/_lib/store.js");
const { REWARDS, POINTS } = await import("../api/_lib/config.js");
const T = await import("../api/_lib/time.js");

let ipn = 0;
const nextIp = () => "198.51.109." + (++ipn % 250);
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
after(() => {
  for (const k of ENV) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});

async function staff() {
  const r = await http("POST", "staff/login", { body: { provider: "airam", pin: "1234" } });
  return r.cookies.find((c) => c.startsWith("nova_staff=")).split(";")[0];
}
async function member(email, points = 0) {
  const ip = nextIp();
  const r = await http("POST", "auth/request", { body: { email }, ip });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const cookie = r.cookies.find((c) => c.startsWith("nova_s=")).split(";")[0];
  await http("POST", "auth/name", { body: { name: "Socio " + email.split("@")[0] }, cookie, ip });
  if (points) {
    const id = "PR" + (++ipn).toString(16).toUpperCase() + "X";
    await setJSON("sh:" + id, { id, email, name: "x", amount: points / POINTS.perEuro, items: 1, points, date: T.nowLocal().date, created: T.nowLocal().stamp, by: "test" });
    await cmd("SADD", "ush:" + email, id);
  }
  return { cookie, ip };
}
const redeem = (c, reward) => http("POST", "rewards/redeem", { cookie: c.cookie, ip: c.ip, body: { reward } });
const byId = (id) => REWARDS.find((r) => r.id === id);
let owner;
before(async () => (owner = await staff()));

describe("catálogo", () => {
  test("los antiguos son «gratis» y las mejoras traen precio y ahorro", () => {
    for (const id of ["bebida", "barba", "corte", "camiseta"]) assert.equal(byId(id).kind, "gratis");
    const b = byId("mejora-barba");
    assert.equal(b.kind, "mejora");
    assert.equal(b.discountPct, 50);
    assert.equal(b.valueEur + b.payEur, 4); // precio de lista del extra «barba»
    assert.equal(b.valueEur, 2);
    const t = byId("mejora-tratamiento");
    assert.equal(t.minLeague, "cometa");
    assert.equal(t.payEur, 6);
    const m = byId("mejora-muestra");
    assert.ok(m.gift && m.discountPct === 0 && m.valueEur > 0);
    for (const r of REWARDS.filter((x) => x.kind === "mejora")) assert.ok(r.cost > 0 && r.desc && r.icon && r.requires);
  });
  test("el catálogo público los lleva", async () => {
    const r = await http("GET", "catalog");
    assert.ok(r.json.rewards.some((x) => x.id === "mejora-barba" && x.payEur === 2));
  });
});

describe("canje de mejora", () => {
  test("guarda kind, descuento y servicio, y resta puntos", async () => {
    const c = await member("mej1@test.dev", 1000);
    const r = await redeem(c, "mejora-barba");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const rw = r.json.redemption.reward;
    assert.deepEqual([rw.kind, rw.discountPct, rw.serviceId, rw.payEur], ["mejora", 50, "barba", 2]);
    const m = (await http("GET", "member", { cookie: c.cookie, ip: c.ip })).json;
    assert.equal(m.spent, 400);
  });
  test("el cliente no puede manipular precio ni descuento", async () => {
    const c = await member("mej2@test.dev", 1000);
    const r = await http("POST", "rewards/redeem", { cookie: c.cookie, ip: c.ip, body: { reward: "mejora-barba", cost: 1, discountPct: 100, payEur: 0 } });
    assert.equal(r.json.redemption.reward.cost, 400);
    assert.equal(r.json.redemption.reward.discountPct, 50);
  });
  test("saldo insuficiente", async () => {
    const c = await member("mej3@test.dev", 50);
    const r = await redeem(c, "mejora-barba");
    assert.equal(r.status, 400);
    assert.match(r.json.error, /faltan/i);
  });
  test("liga mínima", async () => {
    const c = await member("mej4@test.dev", 400); // saldo de sobra para el tratamiento, pero liga baja
    const lowPts = await member("mej4b@test.dev", 1000);
    // Con 1000 puntos + bienvenida aún no llega a Cometa (600 ganados sí): se baja el listón comprobando el error en quien no llega.
    const r = await redeem(c, "mejora-tratamiento");
    assert.equal(r.status, 400);
    const ok = await redeem(lowPts, "mejora-tratamiento");
    assert.equal(ok.status, 200, JSON.stringify(ok.json)); // ≥ 600 ganados = Cometa
  });
  test("no se repite un canje activo del mismo premio", async () => {
    const c = await member("mej5@test.dev", 2000);
    assert.equal((await redeem(c, "mejora-muestra")).status, 200);
    const dup = await redeem(c, "mejora-muestra");
    assert.equal(dup.status, 400);
    assert.match(dup.json.error, /ya tienes/i);
    assert.equal((await redeem(c, "mejora-barba")).status, 200); // otro premio sí
  });
  test("premio inexistente y sin sesión", async () => {
    const c = await member("mej6@test.dev", 500);
    assert.equal((await redeem(c, "no-existe")).status, 400);
    assert.equal((await http("POST", "rewards/redeem", { body: { reward: "bebida" } })).status, 401);
  });
});

describe("entrega y cifras del panel", () => {
  test("al entregar una mejora queda el descuento y se suma el ticket extra", async () => {
    const before = (await http("GET", "staff/resumen", { cookie: owner })).json.club;
    const c = await member("mej7@test.dev", 3000);
    const a = (await redeem(c, "mejora-tratamiento")).json.redemption;
    const b = (await redeem(c, "mejora-muestra")).json.redemption;
    const list = (await http("GET", "staff/redemptions", { cookie: owner })).json.pending;
    assert.ok(list.some((x) => x.id === a.id && x.reward.kind === "mejora"));
    for (const x of [a, b]) assert.equal((await http("POST", "staff/redemptions/" + x.id, { cookie: owner, body: { status: "done" } })).status, 200);
    const rec = await cmd("GET", "rd:" + a.id);
    const j = JSON.parse(rec);
    assert.equal(j.discountEur, 6);
    assert.equal(j.chargedEur, 6);
    const after = (await http("GET", "staff/resumen", { cookie: owner })).json.club;
    assert.equal(after.mejoras - before.mejoras, 2);
    assert.equal(Math.round((after.ticketExtra - before.ticketExtra) * 100) / 100, 6); // la muestra no suma ticket
    assert.equal(Math.round((after.descuento - before.descuento) * 100) / 100, 6 + byId("mejora-muestra").valueEur);
    // Cerrado: no se puede entregar otra vez ni se cuenta doble.
    assert.equal((await http("POST", "staff/redemptions/" + a.id, { cookie: owner, body: { status: "done" } })).status, 400);
  });
  test("un canje cancelado no cuenta y deja volver a canjear", async () => {
    const before = (await http("GET", "staff/resumen", { cookie: owner })).json.club;
    const c = await member("mej8@test.dev", 1500);
    const a = (await redeem(c, "mejora-barba")).json.redemption;
    await http("POST", "staff/redemptions/" + a.id, { cookie: owner, body: { status: "canceled" } });
    assert.equal((await http("GET", "staff/resumen", { cookie: owner })).json.club.mejoras, before.mejoras);
    assert.equal((await redeem(c, "mejora-barba")).status, 200);
  });
});

describe("premios de siempre", () => {
  test("un premio «gratis» se canjea y se entrega como antes", async () => {
    const c = await member("mej9@test.dev", 1000);
    const r = await redeem(c, "bebida");
    assert.equal(r.status, 200);
    assert.equal(r.json.redemption.reward.kind, "gratis");
    assert.equal(r.json.redemption.reward.payEur, undefined);
    const before = (await http("GET", "staff/resumen", { cookie: owner })).json.club.mejoras;
    assert.equal((await http("POST", "staff/redemptions/" + r.json.redemption.id, { cookie: owner, body: { status: "done" } })).status, 200);
    assert.equal((await http("GET", "staff/resumen", { cookie: owner })).json.club.mejoras, before);
  });
});
