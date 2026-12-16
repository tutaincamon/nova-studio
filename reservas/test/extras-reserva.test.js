// Extras al reservar (barba, cejas…): el cliente manda solo ids; el servidor valida y calcula
// precio y minutos desde config.js, alarga la cita y bloquea el hueco siguiente.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import handler from "../api/handler.js";
import { getJSON } from "../api/_lib/store.js";
import { EXTRAS, SERVICES } from "../api/_lib/config.js";
import { readExtras, extrasFor, hasBeard } from "../api/_lib/extras.js";
import * as T from "../api/_lib/time.js";

let ipn = 0;
function http(method, route, { body, cookie } = {}) {
  const hdrs = new Map();
  let status = 200,
    out = "";
  const req = { method, url: "/api/handler?route=" + route, headers: { "content-type": "application/json", "x-forwarded-for": "198.51.110." + (++ipn % 250), host: "nova.test", ...(cookie ? { cookie } : {}) }, body: body ?? (method === "POST" ? {} : undefined) };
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
async function staff(provider = "airam") {
  const r = await http("POST", "staff/login", { body: { provider, pin: "1234" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.cookies.find((c) => c.startsWith("nova_staff=")).split(";")[0];
}
// Un martes-viernes de cada vez, lejos de hoy.
const days = [];
for (let i = 5, d; days.length < 12; i++) if ([2, 3, 4, 5].includes(T.weekday((d = T.addDays(T.nowLocal().date, i))))) days.push(d);
let phoneN = 0;
const newPhone = () => "+34 6" + String(20000000 + ++phoneN * 7919).slice(0, 8);
const book = (day, start, extra = {}, provider = "airam") =>
  http("POST", "book", { body: { service: "corte", provider, date: days[day], start, terms: true, name: "Cliente Prueba", phone: newPhone(), ...extra } });

describe("extras: reglas puras", () => {
  test("EXTRAS lleva minutos y los valores propuestos", () => {
    const m = Object.fromEntries(EXTRAS.map((e) => [e.id, e.minutes]));
    assert.deepEqual(m, { barba: 10, cejas: 0, diseno: 5, lavado: 5 });
  });
  test("«Corte y barba» ya incluye barba: no se ofrece ese extra", () => {
    const cb = SERVICES.find((s) => s.id === "corte-barba");
    assert.ok(hasBeard(cb));
    assert.equal(extrasFor(cb).some((e) => e.id === "barba"), false);
    // aunque la base de datos guarde una versión vieja sin el campo
    assert.ok(hasBeard({ id: "corte-barba", name: "Corte y barba" }));
    assert.equal(extrasFor(SERVICES.find((s) => s.id === "corte")).length, EXTRAS.length);
  });
  test("readExtras suma precio y minutos desde la config", () => {
    const r = readExtras(["barba", "lavado"], SERVICES[0]);
    assert.equal(r.total, 7);
    assert.equal(r.minutes, 15);
  });
});

describe("extras al reservar", { concurrency: 1 }, () => {
  test("el servidor ignora precios del cliente y guarda extras, total y duración", async () => {
    const r = await book(0, "10:00", { extras: ["barba", "diseno"], price: 1, extrasTotal: 0, duration: 5, service_price: 0 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const b = await getJSON("bk:" + r.json.id);
    assert.deepEqual(b.extras, [
      { id: "barba", name: "Barba", price: 4, minutes: 10 },
      { id: "diseno", name: "Diseño / líneas", price: 3, minutes: 5 },
    ]);
    assert.equal(b.extrasTotal, 7);
    assert.equal(b.service.price, 15);
    assert.equal(b.price, 22);
    assert.equal(b.duration, 45);
    assert.equal(b.end, "10:45");
  });
  test("extras con precio mandado por el cliente (objetos) se rechazan", async () => {
    const r = await book(0, "12:00", { extras: [{ id: "barba", price: 0 }] });
    assert.equal(r.status, 400);
    const r2 = await book(0, "12:00", { extras: "barba" });
    assert.equal(r2.status, 400);
  });
  test("ids desconocidos o duplicados se rechazan y no se guarda nada", async () => {
    const bad = await book(0, "12:00", { extras: ["barba", "inventado"] });
    assert.equal(bad.status, 400);
    const dup = await book(0, "12:00", { extras: ["cejas", "cejas"] });
    assert.equal(dup.status, 400);
    const free = await book(0, "12:00"); // la hora sigue libre
    assert.equal(free.status, 200, JSON.stringify(free.json));
    assert.equal((await getJSON("bk:" + free.json.id)).extras, undefined);
  });
  test("barba no se permite con «corte y barba»; cejas sí", async () => {
    const no = await book(1, "10:00", { service: "corte-barba", extras: ["barba"] });
    assert.equal(no.status, 400);
    assert.match(no.json.error || "", /incluido|ya va/i);
    const ok = await book(1, "10:00", { service: "corte-barba", extras: ["cejas"] });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const b = await getJSON("bk:" + ok.json.id);
    assert.equal(b.price, 22);
    assert.equal(b.duration, 30); // cejas: 0 minutos
  });
  test("la duración con extras bloquea el hueco siguiente", async () => {
    // Citas de 11:00 en adelante: una con barba+diseño+lavado (30 + 20 = 50 min) ocupa de 11:00 a 11:50.
    const a = await book(2, "11:00", { extras: ["barba", "diseno", "lavado"] }, "noa");
    assert.equal(a.status, 200, JSON.stringify(a.json));
    assert.equal((await getJSON("bk:" + a.json.id)).end, "11:50");
    const clash = await book(2, "11:30", {}, "noa");
    assert.equal(clash.status, 409);
    const after = await book(2, "12:00", {}, "noa");
    assert.equal(after.status, 200, JSON.stringify(after.json));
  });
  test("la disponibilidad cuenta los minutos de los extras", async () => {
    const occupied = await book(3, "11:00", {}, "ehedey");
    assert.equal(occupied.status, 200);
    const month = days[3].slice(0, 7);
    const q = (extras) => http("GET", `avail&service=corte&provider=ehedey&month=${month}${extras ? "&extras=" + extras : ""}`);
    const plain = await q("");
    assert.ok(plain.json.days[days[3]].includes("10:30"), "sin extras, 10:30 cabe antes de las 11:00");
    const withExtras = await q("barba"); // 30 + 10 = 40 min: 10:30-11:10 pisa la cita de las 11:00
    assert.equal(withExtras.json.days[days[3]].includes("10:30"), false);
    assert.ok(withExtras.json.days[days[3]].includes("10:00"));
    assert.equal(withExtras.json.duration, 40);
    assert.equal((await q("barba,barba")).status, 400);
  });
  test("reservar con una hora que con los extras ya no cabe da 409", async () => {
    const r = await book(3, "10:30", { extras: ["barba"] }, "ehedey");
    assert.equal(r.status, 409);
  });
  test("reprogramar conserva extras y duración y respeta el hueco", async () => {
    const r = await book(4, "10:00", { extras: ["barba"] }, "airam");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const cookie = await staff("airam");
    // hueco ocupado a las 14:00 → con 40 min no cabe a las 13:30
    await book(4, "14:00", {}, "airam");
    const bad = await http("POST", `bookings/${r.json.id}/move`, { cookie, body: { date: days[4], start: "13:30" } });
    assert.equal(bad.status, 409);
    const ok = await http("POST", `bookings/${r.json.id}/move`, { cookie, body: { date: days[5], start: "16:00" } });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const b = await getJSON("bk:" + r.json.id);
    assert.equal(b.date, days[5]);
    assert.equal(b.end, "16:40");
    assert.equal(b.duration, 40);
    assert.deepEqual(b.extras.map((e) => e.id), ["barba"]);
    assert.equal(b.price, 19);
  });
  test("el catálogo publica los extras con sus minutos", async () => {
    const r = await http("GET", "catalog");
    assert.equal(r.json.extras.find((e) => e.id === "barba").minutes, 10);
  });
});
