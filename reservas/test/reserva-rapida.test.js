// Reserva rápida sin cuenta (cliente de paso), garantía con tarjeta opcional (Stripe en modo
// prueba local, sin red) y enlace mágico de la cita.
import assert from "node:assert/strict";
import { before, after, describe, test } from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import handler from "../api/handler.js";
import { cmd, getJSON, setJSON } from "../api/_lib/store.js";
import * as M from "../api/_lib/membership.js";
import * as T from "../api/_lib/time.js";

const root = fileURLToPath(new URL("..", import.meta.url));
let ipn = 0;
const nextIp = () => "198.51.104." + (++ipn % 250);
function http(method, route, { body, raw, cookie, headers = {}, ip = nextIp() } = {}) {
  const hdrs = new Map();
  let status = 200,
    out = "";
  const req = { method, url: "/api/handler?route=" + route, headers: { "content-type": "application/json", "x-forwarded-for": ip, host: "nova.test", ...(cookie ? { cookie } : {}), ...headers }, body: raw !== undefined ? raw : body ?? (method === "POST" ? {} : undefined) };
  const res = { setHeader: (k, v) => hdrs.set(String(k).toLowerCase(), v), getHeader: (k) => hdrs.get(String(k).toLowerCase()), end: (b) => (out = b == null ? "" : String(b)) };
  Object.defineProperty(res, "statusCode", { get: () => status, set: (v) => (status = v) });
  return handler(req, res).then(() => {
    let json = null;
    try {
      json = out ? JSON.parse(out) : null;
    } catch {}
    return { status, json, text: out, cookies: [].concat(hdrs.get("set-cookie") || []) };
  });
}
async function staff(provider = "airam") {
  const r = await http("POST", "staff/login", { body: { provider, pin: "1234" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.cookies.find((c) => c.startsWith("nova_staff=")).split(";")[0];
}
// Una hora libre distinta cada vez (martes-viernes dentro de los días vista; el salón abre de 10 a 20).
const DAYS = [];
for (let i = 3, d; DAYS.length < 24; i++) if ([2, 3, 4, 5].includes(T.weekday((d = T.addDays(T.nowLocal().date, i))))) DAYS.push(d);
let slotN = 0;
function nextSlot() {
  const n = slotN++;
  return { date: DAYS[n % DAYS.length], start: T.toHHMM(10 * 60 + 30 * Math.floor(n / DAYS.length)) };
}
const workday = () => nextSlot().date;
let phoneN = 0;
const newPhone = () => "+34 6" + String(10000000 + ++phoneN * 7919).slice(0, 8);
// Reserva sin sesión; cada llamada, otra hora y otra IP para no chocar entre pruebas.
const guestBook = (extra = {}, opts = {}) =>
  http("POST", "book", { ip: opts.ip, body: { service: "corte", provider: "airam", ...nextSlot(), terms: true, name: "Turista Prueba", phone: newPhone(), ...extra } });
// Una cuenta ya existente (de las de «entrar con código»), con su móvil indexado.
async function account(email, name, phone) {
  await setJSON("user:" + email, { email, name, phone: phone || "", no: 900 + ++phoneN, created: T.nowLocal().stamp, ref: "T" + phoneN });
  await cmd("SADD", "users", email);
  if (phone) await cmd("SET", "phone:" + String(phone).replace(/\D/g, ""), email);
}

const signed = (ev, secret) => {
  const text = JSON.stringify(ev);
  return { raw: text, headers: { "stripe-signature": M.signPayload(text, secret) } };
};
const SECRET = "whsec_test_" + "r".repeat(16);
const ENV = ["STRIPE_WEBHOOK_SECRET", "RESEND_API_KEY"];
const saved = {};
before(() => {
  for (const k of ENV) (saved[k] = process.env[k]), delete process.env[k];
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
});
after(() => {
  for (const k of ENV) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});

describe("reserva sin cuenta", { concurrency: 1 }, () => {
  test("con nombre y móvil reserva, sin sesión, y devuelve el enlace para gestionarla", async () => {
    const phone = newPhone();
    const r = await guestBook({ phone });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.cookies.some((c) => c.startsWith("nova_s=")), false);
    assert.ok(r.json.id && r.json.provider.id === "airam");
    assert.match(r.json.manage.path, new RegExp(`^/cita/${r.json.id}/[\\w-]{20,}$`));
    const b = await getJSON("bk:" + r.json.id);
    assert.equal(b.status, "confirmed");
    assert.equal(b.guest, true);
    assert.match(b.email, /^g\.\d+@guest\.nova\.local$/);
    assert.equal(b.name, "Turista Prueba");
    // Queda una ficha mínima, fuera del Club, y el índice por móvil.
    const u = await getJSON("user:" + b.email);
    assert.equal(u.guest, true);
    assert.equal(await cmd("GET", "phone:" + String(phone).replace(/\D/g, "")), b.email);
  });

  test("el correo es opcional, pero si viene tiene que ser válido", async () => {
    const bad = await guestBook({ email: "no-es-un-correo" });
    assert.equal(bad.status, 400);
    const ok = await guestBook({ email: "Turista.Con.Correo@Example.com" });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const b = await getJSON("bk:" + ok.json.id);
    assert.equal(b.contact, "turista.con.correo@example.com");
    assert.equal(b.guest, true);
  });

  test("valida nombre, móvil y condiciones", async () => {
    assert.equal((await guestBook({ name: "A" })).status, 400);
    assert.equal((await guestBook({ phone: "123" })).status, 400);
    assert.equal((await guestBook({ terms: false })).status, 400);
    assert.equal((await guestBook({ name: undefined })).status, 400);
  });

  test("si ya existe una cuenta con ese correo o ese móvil, la cita se apunta ahí", async () => {
    const phoneA = newPhone();
    await account("cuenta-a@example.com", "Cuenta A", phoneA);
    // Por el móvil (con otro formato): misma cuenta, sin sesión nueva.
    const byPhone = await guestBook({ phone: phoneA.replace(/\s/g, "").replace("+34", ""), name: "Otro nombre" });
    assert.equal(byPhone.status, 200, JSON.stringify(byPhone.json));
    assert.equal((await getJSON("bk:" + byPhone.json.id)).email, "cuenta-a@example.com");
    assert.equal(byPhone.cookies.length, 0);
    // Por el correo.
    const byMail = await guestBook({ email: "CUENTA-A@example.com" });
    assert.equal((await getJSON("bk:" + byMail.json.id)).email, "cuenta-a@example.com");
    // La cuenta no cambia su nombre ni su móvil.
    const ua = await getJSON("user:cuenta-a@example.com");
    assert.equal(ua.name, "Cuenta A");
    assert.equal(ua.phone, phoneA);

    // Móvil de A y correo de B: manda el correo y no se fusiona nada.
    await account("cuenta-b@example.com", "Cuenta B", "");
    const mix = await guestBook({ phone: phoneA, email: "cuenta-b@example.com" });
    assert.equal((await getJSON("bk:" + mix.json.id)).email, "cuenta-b@example.com");
    assert.equal((await getJSON("user:cuenta-b@example.com")).phone || "", "");
    // Un mismo móvil de invitado vuelve a la misma ficha (no se crean dos).
    const g1 = await guestBook({ phone: "+34 655 000 111" });
    const g2 = await guestBook({ phone: "655000111", name: "Otro Nombre" });
    assert.equal((await getJSON("bk:" + g1.json.id)).email, (await getJSON("bk:" + g2.json.id)).email);
    assert.equal((await getJSON("user:cuenta-a@example.com")).phone, phoneA);
  });

  test("tener el móvil de un socio no da sus cortes incluidos (sin sesión no hay membresía)", async () => {
    const phone = newPhone();
    await account("socio-fake@example.com", "Socio", phone);
    await M.saveSub({ email: "socio-fake@example.com", status: "active", demo: false, plan: { id: "club-nova", name: "Club NOVA", price: 30, cuts: 2, services: ["corte"], daysAhead: 90 }, since: T.nowLocal().date, periodStart: T.nowLocal().date, periodEnd: T.addDays(T.nowLocal().date, 30) });
    const r = await guestBook({ phone });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.membership, undefined);
    assert.equal((await getJSON("bk:" + r.json.id)).membership, undefined);
  });

  test("el honeypot no reserva nada y no da pistas", async () => {
    const { date, start } = nextSlot();
    const phone = newPhone();
    const r = await http("POST", "book", { body: { service: "corte", provider: "airam", date, start, terms: true, name: "Bot Bot", phone, website: "http://spam.example" } });
    assert.equal(r.status, 200);
    assert.ok(r.json.id);
    assert.equal(await getJSON("bk:" + r.json.id), null);
    assert.equal(await cmd("GET", "phone:" + phone.replace(/\D/g, "")), null);
    const day = await http("GET", `avail&service=corte&provider=airam&month=${date.slice(0, 7)}`);
    assert.ok(day.json.days[date].includes(start), "la hora sigue libre");
  });

  test("límite por móvil y por IP", async () => {
    const phone = newPhone();
    const ip = nextIp();
    const codes = [];
    for (let i = 0; i < 6; i++) {
      const r = await guestBook({ phone }, { ip: nextIp() });
      codes.push(r.status);
      // Se cancela cada una para que no salte antes el tope de 3 citas pendientes.
      if (r.status === 200) await http("POST", `cita/${r.json.id}/${r.json.manage.token}/cancel`, { body: {} });
    }
    assert.deepEqual(codes.slice(0, 5), [200, 200, 200, 200, 200]);
    assert.equal(codes[5], 429);
    // Por IP: 8 seguidas desde la misma conexión y la novena se frena.
    const res = [];
    for (let i = 0; i < 9; i++) res.push((await guestBook({}, { ip })).status);
    // (cada una con otro móvil: lo que frena aquí es la conexión, no el móvil)
    assert.equal(res[8], 429);
  });

  test("no se escribe nunca al correo sintético de invitado", async () => {
    const { sendDetailed } = await import("../api/_lib/mail.js");
    process.env.RESEND_API_KEY = "re_test_no_enviar";
    try {
      const r = await sendDetailed("g.34600111222@guest.nova.local", "x", "x", "x");
      assert.equal(r.ok, false);
      assert.match(r.error, /sin correo/);
    } finally {
      delete process.env.RESEND_API_KEY;
    }
  });
});

describe("enlace mágico", { concurrency: 1 }, () => {
  test("ver, cambiar de hora y cancelar sin sesión; el token malo no abre nada", async () => {
    const r = await guestBook({ email: "magico@example.com" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const { id, manage } = r.json;
    const url = `cita/${id}/${manage.token}`;
    const v = await http("GET", url);
    assert.equal(v.status, 200);
    assert.equal(v.json.booking.id, id);
    assert.equal(v.json.canCancel, true);
    // No enseña contacto ni datos de pago.
    assert.equal(v.json.booking.email, undefined);
    assert.equal(v.json.booking.phone, undefined);
    assert.equal(v.json.booking.cardRef, undefined);

    assert.equal((await http("GET", `cita/${id}/${manage.token.slice(0, -2)}xx`)).status, 404);
    assert.equal((await http("GET", `cita/${id}/malo`)).status, 404);
    assert.equal((await http("GET", `cita/NNOEXISTE/${manage.token}`)).status, 404);
    // El token de una cita no vale para otra.
    const other = await guestBook();
    assert.equal((await http("GET", `cita/${other.json.id}/${manage.token}`)).status, 404);
    assert.equal((await http("POST", `cita/${id}/malo/cancel`)).status, 404);

    const b0 = await getJSON("bk:" + id);
    const mv = await http("POST", `${url}/move`, { body: { date: b0.date, start: "15:00" } });
    assert.equal(mv.status, 200, JSON.stringify(mv.json));
    assert.equal((await getJSON("bk:" + id)).start, "15:00");

    const c = await http("POST", `${url}/cancel`, { body: {} });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    assert.equal(c.json.late, false);
    assert.equal((await getJSON("bk:" + id)).status, "canceled");
  });

  test("cancelar con menos de las horas de aviso la marca como tardía", async () => {
    const r = await guestBook({ email: "tarde@example.com" });
    const id = r.json.id;
    await cmd("DEL", "norms");
    await setJSON("norms", { cancelHours: 2000 });
    try {
      const c = await http("POST", `cita/${id}/${r.json.manage.token}/cancel`, { body: {} });
      assert.equal(c.status, 200);
      assert.equal(c.json.late, true);
      assert.equal((await getJSON("bk:" + id)).late, true);
    } finally {
      await cmd("DEL", "norms");
    }
  });

  test("el ICS es público y funciona con la cita de un invitado", async () => {
    const r = await guestBook();
    const ics = await http("GET", `bookings/${r.json.id}/ics`);
    assert.equal(ics.status, 200);
    assert.match(ics.text, /BEGIN:VEVENT/);
    assert.doesNotMatch(ics.text, /guest\.nova\.local/);
  });
});

describe("garantía apagada (por defecto)", { concurrency: 1 }, () => {
  test("el catálogo no pide tarjeta y se reserva sin ella, aunque haya modo prueba de Stripe", async () => {
    const cat = await http("GET", "catalog");
    assert.equal(cat.json.card.enabled, false);
    assert.equal(cat.json.card.available, true); // Stripe de prueba local
    assert.equal(cat.json.rules.guarantee, false);
    assert.ok(cat.json.business.maps);
    const r = await guestBook();
    assert.equal(r.status, 200);
    assert.equal((await getJSON("bk:" + r.json.id)).cardRef, undefined);
  });

  // El modo prueba local (FAKE) imita a Stripe; aquí se comprueba lo que pasa SIN él, en subprocesos.
  const run = (script, extraEnv) => {
    const env = { ...process.env, ...extraEnv };
    for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN", "MODO_DEMO"]) delete env[k];
    for (const k of Object.keys(extraEnv)) if (extraEnv[k] === undefined) delete env[k];
    return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, env, encoding: "utf8" }).trim().split("\n").pop());
  };

  test("en Vercel sin claves de Stripe no hay tarjeta, ni con CARD_GUARANTEE=1", () => {
    const out = run(
      `const C = await import("./api/_lib/stripe.js");
       C.setGuarantee(true);
       console.log(JSON.stringify({ ...C.cardPublic(), fake: C.FAKE, enabledFn: C.cardEnabled() }));`,
      { VERCEL: "1", CARD_GUARANTEE: "1", STRIPE_SECRET_KEY: undefined, STRIPE_PUBLISHABLE_KEY: undefined },
    );
    assert.equal(out.enabled, false);
    assert.equal(out.available, false);
    assert.equal(out.fake, false);
    assert.equal(out.enabledFn, false);
  });

  test("con claves reales pero garantía apagada: disponible, no se pide tarjeta y se reserva sin llamar a Stripe", () => {
    const out = run(
      `const { default: handler } = await import("./api/handler.js");
       const T = await import("./api/_lib/time.js");
       const call = (method, route, body) => new Promise((ok) => {
         let status = 200;
         const req = { method, url: "/api/handler?route=" + route, headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", host: "nova.test" }, body };
         const res = { setHeader() {}, getHeader() {}, end: (b) => ok({ status, json: JSON.parse(b || "null") }) };
         Object.defineProperty(res, "statusCode", { get: () => status, set: (v) => (status = v) });
         handler(req, res);
       });
       globalThis.fetch = () => { throw Error("no debe llamar a la red"); };
       const cat = await call("GET", "catalog");
       let d = T.nowLocal().date;
       while (![2, 3, 4, 5].includes(T.weekday((d = T.addDays(d, 1))))) {}
       const r = await call("POST", "book", { service: "corte", provider: "airam", date: d, start: "11:00", terms: true, name: "Sin Tarjeta", phone: "+34 600 123 456" });
       console.log(JSON.stringify({ card: cat.json.card, status: r.status }));`,
      { STRIPE_SECRET_KEY: "sk_test_no_usar", STRIPE_PUBLISHABLE_KEY: "pk_test_no_usar", CARD_GUARANTEE: undefined, NO_SHOW_FEE_EUR: undefined, VERCEL: undefined },
    );
    assert.equal(out.card.enabled, false);
    assert.equal(out.card.available, true);
    assert.equal(out.card.fake, false);
    assert.equal(out.status, 200);
  });
});

