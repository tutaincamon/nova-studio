// Ranking del mes con premio: puntos del mes por fecha (límites de mes), reinicio sin tocar total ni liga,
// minPoints, top 3 y desempate, cierre idempotente, «Entregado» solo para el equipo y privacidad.
// Config en MONTHLY (config.js); cuentas de fechas en api/_lib/monthly.js.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import handler from "../api/handler.js";
import { cmd, getJSON, setJSON } from "../api/_lib/store.js";
import { MONTHLY, POINTS } from "../api/_lib/config.js";
import * as Mo from "../api/_lib/monthly.js";
import * as T from "../api/_lib/time.js";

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
let prevLogin, prevSince;
before(() => {
  prevLogin = process.env.LOGIN_CON_CODIGO;
  process.env.LOGIN_CON_CODIGO = "0";
  prevSince = POINTS.boost.since;
  POINTS.boost.since = "2999-01-01"; // sin extras: los puntos son importe × POINTS.perEuro
});
after(() => {
  prevLogin === undefined ? delete process.env.LOGIN_CON_CODIGO : (process.env.LOGIN_CON_CODIGO = prevLogin);
  POINTS.boost.since = prevSince;
});
const today = T.nowLocal().date;
const cur = today.slice(0, 7);
const prev = Mo.shiftMonth(cur, -1);
const lastPrev = T.addDays(cur + "-01", -1);
// Hueco libre distinto cada vez: 8 horas por día, en días de martes a sábado a partir de dentro de 3 días.
let slotN = 0;
function nextSlot() {
  const n = slotN++;
  let k = -1;
  for (let i = 3; ; i++) {
    const d = T.addDays(today, i);
    if (T.weekday(d) !== 0 && T.weekday(d) !== 1 && ++k === Math.floor(n / 8)) return { date: d, start: T.toHHMM(10 * 60 + 30 * (n % 8)) };
  }
}
async function staffCookie() {
  const r = await http("POST", "staff/login", { body: { provider: "airam", pin: "1234" } });
  return r.cookies.find((c) => c.startsWith("nova_staff=")).split(";")[0];
}
async function client(email, name) {
  const ip = nextIp();
  const r = await http("POST", "auth/request", { body: { email }, ip });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const cookie = r.cookies.find((c) => c.startsWith("nova_s=")).split(";")[0];
  await http("POST", "auth/name", { body: { name }, cookie, ip });
  await cmd("SET", "seen:" + email, today); // «ha entrado en la app»: sale en el ranking
  return { cookie, ip, email, name };
}
// Una cita cobrada `amount` € en la fecha y hora dadas (se reserva en el futuro y se mueve de fecha).
async function paid(c, date, start, amount) {
  const r = await http("POST", "book", { cookie: c.cookie, ip: c.ip, body: { service: "corte", provider: "airam", ...nextSlot(), terms: true } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const b = await getJSON("bk:" + r.json.id);
  await setJSON("bk:" + b.id, { ...b, date, start, attendance: "done", pay: { id: "P" + b.id, amount, method: "efectivo" } });
  return b.id;
}
const resync = (c) => http("POST", "profile/rank", { cookie: c.cookie, ip: c.ip, body: { show: c.hidden === true ? false : true } });
const rank = (c, q = "") => http("GET", "ranking" + (q ? "&" + q : ""), { cookie: c.cookie, ip: c.ip });
const member = async (c) => (await http("GET", "member", { cookie: c.cookie, ip: c.ip })).json;

describe("puntos del mes: cuentas de fechas", () => {
  test("último día de mes 23:59 es de ese mes; día 1 00:00 es del siguiente", () => {
    const m = Mo.byMonth([
      { when: "2026-11-30 23:59", pts: 100 },
      { when: "2026-12-01 00:00", pts: 40 },
      { when: "2026-12-01 00:00", pts: -50 },
      { when: "", pts: 999 },
    ]);
    assert.deepEqual(m, { "2026-11": [100, 43199], "2026-12": [40, 0] });
    assert.deepEqual(Mo.byMonth([{ when: "2028-02-29 12:00", pts: 5 }]), { "2028-02": [5, 28 * 1440 + 720] });
  });
  test("días que quedan y cambio de año", () => {
    assert.equal(Mo.daysLeft("2026-12-31"), 1);
    assert.equal(Mo.daysLeft("2026-12-01"), 31);
    assert.equal(Mo.daysLeft("2027-02-28"), 1);
    assert.equal(Mo.shiftMonth("2026-01", -1), "2025-12");
    assert.equal(Mo.shiftMonth("2026-12", 1), "2027-01");
  });
  test("desempate: a igualdad de puntos, sube quien llegó antes; más puntos siempre gana", () => {
    assert.ok(Mo.score(600, 100) > Mo.score(600, 200));
    assert.ok(Mo.score(601, 43199) > Mo.score(600, 0));
    assert.equal(Mo.pointsOfScore(Mo.score(600, 100)), 600);
  });
  test("minPoints y premios parciales", () => {
    const rows = [{ email: "a", pts: 400 }, { email: "b", pts: 200 }, { email: "c", pts: 100 }, { email: "d", pts: 90 }];
    const prizes = [{ place: 1, name: "X" }, { place: 2, name: "Y" }, { place: 3, name: "Z" }];
    assert.deepEqual(Mo.pickWinners(rows, prizes, 150).map((w) => [w.place, w.email]), [[1, "a"], [2, "b"]]);
    assert.deepEqual(Mo.pickWinners(rows, prizes.slice(0, 1), 0).map((w) => w.email), ["a"]);
    assert.equal(Mo.pickWinners(rows, prizes, 1000).length, 0);
  });
});

describe("ranking del mes (servidor)", () => {
  let a, b, c, d, e, staff;
  before(async () => {
    staff = await staffCookie();
    [a, b, c, d, e] = [await client("mes-a@x.com", "Ana Mes"), await client("mes-b@x.com", "Beto Mes"), await client("mes-c@x.com", "Carla Mes"), await client("mes-d@x.com", "Dani Mes"), await client("mes-e@x.com", "Eva Oculta")];
    // Mes pasado. A y B acaban con 600; B llegó antes (el 6) y A el último día a las 23:59.
    await paid(b, prev + "-05", "10:00", 30);
    await paid(b, prev + "-06", "10:00", 30);
    await paid(a, prev + "-10", "10:00", 30);
    await paid(a, lastPrev, "23:59", 30);
    await paid(c, prev + "-12", "10:00", 20); // 200
    await paid(d, prev + "-12", "11:00", 10); // 100: no llega a minPoints
    await paid(e, prev + "-02", "10:00", 90); // 900, pero se oculta
    // Este mes: A suma 300 el día 1 a las 00:00.
    await paid(a, cur + "-01", "00:00", 30);
    await http("POST", "profile/rank", { cookie: e.cookie, ip: e.ip, body: { show: false } });
    e.hidden = true;
    for (const x of [a, b, c, d]) await resync(x);
  });

  test("sin period el ranking es el de siempre (total) y el mes no toca total ni liga", async () => {
    const r = await rank(a);
    assert.equal(r.status, 200);
    assert.equal(r.json.period, undefined);
    assert.equal(r.json.month, undefined);
    const m = await member(a);
    assert.equal(r.json.me.p, m.earned);
    assert.ok(m.earned >= 100 + 600 + 300, "total = bienvenida + mes pasado + este mes");
    const mo = await rank(a, "period=month");
    assert.equal(mo.json.period, "month");
    assert.equal(mo.json.me.p, 100 + 300, "este mes: la bienvenida (alta de hoy) y lo de este mes, no el mes pasado");
    assert.equal(mo.json.me.p < r.json.me.p, true);
    assert.equal(mo.json.month.id, cur);
    assert.ok(mo.json.month.left >= 1 && mo.json.month.left <= 31);
    assert.equal(mo.json.month.prizes.length, 3);
  });

  test("este mes: lista con solo los puntos del mes y sin ocultos", async () => {
    const mo = await rank(a, "period=month");
    assert.deepEqual(mo.json.rows[0] && [mo.json.rows[0].n, mo.json.rows[0].p, mo.json.rows[0].r], ["Ana Mes", 400, 1]);
    assert.deepEqual(mo.json.rows.slice(1).map((x) => [x.n, x.p].join()).sort(), ["Beto Mes,100", "Carla Mes,100", "Dani Mes,100"], "los demás solo suman su bienvenida");
    assert.ok(!mo.json.rows.some((x) => /Eva/.test(x.n)), "el oculto no sale");
    assert.equal(mo.json.month.gap, 0);
    const mc = await rank(c, "period=month");
    assert.equal(mc.json.me.p, 100, "solo la bienvenida de este mes");
    assert.equal(mc.json.month.gap, 50, "le faltan 50 para el mínimo de 150");
  });

  test("la bienvenida cuenta en el mes del alta (con su fecha), no en otro", async () => {
    const mo = await rank(a, "period=month");
    assert.equal(mo.json.rows.find((x) => x.n === "Beto Mes").p, POINTS.welcome, "alta de este mes: suma la bienvenida");
    // Un alta del mes pasado: la bienvenida cuenta allí y no en este mes.
    const f = await client("mes-f@x.com", "Fran Viejo");
    const u = await getJSON("user:" + f.email);
    await setJSON("user:" + f.email, { ...u, created: prev + "-03 10:00" });
    await resync(f);
    const mf = await rank(f, "period=month");
    assert.equal(mf.json.me, null, "su bienvenida es de otro mes: este mes no suma");
    assert.ok(!mf.json.rows.some((x) => x.n === "Fran Viejo"));
    const mem = await member(f);
    assert.equal(mem.byMonth[prev][0], POINTS.welcome, "cuenta en el mes del alta");
    assert.equal(mem.byMonth[cur], undefined);
    assert.equal((await rank(f)).json.me.p, mem.earned, "el total no cambia");
  });

  test("GET ranking por defecto sigue igual (lista de siempre)", async () => {
    const r = await rank(a);
    assert.equal(r.json.period, undefined);
    assert.ok(r.json.rows.length >= 4 && r.json.rows[0].p >= r.json.rows[1].p);
    assert.equal(r.json.rows.find((x) => x.me).p, r.json.me.p);
  });

  test("cierre: top 3 con desempate, minPoints y privacidad", async () => {
    const r = await http("GET", "staff/ranking", { cookie: staff });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const w = r.json.winners.find((x) => x.month === prev);
    assert.ok(w, "el mes pasado está cerrado");
    assert.deepEqual(w.winners.map((x) => [x.place, x.name, x.pts]), [[1, "Beto Mes", 600], [2, "Ana Mes", 600], [3, "Carla Mes", 200]]);
    assert.equal(w.winners[0].contact, "mes-b@x.com");
    assert.equal(w.winners[0].prize.name, MONTHLY.prizes[0].name);
    assert.equal(w.winners[0].delivered, false);
    assert.ok(!w.winners.some((x) => /Dani|Eva/.test(x.name)), "ni el que no llega al mínimo ni el oculto");
    const rec = await getJSON("lbw:" + prev);
    assert.equal(rec.winners.length, 3);
    assert.ok(rec.winners[0].id && rec.winners[0].email);
  });

  test("cierre idempotente: no cambia aunque luego haya más cobros", async () => {
    const before = JSON.stringify(await getJSON("lbw:" + prev));
    await paid(d, prev + "-20", "10:00", 500);
    await resync(d);
    await rank(a, "period=month");
    await http("GET", "staff/ranking", { cookie: staff });
    assert.equal(JSON.stringify(await getJSON("lbw:" + prev)), before);
    // Y el ranking de este mes sigue sin él.
    const mo = await rank(a, "period=month");
    assert.equal(mo.json.rows.find((x) => x.n === "Dani Mes").p, 100, "los 500 € del mes pasado no suman a este mes");
  });

  test("solo el ganador ve el aviso, hasta que se entregue", async () => {
    const wb = await rank(b, "period=month");
    assert.deepEqual(wb.json.won, { month: prev, place: 1, prize: MONTHLY.prizes[0].name });
    assert.equal((await rank(b)).json.won?.place, 1, "también en el ranking de siempre");
    assert.equal((await rank(d, "period=month")).json.won, undefined);
    assert.equal((await rank(e, "period=month")).json.won, undefined);
  });

  test("«Entregado»: solo el equipo, idempotente, con quién y cuándo", async () => {
    const body = { month: prev, place: 1 };
    assert.equal((await http("POST", "staff/ranking/entregado", { body })).status, 401);
    assert.equal((await http("POST", "staff/ranking/entregado", { body, cookie: b.cookie })).status, 401);
    assert.equal((await http("POST", "staff/ranking/entregado", { body: { month: prev, place: 9 }, cookie: staff })).status, 404);
    assert.equal((await http("POST", "staff/ranking/entregado", { body: { month: "xx", place: 1 }, cookie: staff })).status, 400);
    const r1 = await http("POST", "staff/ranking/entregado", { body, cookie: staff });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.by, "airam");
    const rec = await getJSON("lbw:" + prev);
    assert.equal(rec.winners[0].delivered, true);
    assert.equal(rec.winners[0].by, "airam");
    const at = rec.winners[0].at;
    const r2 = await http("POST", "staff/ranking/entregado", { body, cookie: staff });
    assert.equal(r2.json.already, true);
    assert.equal((await getJSON("lbw:" + prev)).winners[0].at, at);
    assert.equal((await rank(b, "period=month")).json.won, undefined, "entregado: el aviso desaparece");
    assert.equal((await rank(a, "period=month")).json.won.place, 2, "los demás siguen con su aviso");
  });

  test("ranking de amigos del mes y mes apagado", async () => {
    const f = await rank(a, "period=month&scope=friends");
    assert.equal(f.json.rows.length, 1);
    assert.equal(f.json.rows[0].p, 400);
    MONTHLY.enabled = false;
    try {
      const r = await rank(a, "period=month");
      assert.equal(r.json.period, undefined, "apagado: vuelve al ranking de siempre");
      assert.equal((await http("GET", "staff/ranking", { cookie: staff })).json.enabled, false);
    } finally {
      MONTHLY.enabled = true;
    }
  });
});
