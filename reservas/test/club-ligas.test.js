// Ventajas de liga automáticas: descuento en NOVA Supply (servidor, por puntos ganados),
// no acumulable, guardado en el pedido y en el importe de Stripe, y acceso anticipado a drops.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

// Con clave de Stripe de mentira (se lee al cargar el módulo) y fetch simulado: nada sale a la red.
const ENV = ["MODO_DEMO", "VERCEL", "STAFF_PIN", "STAFF_PIN_EHEDEY", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "RESEND_API_KEY", "LOGIN_CON_CODIGO"];
const saved = {};
for (const k of ENV) (saved[k] = process.env[k]), delete process.env[k];
process.env.MODO_DEMO = "1";
process.env.LOGIN_CON_CODIGO = "0";
process.env.STRIPE_SECRET_KEY = "sk_test_" + "0".repeat(12);
const { default: handler } = await import("../api/handler.js");
const { getJSON, setJSON, cmd } = await import("../api/_lib/store.js");
const { LEAGUES, POINTS } = await import("../api/_lib/config.js");
const Shop = await import("../api/_lib/shop.js");
const Boost = await import("../api/_lib/boost.js");
const Of = await import("../api/_lib/oferta.js");
const T = await import("../api/_lib/time.js");
Of.usarFetch(async () => ({ ok: false, status: 404, text: async () => "" }));

let ipn = 0;
const nextIp = () => "198.51.108." + (++ipn % 250);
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
// Stripe simulado: guarda lo que recibe.
const stripeCalls = [];
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).startsWith("https://api.stripe.com/")) return realFetch(url, init);
    const params = new URLSearchParams(String(init.body || ""));
    stripeCalls.push({ url: String(url), params });
    return { ok: true, json: async () => ({ id: "cs_test_" + stripeCalls.length, url: "https://checkout.stripe.test/x", status: "open" }) };
  };
});
after(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});

async function staff(provider = "airam") {
  const r = await http("POST", "staff/login", { body: { provider, pin: "1234" } });
  return r.cookies.find((c) => c.startsWith("nova_staff=")).split(";")[0];
}
// Cliente con `points` puntos ganados (por una compra apuntada, que es lo que cuenta para la liga).
async function member(email, points = 0) {
  const ip = nextIp();
  const r = await http("POST", "auth/request", { body: { email }, ip });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const cookie = r.cookies.find((c) => c.startsWith("nova_s=")).split(";")[0];
  await http("POST", "auth/name", { body: { name: "Socio " + email.split("@")[0] }, cookie, ip });
  if (points) {
    const id = "SL" + (++ipn).toString(16).toUpperCase() + "X";
    await setJSON("sh:" + id, { id, email, name: "x", amount: points / POINTS.perEuro, items: 1, points, date: T.nowLocal().date, created: T.nowLocal().stamp, by: "test" });
    await cmd("SADD", "ush:" + email, id);
  }
  return { cookie, ip, email };
}
const earnedOf = async (c) => (await http("GET", "member", { cookie: c.cookie, ip: c.ip })).json.earned;
const order = (c, items, extra = {}) => http("POST", "shop/orders", { cookie: c?.cookie, body: { items, ...extra } });
const L = [{ prenda: "camiseta-rosa", talla: "L", cantidad: 1 }];
const BASE = 47.5;
const leagueNamed = (id) => LEAGUES.find((l) => l.id === id);
let owner;
before(async () => (owner = await staff()));

describe("config de ligas", () => {
  test("las ventajas son campos estructurados y el texto sale de ellos", () => {
    const e = leagueNamed("estrella");
    assert.equal(e.shopDiscountPct, 10);
    assert.equal(e.dropEarlyHours, 24);
    assert.ok(e.perks.includes("10 % en NOVA Supply") && e.perks.includes("Compras los drops 24 h antes"));
    assert.equal(leagueNamed("chispa").shopDiscountPct, 0);
    assert.equal(leagueNamed("orbita").shopDiscountPct, 5);
    assert.ok(leagueNamed("orbita").perks.includes("Te avisamos antes de cada drop")); // texto libre se conserva
    // Crecen con la liga.
    const pct = LEAGUES.map((l) => l.shopDiscountPct);
    assert.deepEqual(pct, [...pct].sort((a, b) => a - b));
    const early = LEAGUES.map((l) => l.dropEarlyHours);
    assert.deepEqual(early, [...early].sort((a, b) => a - b));
  });
});

