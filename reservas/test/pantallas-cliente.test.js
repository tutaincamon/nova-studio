// Recorre las pantallas del cliente en un Chrome sin pantalla (CDP, sin dependencias)
// y falla si sale «Vaya…» o hay una excepción / console.error en la página.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const root = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  for (const c of ["/usr/bin/google-chrome", "google-chrome", "chromium", "chromium-browser"]) {
    try {
      return c.startsWith("/") ? (existsSync(c) ? c : null) || null : execSync(`command -v ${c}`, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null;
    } catch {}
  }
  return null;
}
const freePort = () =>
  new Promise((res) => {
    const s = createServer().listen(0, () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });

test("pantallas del cliente sin errores de render", async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip("No hay Chrome/Chromium instalado: se omite la prueba de pantallas.");

  const procs = [];
  const dir = mkdtempSync(join(tmpdir(), "nova-chrome-"));
  try {
    const port = await freePort();
    const srv = spawn("node", ["dev-server.js", String(port)], { cwd: root, env: { ...process.env, MODO_DEMO: "1" }, stdio: "ignore" });
    procs.push(srv);
    const base = `http://localhost:${port}`;
    for (let i = 0; ; i++) {
      try {
        if ((await fetch(base + "/api/catalog")).ok) break;
      } catch {}
      assert.ok(i < 100, "El servidor no arrancó");
      await sleep(150);
    }

    const ch = spawn(chrome, ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "about:blank"], { stdio: "ignore" });
    procs.push(ch);
    let dtp;
    for (let i = 0; ; i++) {
      try {
        dtp = readFileSync(join(dir, "DevToolsActivePort"), "utf8").split("\n");
        if (dtp[1]) break;
      } catch {}
      assert.ok(i < 100, "Chrome no arrancó");
      await sleep(150);
    }
    const cport = dtp[0];
    const targets = await (await fetch(`http://127.0.0.1:${cport}/json/list`)).json();
    const pg = targets.find((x) => x.type === "page");
    const ws = new WebSocket(pg.webSocketDebuggerUrl);
    await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
    let seq = 0;
    const waiting = new Map();
    const problems = [];
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id && waiting.has(d.id)) {
        const { r, j } = waiting.get(d.id);
        waiting.delete(d.id);
        d.error ? j(new Error(d.error.message)) : r(d.result);
      } else if (d.method === "Runtime.exceptionThrown") {
        const e = d.params.exceptionDetails;
        problems.push("excepción: " + (e.exception?.description || e.text));
      } else if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") {
        problems.push("console.error: " + d.params.args.map((a) => a.value ?? a.description).join(" "));
      }
    };
    const send = (method, params = {}) =>
      new Promise((r, j) => {
        const id = ++seq;
        waiting.set(id, { r, j });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evalJs = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await send("Emulation.setLocaleOverride", { locale: "es-ES" }).catch(() => {});
    await send("Emulation.setUserAgentOverride", {
      acceptLanguage: "es-ES,es",
      userAgent: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36",
    });

    const goto = async (url) => {
      await send("Page.navigate", { url });
      await sleep(300);
    };
    // Espera a que #app tenga contenido y no esté cargando; devuelve su texto.
    const settle = async (label) => {
      let txt = "";
      for (let i = 0; i < 60; i++) {
        const r = await evalJs(`(()=>{const a=document.querySelector('#app');return a?JSON.stringify({l:a.classList.contains('is-loading'),h:a.innerHTML.length,t:a.innerText}):null})()`).catch(() => null);
        if (r) {
          const o = JSON.parse(r);
          txt = o.t;
          if (!o.l && o.h > 0) {
            await sleep(250); // por si re-renderiza
            return await evalJs(`document.querySelector('#app').innerText`);
          }
        }
        await sleep(150);
      }
      assert.fail(`${label}: #app no terminó de cargar`);
    };
    const visit = async (label, hash, extra) => {
      const before = problems.length;
      await evalJs(`location.hash=${JSON.stringify(hash)}`);
      await sleep(150);
      const txt = await settle(label);
      assert.ok(!/Vaya…|Vaya\.\.\./.test(txt), `${label}: pantalla de error → ${txt.slice(0, 200)}`);
      assert.ok(!/is not a function/.test(txt), `${label}: ${txt.slice(0, 200)}`);
      if (extra) extra(txt);
      assert.deepEqual(problems.slice(before), [], `${label}: errores de página`);
    };

    // (a) sin sesión
    await goto(base + "/#home");
    await settle("inicio");
    for (const h of ["home", "servicios", "bookings", "rewards", "ranking", "profile", "login"]) await visit("sin sesión #" + h, h);
    {
      const before = problems.length;
      await goto(base + "/reservar");
      const txt = await settle("/reservar");
      assert.ok(!/Vaya…/.test(txt), "/reservar: " + txt.slice(0, 200));
      assert.deepEqual(problems.slice(before), [], "/reservar: errores de página");
    }

    // (b) entrar en la demo
    await goto(base + "/#home");
    await settle("inicio");
    const res = await evalJs(`(async()=>{
      const p=async(u,b)=>{const r=await fetch(u,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});return r.json()};
      let r=await p("/api/auth/request",{email:"vip@demo.nova.test"});
      if(r.needName) r=await p("/api/auth/name",{name:"Vip Demo"});
      return JSON.stringify(r)})()`);
    assert.ok(!/error/i.test(res) || /needName|direct|ok/.test(res), "No se pudo entrar en la demo: " + res);
    await send("Page.reload");
    await sleep(500);
    await settle("inicio con sesión");

    // (c) con sesión
    await visit("#home", "home");
    await visit("#bookings", "bookings");
    await visit("#rewards", "rewards", (txt) => assert.match(txt, /TUS PUNTOS/i, "#rewards debe mostrar «TUS PUNTOS»"));
    await visit("#ranking", "ranking");
    await visit("#ranking/amigos", "ranking/amigos");
    await visit("#ranking", "ranking (total y mes)");
    if (await evalJs(`!!document.querySelector('#rk-month')`)) {
      const order = await evalJs(`(() => { const a = document.querySelector('#rk-total'), b = document.querySelector('#rk-month'); return !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING); })()`);
      assert.equal(order, true, "#ranking: el total debe ir ANTES que el mes en el DOM");
    }
    await visit("#profile", "profile");
    for (const h of ["productos", "supply", "formacion", "login", "servicios"]) await visit("#" + h, h);
    // Día y hora: primero el día (fila de días abiertos) y solo las horas del día elegido, con extras debajo.
    await visit("#reservar/corte/airam", "reservar/corte/airam", (txt) => assert.match(txt, /d[ií]a y hora/i, "debe ser la pantalla «Día y hora»"));
    const chips = await evalJs(`document.querySelectorAll('.dchip').length`);
    assert.ok(chips > 0 && chips <= 14, "la fila de días debe tener entre 1 y 14 días: " + chips);
    assert.equal(await evalJs(`!!document.querySelector('.dchip.active')`), true, "debe haber un día preseleccionado");
    assert.equal(await evalJs(`document.querySelectorAll('[data-extra]').length`), 4, "los 4 extras, apagados por defecto");
    assert.equal(await evalJs(`document.querySelectorAll('[data-extra]:checked').length`), 0, "extras apagados");
    assert.deepEqual(problems, [], "errores de página acumulados");
    ws.close();
  } finally {
    for (const p of procs) p.kill("SIGKILL");
    await sleep(200);
    rmSync(dir, { recursive: true, force: true });
  }
});
