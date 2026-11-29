// Marca de demostración (Faro): el build genera una copia sin ningún rastro de
// Nova, que arranca en modo demo con su propio prefijo, y la marca por defecto
// no cambia.
import assert from "node:assert/strict";
import { before, after, describe, test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { build, leaksIn } = await import("../scripts/build-brand.js");

const out = mkdtempSync(join(tmpdir(), "faro-"));
after(() => rmSync(out, { recursive: true, force: true }));
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));

describe("build de la marca demo", () => {
  let res;
  before(async () => {
    // Las imágenes definitivas van en brands/demo/assets/: aquí no hacen falta.
    res = await build("demo", out, { allowMissingAssets: true });
  });

  test("(a) la copia se genera, con lo que toca y sin lo que no", () => {
    for (const f of ["index.html", "app.js", "panel.js", "sw.js", "api/handler.js", "api/_lib/brand.json", "package.json", "vercel.json"]) assert.ok(existsSync(join(out, f)), f);
    for (const f of ["test", "scripts", "brands", "dev-seed.js", "dev-server.js", "node_modules", "package-lock.json"]) assert.ok(!existsSync(join(out, f)), f);
    assert.equal(JSON.parse(readFileSync(join(out, "package.json"), "utf8")).name, "faro-demo");
    assert.ok(existsSync(join(out, "assets/fonts")) && existsSync(join(out, "assets/leaflet")));
    assert.ok(!existsSync(join(out, "assets/airam.jpg")) && !existsSync(join(out, "assets/noa.jpg")), "las imágenes de Nova no se copian");
    assert.match(readFileSync(join(out, "sw.js"), "utf8"), /const CACHE = "faro-demo-v1"/);
    const v = JSON.parse(readFileSync(join(out, "vercel.json"), "utf8"));
    assert.equal(v.crons[0].path, "/api/cron/tick");
    assert.match(v.functions["api/handler.js"].includeFiles, /assets\/supply\/\*\*/);
    assert.ok(res.assets.includes("ruben.jpg") && res.assets.includes("supply/gorra-negra.jpg"));
    assert.match(readFileSync(join(out, "api/_lib/oferta.js"), "utf8"), /URL_POR_DEFECTO = "off"/);
    assert.match(readFileSync(join(out, "api/_lib/supply.js"), "utf8"), /FOTO_WEB = ""/);
  });

  test("(a) sin imágenes y sin permiso para faltar, el build falla con un error claro", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "faro-x-"));
    try {
      if (existsSync(join(root, "brands/demo/assets/ruben.jpg"))) return; // ya están las reales
      await assert.rejects(build("demo", tmp), /Faltan imágenes[\s\S]*assets\/ruben\.jpg/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("(b) ningún rastro de Nova en contenido ni en nombres", () => {
    const re = /nova|airam|ehedey|noah?\b|marrero|matas|vecindario|novasupply/i;
    for (const f of walk(out)) {
      const rel = relative(out, f);
      assert.equal(leaksIn(rel).length, 0, rel);
      if (!/\.(js|html|css|json|webmanifest|xml|txt|md)$/.test(f)) continue;
      // «renovación» / «novalidate» son español/HTML normal.
      const t = readFileSync(f, "utf8").replace(/renova\w*|novalidate/gi, "");
      assert.ok(!re.test(t), `${rel}: ${t.match(re)?.[0]}`);
    }
  });

  test("(b) el detector de rastros caza lo que tiene que cazar", () => {
    assert.deepEqual(leaksIn("a\nSupernova\nb\nrenovación y novalidate\nel 658 356 428"), [2, 5]);
  });
});

describe("la copia, en modo demo y en memoria", () => {
  const RE = /nova|airam|ehedey|noah?\b|marrero|matas|vecindario|novasupply/i;
  const clean = (s) => s.replace(/renova\w*|novalidate/gi, "");
  let handler, store;
  before(async () => {
    process.env.MODO_DEMO = "1";
    process.env.STORE_PREFIX = "bfaro-demo:";
    delete process.env.KV_REST_API_URL;
    delete process.env.UPSTASH_REDIS_REST_URL;
    const href = (p) => pathToFileURL(join(out, p)).href;
    handler = (await import(href("api/handler.js"))).default;
    store = await import(href("api/_lib/store.js"));
    const ctx = process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_TEST_CONTEXT; // la primera petición siembra y quita el aviso de pruebas
    try {
      await http("GET", "catalog");
    } finally {
      process.env.NODE_TEST_CONTEXT = ctx;
    }
  });
  let ipn = 0;
  function http(method, route, { body, cookie } = {}) {
    const hdrs = new Map();
    let status = 200,
      text = "";
    const req = { method, url: "/api/handler?route=" + route, headers: { "content-type": "application/json", "x-forwarded-for": "198.51.104." + (++ipn % 250), host: "demo.test", ...(cookie ? { cookie } : {}) }, body: body ?? (method === "POST" ? {} : undefined) };
    const res = { setHeader: (k, v) => hdrs.set(String(k).toLowerCase(), v), getHeader: (k) => hdrs.get(String(k).toLowerCase()), end: (b) => (text = b == null ? "" : String(b)) };
    Object.defineProperty(res, "statusCode", { get: () => status, set: (v) => (status = v) });
    return handler(req, res).then(() => ({ status, text, json: text ? JSON.parse(text) : null, cookies: [].concat(hdrs.get("set-cookie") || []) }));
  }
  const noLeak = (label, text) => assert.ok(!RE.test(clean(text)), `${label}: ${clean(text).match(RE)?.[0]}`);

  test("(c) catálogo y tienda: Faro, nada de Nova", async () => {
    const c = await http("GET", "catalog");
    assert.equal(c.status, 200);
    noLeak("catalog", c.text);
    assert.equal(c.json.business.name, "Faro Barber Club");
    assert.deepEqual(c.json.providers.map((p) => p.id), ["ruben", "dailos", "nayra"]);
    assert.deepEqual(c.json.services.map((s) => s.price).slice(0, 3), [14, 18, 34]);
    assert.equal(c.json.shop.name, "Faro Supply");
    const s = await http("GET", "shop");
    assert.equal(s.status, 200);
    noLeak("shop", s.text);
    assert.match(s.text, /Faro/);
    assert.ok(s.json.prendas.some((p) => p.id === "camiseta-negra" && p.precio === 25));
  });

  test("(c) resumen del mes del dueño", async () => {
    const l = await http("POST", "staff/login", { body: { provider: "ruben", pin: "1234" } });
    assert.equal(l.status, 200);
    const cookie = l.cookies.find((x) => x.startsWith("faro_staff=")).split(";")[0];
    const r = await http("GET", "staff/resumen", { cookie });
    assert.equal(r.status, 200);
    noLeak("resumen", r.text);
    assert.match(r.text, /Rubén Castellano/);
    assert.ok(r.json.shop.count > 0 && r.json.shop.total > 0);
  });

  test("(c) todas las claves van por el prefijo propio (nada «bnova»)", () => {
    const keys = store.memKeys();
    assert.ok(keys.length > 20);
    assert.ok(keys.every((k) => k.startsWith("bfaro-demo:")), keys.filter((k) => !k.startsWith("bfaro-demo:")).join(","));
    assert.ok(keys.some((k) => k.startsWith("bfaro-demo:shared:supply:")));
  });
});

describe("la marca por defecto no cambia", () => {
  test("(d) config.js sin brand.json sigue siendo NOVA Studio", async () => {
    assert.ok(!existsSync(join(root, "api/_lib/brand.json")));
    const c = await import("../api/_lib/config.js");
    assert.equal(c.BRAND, null);
    assert.equal(c.BUSINESS.name, "NOVA Studio");
    assert.deepEqual(c.PROVIDERS.map((p) => p.id), ["airam", "ehedey", "noa"]);
    assert.equal(c.SHOP.label, "novasupply.es");
    const s = await import("../api/_lib/supply.js");
    assert.equal(s.SEED[1].id, "camiseta-rosa");
    assert.equal(s.FOTO_WEB, "https://www.novasupply.es/");
    const o = await import("../api/_lib/oferta.js");
    assert.equal(o.URL_POR_DEFECTO, "https://www.novasupply.es/oferta.js");
  });

  test("con STORE_PREFIX=bfaro-demo: ninguna clave escrita empieza por «bnova»", () => {
    const code = `process.env.MODO_DEMO="1"; const { ensureDemoSeed } = await import("./api/_lib/demo-seed.js"); const s = await import("./api/_lib/store.js");
      await ensureDemoSeed(); await s.cmd("SET","a","1"); await s.sharedPipe([["SET","supply:x","1"]]);
      console.log(JSON.stringify([s.prefix(), s.SHARED_DEMO, s.memKeys()]));`;
    const [pre, shared, keys] = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, env: { PATH: process.env.PATH, STORE_PREFIX: "bfaro-demo:" } }).toString());
    assert.equal(pre, "bfaro-demo:");
    assert.equal(shared, "bfaro-demo:shared:");
    assert.ok(keys.length > 20 && keys.every((k) => k.startsWith("bfaro-demo:") && !k.startsWith("bnova")), keys.filter((k) => !k.startsWith("bfaro-demo:")).join(","));
    assert.ok(keys.includes("bfaro-demo:shared:supply:x"));
  });
});
