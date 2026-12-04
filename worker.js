// Worker de Cloudflare para novasupply.es (nova-studio).
//
// Los archivos estáticos (HTML, JS, imágenes) los sirve directamente Workers
// Static Assets desde ./public, sin pasar por aquí. Este Worker solo atiende
// /api/* y traduce cada petición al estilo (req, res) de Node que usan las
// funciones de api/, que se escribieron para Vercel y siguen sin cambios.
import { Buffer } from "node:buffer";
import { EventEmitter } from "node:events";

import avisos from "./api/avisos.js";
import catalogo from "./api/catalogo.js";
import panel from "./api/panel.js";
import reserva from "./api/reserva.js";
import visita from "./api/visita.js";

const RUTAS = { avisos, catalogo, panel, reserva, visita };

// Los secretos y variables de Cloudflare llegan en `env`; las funciones los
// leen de process.env, como en Vercel.
function cargaEntorno(env) {
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v === "string") process.env[k] = v;
  }
}

// Vercel entrega req.body ya interpretado según el Content-Type.
function interpretaCuerpo(tipo, texto) {
  if (!texto) return "";
  const t = String(tipo || "").toLowerCase();
  if (t.includes("application/json")) {
    try { return JSON.parse(texto); } catch { return texto; }
  }
  if (t.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(texto));
  }
  return texto;
}

async function aNode(request) {
  const url = new URL(request.url);
  const headers = {};
  for (const [k, v] of request.headers) headers[k.toLowerCase()] = v;
  // En Vercel la IP del visitante viene en x-forwarded-for.
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) {
    headers["x-forwarded-for"] = ip;
    headers["x-real-ip"] = ip;
  }
  headers["x-forwarded-proto"] = url.protocol.replace(":", "");

  const texto = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
  const req = new EventEmitter();
  req.method = request.method;
  req.url = url.pathname + url.search;
  req.headers = headers;
  req.query = Object.fromEntries(url.searchParams);
  req.body = interpretaCuerpo(headers["content-type"], texto);
  req.socket = { remoteAddress: ip || "" };
  req.destroy = () => {};
  // Por si alguna función lee el cuerpo como un flujo de Node.
  queueMicrotask(() => {
    if (texto) req.emit("data", Buffer.from(texto));
    req.emit("end");
  });
  return req;
}

function respuestaNode() {
  let terminar;
  const hecho = new Promise((ok) => (terminar = ok));
  const cabeceras = new Headers();
  const trozos = [];
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader(k, v) {
      cabeceras.delete(k);
      for (const x of [].concat(v)) cabeceras.append(k, String(x));
      return res;
    },
    getHeader: (k) => cabeceras.get(k) ?? undefined,
    removeHeader: (k) => cabeceras.delete(k),
    writeHead(code, extra) {
      res.statusCode = code;
      if (extra) for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
      return res;
    },
    status(code) { res.statusCode = code; return res; },
    write(chunk) {
      if (chunk != null) trozos.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
      return true;
    },
    end(chunk) {
      res.write(chunk);
      res.headersSent = true;
      terminar();
      return res;
    },
    json(obj) {
      if (!cabeceras.has("content-type")) cabeceras.set("Content-Type", "application/json; charset=utf-8");
      return res.end(JSON.stringify(obj));
    },
    send(data) {
      if (data && typeof data === "object" && !Buffer.isBuffer(data)) return res.json(data);
      return res.end(data);
    },
  };
  const aRespuesta = () => {
    const sinCuerpo = [204, 304].includes(res.statusCode);
    return new Response(sinCuerpo ? null : Buffer.concat(trozos), { status: res.statusCode, headers: cabeceras });
  };
  return { res, hecho, aRespuesta };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/api\/([a-z]+)\/?$/);
    const fn = m && RUTAS[m[1]];
    if (!fn) {
      return new Response("404", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
    cargaEntorno(env);
    const req = await aNode(request);
    const { res, hecho, aRespuesta } = respuestaNode();
    try {
      await fn(req, res);
      // Casi todas terminan con res.end() antes de volver; si alguna no, se
      // le da un margen y se contesta con lo que haya.
      if (!res.headersSent) await Promise.race([hecho, new Promise((ok) => setTimeout(ok, 25000))]);
    } catch (e) {
      console.error(JSON.stringify({ msg: "fallo en /api/" + m[1], error: String(e && e.message || e) }));
      if (!res.headersSent) return new Response("Error interno", { status: 500 });
    }
    return aRespuesta();
  },
};