describe("precio: mejor descuento, sin acumular y con redondeo", () => {
  const p = (precio) => ({ id: "x", precio });
  test("redondea a céntimos", () => {
    const x = Shop.priceOf(p(19.99), 0, { league: { name: "Estrella", pct: 10 } });
    assert.equal(x.unit, 17.99);
    assert.equal(x.aplicado, "liga");
    assert.equal(Shop.priceOf(p(47.5), 0, { league: { name: "Órbita", pct: 5 } }).unit, 45.13);
  });
  test("se aplica el mejor entre socio NOVA+ y liga (empate: socio)", () => {
    assert.equal(Shop.priceOf(p(100), 15, { league: { name: "Estrella", pct: 10 } }).aplicado, "socio");
    const x = Shop.priceOf(p(100), 5, { league: { name: "Estrella", pct: 10 } });
    assert.equal(x.aplicado, "liga");
    assert.equal(x.unit, 90);
    assert.equal(Shop.priceOf(p(100), 10, { league: { name: "Estrella", pct: 10 } }).aplicado, "socio");
  });
  test("sin liga no hay descuento", () => {
    assert.equal(Shop.priceOf(p(100), 0, {}).unit, 100);
    assert.equal(Shop.priceOf(p(100), 0, { league: { name: "Chispa", pct: 0 } }).aplicado, "");
  });
});

