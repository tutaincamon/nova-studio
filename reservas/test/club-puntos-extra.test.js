// Puntos extra del Club (horas flojas, servicio premium, ropa) y referidos (premio para los dos con la
// primera cita completada, anti-autoinvitación). Config en POINTS.boost / POINTS.friendWelcome.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import handler from "../api/handler.js";
import { cmd, getJSON, setJSON } from "../api/_lib/store.js";
import { POINTS } from "../api/_lib/config.js";
import * as Boost from "../api/_lib/boost.js";
import * as T from "../api/_lib/time.js";

let ipn = 0;
const nextIp = () => "198.51.107." + (++ipn % 250);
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
// Entrar sin código del correo (como en local).
let prevLogin;
before(() => ((prevLogin = process.env.LOGIN_CON_CODIGO), (process.env.LOGIN_CON_CODIGO = "0")));
after(() => (prevLogin === undefined ? delete process.env.LOGIN_CON_CODIGO : (process.env.LOGIN_CON_CODIGO = prevLogin)));
const today = T.nowLocal().date;
// n-ésimo día futuro (a partir de 3 días) que cae en uno de los `wd` (0=domingo).
function dayOf(wd, n = 0) {
  let k = 0;
  for (let i = 3; ; i++) {
    const d = T.addDays(today, i);
    if (wd.includes(T.weekday(d)) && k++ === n) return d;
  }
}
let slotN = 0;
const nextTime = () => T.toHHMM(10 * 60 + 30 * (slotN++ % 8)); // 10:00 … 13:30
async function staffCookie() {
  const r = await http("POST", "staff/login", { body: { provider: "airam", pin: "1234" } });
  return r.cookies.find((c) => c.startsWith("nova_staff=")).split(";")[0];
}
async function client(email, name, extra = {}) {
  const ip = nextIp();
  const r = await http("POST", "auth/request", { body: { email }, ip });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const cookie = r.cookies.find((c) => c.startsWith("nova_s=")).split(";")[0];
  const n = await http("POST", "auth/name", { body: { name, ...extra }, cookie, ip });
  return { cookie, ip, email, name: n };
}
async function book(c, date, start, service = "corte") {
  const r = await http("POST", "book", { cookie: c.cookie, ip: c.ip, body: { service, provider: "airam", date, start, terms: true } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.id;
}
const club = async (c) => (await http("GET", "member", { cookie: c.cookie, ip: c.ip })).json;
const setBk = async (id, patch) => setJSON("bk:" + id, { ...(await getJSON("bk:" + id)), ...patch });
const pay = async (id) => {
  const b = await getJSON("bk:" + id);
  await setBk(id, { attendance: "done", pay: { id: "X" + id, amount: b.service.price, method: "efectivo" } });
};
// Puntos ganados sin el bonus de medallas (que depende de otras cosas, como el nº de amigos).
const pts = (m) => m.earned - (m.moves.find((x) => x.text === "Bonus de medallas")?.pts || 0);
const refOf = async (c) => (await getJSON("user:" + c.email)).ref;

describe("puntos extra: horas flojas y premium", () => {
  test("límites de la franja: 12:59 sí, 13:00 no; y martes sí, lunes no", () => {
    const tue = dayOf([2]);
    assert.equal(Boost.bookingPoints(15, "corte", tue, "00:00").pts, 300);
    assert.equal(Boost.bookingPoints(15, "corte", tue, "12:59").pts, 300);
    assert.equal(Boost.bookingPoints(15, "corte", tue, "13:00").pts, 150);
    assert.equal(Boost.bookingPoints(15, "corte", dayOf([1]), "10:00").pts, 150);
    assert.equal(Boost.bookingPoints(15, "corte", dayOf([5]), "10:00").pts, 150);
    assert.equal(Boost.bookingPoints(15, "corte", dayOf([2, 3, 4], 2), "10:00").mult, 2);
  });
  test("el extra no es retroactivo (since) y se puede apagar vaciando la lista", () => {
    assert.equal(Boost.bookingPoints(15, "corte", "2026-12-01", "10:00").pts, 150); // martes, pero antes de `since`
    const keep = POINTS.boost.offpeak;
    try {
      POINTS.boost.offpeak = [];
      assert.equal(Boost.bookingPoints(15, "corte", dayOf([2]), "10:00").pts, 150);
      assert.deepEqual(Boost.boostText(), []);
    } finally {
      POINTS.boost.offpeak = keep;
    }
  });
  test("servicio premium: multiplicador o puntos fijos, y se combina con horas flojas", () => {
    const fri = dayOf([5]);
    assert.equal(Boost.bookingPoints(36, "privado", fri, "10:00").pts, 540); // 360 × 1.5
    assert.equal(Boost.bookingPoints(19, "corte-barba", fri, "10:00").pts, 210); // 190 + 20
    const t = Boost.bookingPoints(36, "privado", dayOf([3]), "10:00");
    assert.equal(t.pts, 1080); // 360 × 2 × 1.5
    assert.deepEqual(t.tags, ["×2 horas flojas", "Premium"]);
  });
  test("el texto del Club sale de la config", () => {
    assert.match(Boost.boostText()[0], /martes a jueves antes de las 13:00 .*el doble de puntos/);
    const keep = POINTS.boost.offpeak;
    try {
      POINTS.boost.offpeak = [{ days: [6], from: "09:00", to: "11:00", mult: 3, label: "×3" }];
      assert.match(Boost.boostText()[0], /sábado de 09:00 a 11:00 .*×3 puntos/);
    } finally {
      POINTS.boost.offpeak = keep;
    }
  });
  test("avail enseña qué horas llevan ×2 (sin sesión) y cuántos puntos se ganan", async () => {
    const tue = dayOf([2]);
    const r = await http("GET", `avail&service=corte&provider=airam&month=${tue.slice(0, 7)}`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.base, 150);
    const early = r.json.days[tue].filter((t) => t < "13:00"),
      late = r.json.days[tue].filter((t) => t >= "13:00");
    assert.ok(early.length && late.length);
    for (const t of early) assert.deepEqual(r.json.boost[tue][t], { m: 2, pts: 300, label: "×2 horas flojas" });
    for (const t of late) assert.equal(r.json.boost[tue]?.[t], undefined);
    assert.equal(r.json.boost[dayOf([5])], undefined);
    const p = await http("GET", `avail&service=privado&provider=airam&month=${tue.slice(0, 7)}`);
    assert.equal(p.json.base, 540);
    assert.equal(p.json.baseLabel, "Premium");
    assert.ok(Array.isArray((await http("GET", "catalog")).json.boostText));
  });
  test("una cita cobrada en hora floja suma ×2 y el movimiento dice el motivo", async () => {
    const c = await client("boost-a@example.com", "Boost A");
    const normal = await book(c, dayOf([5]), "10:00");
    const flojo = await book(c, dayOf([2], 1), "10:00");
    const prem = await book(c, dayOf([5], 1), "11:00", "privado");
    for (const id of [normal, flojo, prem]) await pay(id);
    const m = await club(c);
    const mv = (when) => m.moves.find((x) => x.when.startsWith(when));
    assert.equal(mv(dayOf([5]) + " 10:00").pts, 150);
    assert.equal(mv(dayOf([5]) + " 10:00").why, undefined);
    assert.equal(mv(dayOf([2], 1) + " 10:00").pts, 300);
    assert.equal(mv(dayOf([2], 1) + " 10:00").why, "×2 horas flojas");
    assert.equal(mv(dayOf([5], 1) + " 11:00").pts, 540);
    assert.equal(mv(dayOf([5], 1) + " 11:00").why, "Premium");
    assert.equal(pts(m), POINTS.welcome + 150 + 300 + 540);
  });
  test("compra de ropa: +25 % al calcular, y lo ya guardado no se recalcula si cambia la config", async () => {
    assert.equal(Boost.shopPoints(40), 500); // 40 € × 10 × 1.25 (el cobro real lo cubre shop.test.js)
    const c = await client("boost-shop@example.com", "Boost Shop");
    const sh = { id: "STEST1", email: c.email, name: "Boost Shop", amount: 40, items: 1, points: 500, boost: POINTS.boost.shopLabel, date: today, created: today + " 10:00", by: "t" };
    await setJSON("sh:STEST1", sh);
    await cmd("SADD", "ush:" + c.email, "STEST1");
    const keep = POINTS.boost.shopMult;
    try {
      POINTS.boost.shopMult = 3;
      const mv = (await club(c)).moves.find((x) => x.text.startsWith("NOVA Supply"));
      assert.equal(mv.pts, 500);
      assert.equal(mv.why, POINTS.boost.shopLabel);
      assert.equal(Boost.shopPoints(40), 1200);
    } finally {
      POINTS.boost.shopMult = keep;
    }
  });
});

describe("referidos", () => {
  test("dos amigos: premio a los dos solo con la primera cita completada, una vez", async () => {
    const host = await client("ref-host@example.com", "Anfitrión Uno");
    const code = await refOf(host);
    const f1 = await client("ref-f1@example.com", "Amiga Uno", { ref: code });
    const f2 = await client("ref-f2@example.com", "Amigo Dos", { ref: code });
    assert.equal((await getJSON("user:" + f1.email)).referredBy, host.email);
    // Registrarse no da nada.
    let h = await club(host);
    assert.equal(pts(h), POINTS.welcome);
    assert.equal(h.friends.length, 2);
    assert.equal((await club(f1)).welcome.counted, false);
    const staff = await staffCookie();
    const b1 = await book(f1, dayOf([5], 2), nextTime());
    const state = (id, attendance) => http("POST", `staff/bookings/${id}/state`, { cookie: staff, body: { attendance } });
    // No presentado: no cuenta.
    await state(b1, "absent");
    assert.equal(pts(await club(host)), POINTS.welcome);
    assert.equal((await club(f1)).welcome.counted, false);
    // Otra cita completada (solo «Vino»): ahora sí, y solo una vez aunque se marque dos veces.
    const b2 = await book(f1, dayOf([5], 3), nextTime());
    await state(b2, "done");
    await state(b2, "done");
    h = await club(host);
    assert.equal(pts(h), POINTS.welcome + POINTS.perFriend);
    assert.equal(h.friends.filter((f) => f.counted).length, 1);
    const a = await club(f1);
    assert.equal(pts(a), POINTS.welcome + POINTS.friendWelcome); // la cita sin cobrar no da puntos propios
    assert.ok(a.welcome.counted);
    assert.ok(a.moves.some((x) => /^Regalo de Anfitri/.test(x.text) && x.pts === POINTS.friendWelcome));
    // Una segunda cita completada no repite el premio.
    const b3 = await book(f1, dayOf([5], 4), nextTime());
    await state(b3, "done");
    assert.equal(pts(await club(host)), POINTS.welcome + POINTS.perFriend);
    // Desmarcar la única completada lo quita (nada duplicado ni huérfano); la otra sigue contando.
    await state(b2, "unmarked");
    assert.equal(pts(await club(host)), POINTS.welcome + POINTS.perFriend);
    await state(b3, "unmarked");
    assert.equal(pts(await club(host)), POINTS.welcome);
    // El segundo amigo, por cobro.
    const c1 = await book(f2, dayOf([5], 5), nextTime());
    await pay(c1);
    await http("POST", "staff/bookings/" + c1 + "/state", { cookie: staff, body: { attendance: "done" } });
    h = await club(host);
    assert.equal(pts(h), POINTS.welcome + POINTS.perFriend);
  });
  test("una cita cancelada no cuenta", async () => {
    const host = await client("ref-host2@example.com", "Anfitrión Dos");
    const f = await client("ref-f3@example.com", "Amigo Tres", { ref: await refOf(host) });
    const id = await book(f, dayOf([5], 6), nextTime());
    await setBk(id, { status: "canceled", attendance: "done" });
    assert.equal(pts(await club(host)), POINTS.welcome);
    assert.equal((await club(f)).welcome.counted, false);
  });
  test("anti-autoinvitación: mismo correo o mismo móvil se rechaza", async () => {
    const host = await client("ref-host3@example.com", "Anfitrión Tres");
    await http("POST", "profile", { cookie: host.cookie, ip: host.ip, body: { name: "Anfitrión Tres", phone: "+34 611 22 33 44" } });
    const code = await refOf(host);
    const ru = (e) => client(e, "").then((c) => c);
    // Mismo móvil (otro formato) en otra cuenta nueva.
    const a = await ru("ref-self1@example.com");
    const r1 = await http("POST", "auth/name", { cookie: a.cookie, ip: a.ip, body: { name: "Falso Uno", phone: "611223344", ref: code } });
    assert.equal(r1.status, 400, JSON.stringify(r1.json));
    assert.equal((await getJSON("user:" + a.email)).referredBy, undefined);
    // Su propio código.
    const r2 = await http("POST", "auth/name", { cookie: host.cookie, ip: host.ip, body: { name: "Anfitrión Tres", ref: code } });
    assert.equal(r2.status, 400);
    // Mismo móvil que una ficha de reserva rápida del anfitrión (índice phone:).
    await cmd("SET", "phone:34699887766", host.email);
    const b = await ru("ref-self2@example.com");
    const r3 = await http("POST", "auth/name", { cookie: b.cookie, ip: b.ip, body: { name: "Falso Dos", phone: "+34 699 88 77 66", ref: code } });
    assert.equal(r3.status, 400);
    // Mismo correo (el invitador dejó ese como contacto de su ficha).
    await setJSON("user:" + host.email, { ...(await getJSON("user:" + host.email)), contact: "otro.correo@example.com" });
    const c = await ru("otro.correo+x@example.com");
    const r4 = await http("POST", "auth/name", { cookie: c.cookie, ip: c.ip, body: { name: "Falso Tres", ref: code } });
    assert.equal(r4.status, 400);
    // Un móvil que ya reservó como invitado: no es cliente nuevo.
    const g = "g.34677001122@guest.nova.local";
    await setJSON("user:" + g, { email: g, name: "Invitado", phone: "677001122", guest: true });
    await cmd("SET", "phone:34677001122", g);
    await cmd("SADD", "ubk:" + g, "BKX");
    const d = await ru("ref-self3@example.com");
    const r5 = await http("POST", "auth/name", { cookie: d.cookie, ip: d.ip, body: { name: "Falso Cuatro", phone: "677001122", ref: code } });
    assert.equal(r5.status, 400);
    // Un cliente nuevo de verdad sí entra.
    const ok = await ru("ref-ok@example.com");
    const r6 = await http("POST", "auth/name", { cookie: ok.cookie, ip: ok.ip, body: { name: "Amigo Bueno", phone: "655010203", ref: code } });
    assert.equal(r6.status, 200, JSON.stringify(r6.json));
    assert.equal((await getJSON("user:" + ok.email)).referredBy, host.email);
  });
  test("reserva rápida: la ficha guest suma puntos por su correo sintético; la cuenta posterior NO se enlaza sola", async () => {
    const phone = "+34 622 33 44 55";
    const r = await http("POST", "book", { body: { service: "corte", provider: "airam", date: dayOf([2], 3), start: "10:00", terms: true, name: "Turista Club", phone } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const b = await getJSON("bk:" + r.json.id);
    await pay(b.id);
    const ficha = await getJSON("user:" + b.email);
    assert.ok(ficha.guest);
    assert.equal(Boost.bookingPoints(15, "corte", b.date, b.start).pts, 300); // el ×2 es público, también sin cuenta
    // Cuenta nueva con el mismo móvil: hoy queda aparte (ficha guest propia); se deja documentado.
    const c = await client("turista-club@example.com", "Turista Club", { phone });
    const u = await getJSON("user:" + c.email);
    assert.notEqual(u.email, b.email);
    // Limitación conocida: la cuenta nueva se queda con el índice del móvil, pero los puntos y citas de la
    // ficha guest NO se pasan a ella (no hay fusión): siguen en g.<móvil>@guest.nova.local.
    assert.equal(await cmd("GET", "phone:34622334455"), c.email);
    assert.equal((await club(c)).earned, POINTS.welcome);
  });
});