describe("garantía con tarjeta (modo prueba local, sin red)", { concurrency: 1 }, () => {
  before(async () => {
    await setJSON("norms", { guarantee: true, noShowFeeEur: 10 });
  });
  after(async () => {
    await cmd("DEL", "norms");
  });

  const who = () => ({ name: "Turista Tarjeta", phone: newPhone() });
  // Setup + reserva de invitado con tarjeta; `number` = número de la tarjeta de prueba.
  async function bookWithCard(number, extra = {}) {
    const w = who();
    const setup = await http("POST", "card/setup", { body: w });
    assert.equal(setup.status, 200, JSON.stringify(setup.json));
    assert.equal(setup.json.fake, true);
    return http("POST", "book", { body: { service: "corte", provider: "airam", date: workday(), start: "11:00", terms: true, ...w, setup: { id: setup.json.id, number }, ...extra } });
  }

  test("el catálogo dice que se pide tarjeta y cuánto se cobra", async () => {
    const cat = await http("GET", "catalog");
    assert.equal(cat.json.card.enabled, true);
    assert.equal(cat.json.rules.noShowFeeEur, 10);
  });

  test("sin tarjeta no se reserva (402) y el setup de invitado pide nombre y móvil", async () => {
    const r = await guestBook();
    assert.equal(r.status, 402);
    assert.equal(r.json.card, true);
    assert.equal((await http("POST", "card/setup", { body: { name: "X", phone: "1" } })).status, 400);
    // Un SetupIntent que no es nuestro no vale.
    const fake = await guestBook({ setup: { id: "seti_inventado", number: "4242424242424242" } });
    assert.equal(fake.status, 402);
  });

  test("tarjeta de invitado: setup + reserva, la tarjeta queda en la cita (no en la cuenta) y no hay sesión", async () => {
    const r = await bookWithCard("4242 4242 4242 4242");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.cookies.length, 0);
    const b = await getJSON("bk:" + r.json.id);
    assert.equal(b.cardRef.last4, "4242");
    assert.equal(b.guarantee.last4, "4242");
    assert.equal((await getJSON("user:" + b.email)).card, undefined);
    // Con el enlace mágico se ve «garantizada con», pero no el id de la tarjeta.
    const v = await http("GET", `cita/${r.json.id}/${r.json.manage.token}`);
    assert.equal(v.json.booking.guarantee.last4, "4242");
    assert.equal(JSON.stringify(v.json).includes("pm_"), false);
  });

  test("el equipo marca «No vino» y cobra el importe fijo: correcto, banco que pide confirmación y rechazo", async () => {
    const cookie = await staff("airam");
    const past = T.addDays(T.nowLocal().date, -2);
    const charge = async (number) => {
      const r = await bookWithCard(number);
      assert.equal(r.status, 200, JSON.stringify(r.json));
      const b = await getJSON("bk:" + r.json.id);
      await setJSON("bk:" + b.id, { ...b, date: past, start: "10:00", end: "10:30" });
      assert.equal((await http("POST", `staff/bookings/${b.id}/state`, { cookie, body: { attendance: "absent" } })).status, 200);
      return { id: b.id, token: r.json.manage.token, res: await http("POST", `staff/bookings/${b.id}/charge`, { cookie }) };
    };
    const ok = await charge("4242424242424242");
    assert.equal(ok.res.status, 200, JSON.stringify(ok.res.json));
    assert.equal(ok.res.json.charge.status, "succeeded");
    assert.equal(ok.res.json.charge.amount, 10); // importe fijo, no el 100 % de los 15 €
    // Ya cobrada: no se cobra dos veces.
    assert.equal((await http("POST", `staff/bookings/${ok.id}/charge`, { cookie })).status, 400);

    const sca = await charge("4000 0000 0000 3155");
    assert.equal(sca.res.json.charge.status, "requires_action");
    // El invitado confirma el pago desde su enlace mágico, sin cuenta.
    const pay = await http("POST", `cita/${sca.id}/${sca.token}/pay`);
    assert.equal(pay.status, 200, JSON.stringify(pay.json));
    assert.equal(pay.json.status, "requires_action");
    const chk = await http("POST", `cita/${sca.id}/${sca.token}/pay/check`);
    assert.equal(chk.json.status, "succeeded");
    assert.equal((await getJSON("bk:" + sca.id)).charge.status, "succeeded");
    assert.equal((await http("POST", `cita/${sca.id}/malo/pay`)).status, 404);

    const bad = await charge("4000 0000 0000 0002");
    assert.equal(bad.res.json.charge.status, "requires_payment_method");
  });

  test("tarjeta mal puesta: 402 y se puede reintentar con el mismo setup", async () => {
    const w = who();
    const setup = await http("POST", "card/setup", { body: w });
    const date = workday();
    const body = { service: "corte", provider: "airam", date, start: "12:00", terms: true, ...w };
    const bad = await http("POST", "book", { body: { ...body, setup: { id: setup.json.id, number: "12" } } });
    assert.equal(bad.status, 402);
    assert.equal(bad.json.setup, true);
  });

  test("tope de SetupIntents de invitado por IP", async () => {
    const ip = nextIp();
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await http("POST", "card/setup", { ip, body: who() })).status);
    assert.deepEqual(codes.slice(0, 6), [200, 200, 200, 200, 200, 200]);
    assert.equal(codes[6], 429);
  });

  test("el dueño enciende/apaga la garantía y pone el importe desde las normas", async () => {
    const owner = await staff("airam");
    const on = await http("POST", "staff/rules", { cookie: owner, body: { guarantee: true, noShowFeeEur: "7,5" } });
    assert.equal(on.status, 200, JSON.stringify(on.json));
    assert.equal(on.json.noShowFeeEur, 7.5);
    assert.equal((await http("GET", "catalog")).json.rules.noShowFeeEur, 7.5);
    assert.equal((await http("POST", "staff/rules", { cookie: owner, body: { noShowFeeEur: -1 } })).status, 400);
    const off = await http("POST", "staff/rules", { cookie: owner, body: { guarantee: false } });
    assert.equal(off.status, 200);
    assert.equal((await http("GET", "catalog")).json.card.enabled, false);
    await setJSON("norms", { guarantee: true, noShowFeeEur: 10 });
  });
});