describe("descuento de liga en pedidos", () => {
  test("sin sesión: el catálogo va a precio completo y pedir exige entrar", async () => {
    const r = await http("GET", "shop");
    assert.equal(r.status, 200);
    const cam = r.json.prendas.find((x) => x.id === "camiseta-rosa");
    assert.equal(cam.precioFinal, BASE);
    assert.equal(cam.aplicado, "");
    assert.equal(r.json.league, undefined);
    assert.equal((await order(null, L)).status, 401);
  });

  test("Chispa no tiene descuento; Órbita 5 %; Estrella 10 %", async () => {
    const chispa = await member("liga-chispa@example.com");
    const orbita = await member("liga-orbita@example.com", 1500);
    const estrella = await member("liga-estrella@example.com", 3500);
    const a = await order(chispa, L);
    assert.equal(a.json.order.total, BASE);
    assert.equal(a.json.order.leagueDiscount, undefined);
    const b = await order(orbita, L);
    assert.equal(b.status, 200, JSON.stringify(b.json));
    assert.equal(b.json.order.total, 45.13);
    assert.deepEqual(b.json.order.leagueDiscount, { league: "Órbita", pct: 5, amount: 2.37 });
    const c = await order(estrella, [{ prenda: "camiseta-rosa", talla: "XL", cantidad: 3 }]);
    assert.equal(c.json.order.total, 128.25); // 3 × 42,75
    assert.deepEqual(c.json.order.leagueDiscount, { league: "Estrella", pct: 10, amount: 14.25 });
    assert.equal(c.json.order.items[0].aplicado, "liga");
    // Queda guardado en el pedido y lo ve el panel del equipo.
    const stored = await Shop.get(c.json.order.id);
    assert.equal(stored.leagueDiscount.pct, 10);
    const list = await http("GET", "staff/shop", { cookie: owner });
    assert.equal(list.json.orders.find((o) => o.id === c.json.order.id).leagueDiscount.league, "Estrella");
    // El catálogo del cliente enseña su precio y su liga.
    const cat = (await http("GET", "shop", { cookie: estrella.cookie })).json;
    assert.deepEqual(cat.league, { id: "estrella", name: "Estrella", pct: 10 });
    assert.equal(cat.prendas.find((x) => x.id === "camiseta-rosa").precioFinal, 42.75);
  });

  test("el cliente no puede manipular el descuento", async () => {
    const chispa = await member("liga-trampa@example.com");
    const r = await order(chispa, [{ prenda: "camiseta-rosa", talla: "L", cantidad: 1, unit: 1, precio: 1, aplicado: "liga" }], { league: { pct: 90, name: "Supernova" }, leagueDiscount: { pct: 90 }, discountPct: 90, total: 1, early: 999 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.order.total, BASE);
    assert.equal(r.json.order.leagueDiscount, undefined);
    assert.equal(r.json.order.discountPct, 0);
  });

  test("la liga sale de los puntos ganados en el servidor y sube sola al ganar más", async () => {
    const c = await member("liga-sube@example.com", 1000);
    assert.equal((await order(c, L)).json.order.leagueDiscount, undefined);
    const falta = 1500 - (await earnedOf(c)); // lo que le falta para Órbita
    assert.ok(falta > 0 && falta < 500, "arranca por debajo de Órbita");
    const id = "SLUP1";
    await setJSON("sh:" + id, { id, email: c.email, name: "x", amount: falta / POINTS.perEuro, items: 1, points: falta, date: T.nowLocal().date, created: T.nowLocal().stamp, by: "test" });
    await cmd("SADD", "ush:" + c.email, id);
    assert.ok((await earnedOf(c)) >= 1500);
    assert.equal((await order(c, L)).json.order.leagueDiscount.league, "Órbita");
  });

  test("Stripe recibe el importe con descuento y los puntos van por lo pagado", async () => {
    const estrella = await member("liga-stripe@example.com", 3500);
    stripeCalls.length = 0;
    const r = await order(estrella, [{ prenda: "camiseta-rosa", talla: "L", cantidad: 2 }], { pay: "online" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const call = stripeCalls.find((x) => x.url.endsWith("checkout/sessions"));
    assert.ok(call, "se abrió el Checkout");
    assert.equal(call.params.get("line_items[0][price_data][unit_amount]"), "4275"); // 42,75 €, no 47,50 €
    assert.equal(call.params.get("line_items[0][quantity]"), "2");
    assert.equal(r.json.order.total, 85.5);
    // Cobra el equipo en el local (el importe es el del pedido) y los puntos son los del total pagado.
    const o = await Shop.get(r.json.order.id);
    await Shop.markPaid(o.id, { method: "stripe", by: "stripe", club: async (x) => ({ id: "X", points: Boost.shopPoints(x.total) }) });
    assert.equal((await Shop.get(o.id)).puntos, Boost.shopPoints(85.5));
  });
});

describe("acceso anticipado a drops", () => {
  // Crea el drop y guarda su id real (el servidor lo saca del nombre) bajo la etiqueta `id`.
  const ids = {};
  const drop = async (id, hoursAhead, extra = {}) => {
    const r = await http("POST", "staff/ropa/prenda", {
      cookie: owner,
      body: { nombre: "Drop " + id, estado: "proximamente", precio: "60", tallas: ["M", "L"], stock: { M: 5, L: 5 }, opensAt: T.stampOfMs(Date.now() + hoursAhead * 3600000), ...extra },
    });
    if (r.status === 200) ids[id] = r.json.prenda.id;
    return r;
  };
  const line = (id) => [{ prenda: ids[id], talla: "M", cantidad: 1 }];

  test("el panel valida la fecha de apertura", async () => {
    assert.equal((await drop("dr-mal", 5, { opensAt: "mañana" })).status, 400);
    assert.equal((await drop("dr-mal", 5, { estado: "disponible" })).status, 400);
    assert.equal((await drop("dr-mal", 5, { precio: "" })).status, 400);
    const ok = await drop("dr-ok", 5);
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.match(ok.json.prenda.opensAt, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  test("dentro de la ventana de la liga (Estrella 24 h) compra; fuera, no", async () => {
    await drop("dr-10h", 10); // abre en 10 h: Estrella ya puede, Chispa no
    await drop("dr-30h", 30); // abre en 30 h: ni Estrella (desde las 6 h)
    const estrella = await member("drop-estrella@example.com", 3500);
    const chispa = await member("drop-chispa@example.com");
    const e = await order(estrella, line("dr-10h"));
    assert.equal(e.status, 200, JSON.stringify(e.json));
    assert.equal(e.json.order.total, 54); // 60 − 10 % de la liga también en el drop
    const c = await order(chispa, line("dr-10h"));
    assert.equal(c.status, 403);
    assert.match(c.json.error, /Este drop abre el .* a las \d{2}:\d{2}\./); // Chispa no tiene horas extra
    const e2 = await order(estrella, line("dr-30h"));
    assert.equal(e2.status, 403);
    assert.match(e2.json.error, /Este drop abre para tu liga el .* y para todos el /);
  });

  test("el listado dice «acceso anticipado» o cuánto falta", async () => {
    const estrella = await member("drop-lista-e@example.com", 3500);
    const chispa = await member("drop-lista-c@example.com");
    const ve = (await http("GET", "shop", { cookie: estrella.cookie })).json.prendas.find((x) => x.id === ids["dr-10h"]);
    assert.equal(ve.drop.early, true);
    assert.equal(ve.drop.open, true);
    assert.equal(ve.drop.msLeft, 0);
    const vc = (await http("GET", "shop", { cookie: chispa.cookie })).json.prendas.find((x) => x.id === ids["dr-10h"]);
    assert.equal(vc.drop.open, false);
    assert.ok(vc.drop.msLeft > 9 * 3600000 && vc.drop.msLeft <= 10 * 3600000);
    const anon = (await http("GET", "shop")).json.prendas.find((x) => x.id === ids["dr-10h"]);
    assert.equal(anon.drop.open, false);
    const lejos = (await http("GET", "shop", { cookie: estrella.cookie })).json.prendas.find((x) => x.id === ids["dr-30h"]);
    assert.equal(lejos.drop.open, false);
    assert.equal(lejos.drop.earlyHours, 24);
    assert.ok(lejos.drop.msLeft > 5 * 3600000 && lejos.drop.msLeft <= 6 * 3600000);
  });

  test("pasada la apertura pública, todos compran", async () => {
    await drop("dr-ya", 5);
    await setOpens(ids["dr-ya"], T.stampOfMs(Date.now() - 3600000));
    const chispa = await member("drop-publico@example.com");
    const r = await order(chispa, line("dr-ya"));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.order.total, 60);
  });

  test("una prenda sin fecha de apertura se comporta como siempre", async () => {
    const chispa = await member("drop-normal@example.com");
    assert.equal((await order(chispa, L)).status, 200);
  });
});

async function setOpens(id, opensAt) {
  const Sup = await import("../api/_lib/supply.js");
  const r = await Sup.leer({ ventas: 1 });
  await Sup.guardarPrenda({ id, opensAt }, r.prendas);
}