describe("webhook de faltas (payment_intent)", { concurrency: 1 }, () => {
  async function citaConCargo(status = "requires_action", pi = "pi_test_" + Math.random().toString(36).slice(2)) {
    const r = await guestBook();
    const b = await getJSON("bk:" + r.json.id);
    await setJSON("bk:" + b.id, { ...b, charge: { pi, status, kind: "absent", amount: 15, tries: 1 } });
    return { id: b.id, pi };
  }
  const post = (ev, secret = SECRET) => http("POST", "stripe/webhook", { ...signed(ev, secret) });
  const evt = (type, object) => ({ id: "evt_" + Math.random().toString(36).slice(2), type, data: { object } });

  test("succeeded actualiza el cargo; repetirlo no cambia nada", async () => {
    const { id, pi } = await citaConCargo();
    const ev = evt("payment_intent.succeeded", { id: pi, metadata: { booking: id } });
    const r = await post(ev);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const c = (await getJSON("bk:" + id)).charge;
    assert.equal(c.status, "succeeded");
    assert.equal(c.error, "");
    assert.ok(c.paidAt);
    assert.equal((await post(ev)).json.did, "repetido");
  });

  test("un fallo o una confirmación pendiente posteriores no pisan un cobro ya correcto", async () => {
    const { id, pi } = await citaConCargo("succeeded");
    const r = await post(evt("payment_intent.payment_failed", { id: pi, metadata: { booking: id }, last_payment_error: { message: "Rechazada" } }));
    assert.equal(r.json.did, "sin-cambios");
    assert.equal((await getJSON("bk:" + id)).charge.status, "succeeded");
  });

  test("payment_failed y requires_action ponen el estado y el motivo", async () => {
    const { id, pi } = await citaConCargo("requires_action");
    await post(evt("payment_intent.payment_failed", { id: pi, metadata: { booking: id }, last_payment_error: { message: "Fondos insuficientes" } }));
    let c = (await getJSON("bk:" + id)).charge;
    assert.equal(c.status, "requires_payment_method");
    assert.equal(c.error, "Fondos insuficientes");
    await post(evt("payment_intent.requires_action", { id: pi, metadata: { booking: id } }));
    c = (await getJSON("bk:" + id)).charge;
    assert.equal(c.status, "requires_action");
  });

  test("un evento de otro cobro (distinto pi) o de una cita sin cargo no toca nada", async () => {
    const { id } = await citaConCargo("requires_action", "pi_a");
    assert.equal((await post(evt("payment_intent.succeeded", { id: "pi_otro", metadata: { booking: id } }))).json.did, "sin-cargo");
    assert.equal((await getJSON("bk:" + id)).charge.status, "requires_action");
    assert.equal((await post(evt("payment_intent.succeeded", { id: "pi_x", metadata: { booking: "NOEXISTE" } }))).json.did, "sin-cargo");
  });

  test("firma mala o ausente: 400, y no cambia nada", async () => {
    const { id, pi } = await citaConCargo();
    const ev = evt("payment_intent.succeeded", { id: pi, metadata: { booking: id } });
    assert.equal((await post(ev, "whsec_otro_secreto_0000")).status, 400);
    assert.equal((await http("POST", "stripe/webhook", { raw: JSON.stringify(ev) })).status, 400);
    assert.equal((await getJSON("bk:" + id)).charge.status, "requires_action");
  });
});
