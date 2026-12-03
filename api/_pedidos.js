/* ══════════════════════════════════════════════════════════════════════════
   PEDIDOS ONLINE DE NOVA SUPPLY · modelo, stock y paso a SEUR
   ──────────────────────────────────────────────────────────────────────────
   No es una dirección de la web (empieza por guion bajo). Lo usan
   api/checkout.js, api/stripe-pedidos.js y api/envios.js.

   Ciclo de un pedido (campo `estado`):
     pendiente_pago → pagado → enviado          (todo bien)
                            ↘ error_envio       (SEUR falló: se reintenta)
     pendiente_pago → caducado | cancelado      (las unidades se liberan)

   Dónde se guarda (la misma base Redis que ya usa la web):
     envios:pedido:<ref>   el pedido entero, en JSON
     envios:lista          las referencias, la última arriba (máx. 2000)
     envios:lock:<ref>     cerrojo de 2 min para no dar de alta el envío dos veces
   El stock es el mismo de siempre (supply:stock / supply:apartadas): al pedir
   se APARTA la unidad; al cobrar baja el stock, se libera la apartada y se
   apunta una venta con canal «web» en supply:ventas, como hace la app del
   estudio (reservas/api/_lib/shop.js).

   OJO: aquí viajan datos personales (nombre, teléfono, dirección, correo y,
   si hace falta para aduanas, NIF). Solo van a la base y a SEUR.
   ══════════════════════════════════════════════════════════════════════════ */

const crypto = require('node:crypto');
const supplyReal = require('./_supply');
const seurReal = require('./_seur');
const oferta = require('../oferta.js');

const ES_CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ES_TEL = /^[+()\d][\d\s()+.-]{7,19}$/;
const ES_CP = /^\d{5}$/;
const MAX_UNIDADES = 5;      // por pedido: esto es un drop pequeño
const MIN_VIDA_MIN = 35;     // Stripe exige ≥ 30 min de vida a la sesión

const limpia = (v, max) => String(v == null ? '' : v).trim().replace(/\s+/g, ' ').slice(0, max);
const r2 = n => Math.round(n * 100) / 100;
const K = ref => 'envios:pedido:' + ref;

class ErrorPedido extends Error {
    constructor(estado, codigo, extra) { super(codigo); this.estado = estado; this.codigo = codigo; this.extra = extra; }
}

// ── Reglas del negocio que se cambian con variables, no con código ─────────
// ENVIO_ZONAS: dónde se envía. Por defecto SOLO Canarias: de Canarias a la
// Península hay despacho de aduanas (DUA, IVA) y no está resuelto (ver docs).
function zonasPermitidas(env = process.env) {
    return String(env.ENVIO_ZONAS || 'canarias').toLowerCase().split(/[,\s]+/).filter(Boolean);
}
// Tarifa de envío al cliente en euros, por zona. Sin ella no se vende ahí:
// no se inventa un precio de envío. ENVIO_PRECIO_CANARIAS=4.9 etc.
function tarifaEnvio(zona, env = process.env) {
    const v = env['ENVIO_PRECIO_' + zona.toUpperCase().replace(/-/g, '_')];
    const n = Number(String(v == null ? '' : v).replace(',', '.'));
    return v !== undefined && v !== '' && isFinite(n) && n >= 0 ? r2(n) : null;
}
// Envío gratis a partir de ENVIO_GRATIS_DESDE euros (opcional).
function envioGratisDesde(env = process.env) {
    const n = Number(String(env.ENVIO_GRATIS_DESDE || '').replace(',', '.'));
    return isFinite(n) && n > 0 ? n : null;
}

// ── Validación de lo que manda el navegador ────────────────────────────────
function validar(entrada, env = process.env) {
    const e = entrada || {};
    const destino = {
        nombre: limpia(e.nombre, 80),
        correo: limpia(e.correo, 160).toLowerCase(),
        tel: limpia(e.tel, 24),
        calle: limpia(e.calle, 120),
        ciudad: limpia(e.ciudad, 60),
        cp: limpia(e.cp, 5),
        pais: 'ES',
        nif: limpia(e.nif, 15).toUpperCase(),
        notas: limpia(e.notas, 80)
    };
    if (destino.nombre.length < 2) return { error: 'nombre' };
    if (!ES_CORREO.test(destino.correo)) return { error: 'correo' };
    if (!ES_TEL.test(destino.tel)) return { error: 'tel' };
    if (destino.calle.length < 5) return { error: 'calle' };
    if (destino.ciudad.length < 2) return { error: 'ciudad' };
    if (!ES_CP.test(destino.cp)) return { error: 'cp' };
    const zona = seurReal.zona(destino.cp, destino.pais);
    if (!zonasPermitidas(env).includes(zona)) return { error: 'zona-no-disponible', zona };
    if (!e.condiciones) return { error: 'condiciones' }; // acepta condiciones y desistimiento

    const crudas = Array.isArray(e.lineas) ? e.lineas : [];
    if (!crudas.length || crudas.length > 5) return { error: 'lineas' };
    const lineas = crudas.map(l => ({
        prenda: limpia(l && l.prenda, 40),
        talla: limpia(l && l.talla, 6).toUpperCase(),
        cantidad: Math.floor(Number(l && l.cantidad) || 0)
    }));
    if (lineas.some(l => !l.prenda || !l.talla || l.cantidad < 1)) return { error: 'lineas' };
    if (lineas.reduce((n, l) => n + l.cantidad, 0) > MAX_UNIDADES) return { error: 'demasiadas-unidades' };
    return { destino, zona, lineas };
}

// ── Base de datos ───────────────────────────────────────────────────────────
async function guardar(cred, pedido, { supply = supplyReal } = {}) {
    pedido.actualizado = new Date().toISOString();
    await supply.redis(cred, [['SET', K(pedido.ref), JSON.stringify(pedido)]]);
    return pedido;
}
async function leer(cred, ref, { supply = supplyReal } = {}) {
    if (!/^NS-[A-Z0-9]{8}$/.test(String(ref))) return null;
    const [raw] = await supply.redis(cred, [['GET', K(ref)]]);
    try { return raw ? JSON.parse(raw) : null; } catch { return null; }
}
async function listar(cred, n = 50, { supply = supplyReal } = {}) {
    const [refs] = await supply.redis(cred, [['LRANGE', 'envios:lista', '0', String(n - 1)]]);
    if (!refs || !refs.length) return [];
    const crudos = await supply.redis(cred, refs.map(r => ['GET', K(r)]));
    return crudos.map(x => { try { return x ? JSON.parse(x) : null; } catch { return null; } }).filter(Boolean);
}
const nuevaRef = () => 'NS-' + crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8);

// ── Crear el pedido: precio de servidor + apartar unidades ─────────────────
// El precio NUNCA viene del navegador: sale del catálogo compartido y de la oferta.
async function crear(cred, entrada, deps = {}) {
    const { supply = supplyReal, env = process.env, ahora = new Date() } = deps;
    const v = validar(entrada, env);
    if (v.error) throw new ErrorPedido(400, v.error, v.zona);

    const tarifa = tarifaEnvio(v.zona, env);
    if (tarifa === null) throw new ErrorPedido(503, 'sin-tarifa-envio');

    const cat = await supply.catalogo(cred);
    if (!cat) throw new ErrorPedido(503, 'sin-catalogo');

    const lineas = [];
    for (const l of v.lineas) {
        const p = cat.find(x => x.id === l.prenda);
        if (!p || p.estado !== 'disponible' || !p.tallas.includes(l.talla)) throw new ErrorPedido(409, 'agotado', l.prenda + ' ' + l.talla);
        const base = Number(p.precioNum);
        if (!isFinite(base) || base <= 0) throw new ErrorPedido(503, 'sin-precio', p.id);
        const promo = oferta.aplica(p.id, ahora) ? oferta.rebajado(base) : null;
        const unitario = promo != null && promo < base ? promo : base;
        lineas.push({ prenda: p.id, nombre: p.nombre + (p.variante ? ' ' + p.variante : ''), color: p.color, talla: l.talla, cantidad: l.cantidad, unitario: r2(unitario), importe: r2(unitario * l.cantidad) });
    }

    // Apartar. Si una falla a medias, se devuelven las ya apartadas.
    const apartadas = [];
    try {
        for (const l of lineas) for (let i = 0; i < l.cantidad; i++) {
            if (!(await supply.aparta(cred, l.prenda, l.talla))) throw new ErrorPedido(409, 'agotado', l.prenda + ' ' + l.talla);
            apartadas.push(l);
        }
    } catch (e) {
        for (const l of apartadas) await supply.libera(cred, l.prenda, l.talla).catch(() => {});
        throw e;
    }

    const subtotal = r2(lineas.reduce((s, l) => s + l.importe, 0));
    const gratis = envioGratisDesde(env);
    const envio = gratis !== null && subtotal >= gratis ? 0 : tarifa;
    const pedido = {
        ref: nuevaRef(),
        estado: 'pendiente_pago',
        creado: ahora.toISOString(),
        lineas,
        subtotal,
        envio,
        total: r2(subtotal + envio),
        zona: v.zona,
        destino: v.destino,
        aceptaCondiciones: ahora.toISOString(),
        pago: null,
        envioSeur: null,
        log: [{ t: ahora.toISOString(), e: 'creado' }]
    };
    await supply.redis(cred, [['SET', K(pedido.ref), JSON.stringify(pedido)], ['LPUSH', 'envios:lista', pedido.ref], ['LTRIM', 'envios:lista', '0', '1999']]);
    return pedido;
}

const apunta = (p, e, extra) => { p.log = (p.log || []).concat([Object.assign({ t: new Date().toISOString(), e }, extra || {})]).slice(-30); };

// Devuelve las unidades apartadas (pago caducado o cancelado). Idempotente.
async function liberar(cred, ref, estadoFinal, deps = {}) {
    const { supply = supplyReal } = deps;
    const p = await leer(cred, ref, deps);
    if (!p || p.estado !== 'pendiente_pago') return p;
    for (const l of p.lineas) for (let i = 0; i < l.cantidad; i++) await supply.libera(cred, l.prenda, l.talla);
    p.estado = estadoFinal;
    apunta(p, estadoFinal);
    return guardar(cred, p, deps);
}

// El pago llegó (webhook de Stripe, o simulación). Idempotente: Stripe repite
// los avisos. Baja el stock, apunta la venta y da de alta el envío en SEUR.
async function marcarPagado(cred, ref, pago, deps = {}) {
    const { supply = supplyReal } = deps;
    // Cerrojo: dos avisos de Stripe a la vez no deben bajar el stock dos veces.
    const [cerrojo] = await supply.redis(cred, [['SET', 'envios:pago:' + ref, '1', 'NX', 'EX', '60']]);
    if (cerrojo !== 'OK') return leer(cred, ref, deps);
    try {
        return await cobrar(cred, ref, pago, deps);
    } finally {
        await supply.redis(cred, [['DEL', 'envios:pago:' + ref]]).catch(() => {});
    }
}

async function cobrar(cred, ref, pago, deps) {
    const { supply = supplyReal } = deps;
    const p = await leer(cred, ref, deps);
    if (!p) throw new ErrorPedido(404, 'no-existe');
    if (p.estado === 'pendiente_pago' || p.estado === 'caducado') {
        const reabierto = p.estado === 'caducado'; // pagó justo cuando caducaba: las unidades se vuelven a pedir
        if (reabierto) {
            for (const l of p.lineas) for (let i = 0; i < l.cantidad; i++) {
                if (!(await supply.aparta(cred, l.prenda, l.talla))) { apunta(p, 'pagado_sin_stock'); p.estado = 'pagado_sin_stock'; p.pago = pago; await guardar(cred, p, deps); return p; }
            }
        }
        // Defensa: si lo cobrado no cuadra con el pedido, no se envía nada solo.
        if (pago && pago.importe != null && Math.abs(Number(pago.importe) - p.total) > 0.01) {
            p.estado = 'revisar_importe';
            p.pago = Object.assign({ fecha: new Date().toISOString() }, pago);
            apunta(p, 'importe_no_cuadra', { cobrado: pago.importe, esperado: p.total });
            return guardar(cred, p, deps);
        }
        // Cobrado: baja el stock real y se libera la unidad apartada.
        const fecha = new Date().toISOString();
        for (const l of p.lineas) {
            const k = l.prenda + '|' + l.talla;
            const [st] = await supply.redis(cred, [['HGET', 'supply:stock', k]]);
            const ordenes = [['HINCRBY', 'supply:apartadas', k, String(-l.cantidad)]];
            if (st !== null && st !== undefined) ordenes.push(['HINCRBY', 'supply:stock', k, String(-l.cantidad)]);
            ordenes.push(['LPUSH', 'supply:ventas', JSON.stringify({ id: 'V' + crypto.randomBytes(4).toString('hex').toUpperCase(), fecha, canal: 'web', pedido: p.ref, prenda: l.prenda, nombre: l.nombre, talla: l.talla, cantidad: l.cantidad, importe: l.importe, cliente: p.destino.nombre, email: p.destino.correo, por: 'cliente' })]);
            ordenes.push(['LTRIM', 'supply:ventas', '0', '4999']);
            await supply.redis(cred, ordenes);
        }
        p.estado = 'pagado';
        p.pago = Object.assign({ fecha }, pago);
        apunta(p, 'pagado');
        await guardar(cred, p, deps);
    }
    if (p.estado === 'pagado' || p.estado === 'error_envio') return enviar(cred, ref, deps);
    return p;
}

// Da de alta el envío en SEUR. Seguro de repetir: con envío ya hecho no hace nada.
async function enviar(cred, ref, deps = {}) {
    const { supply = supplyReal, seur = seurReal } = deps;
    const [lock] = await supply.redis(cred, [['SET', 'envios:lock:' + ref, '1', 'NX', 'EX', '120']]);
    if (lock !== 'OK') return leer(cred, ref, deps); // otro aviso lo está haciendo ahora mismo
    try {
        const p = await leer(cred, ref, deps);
        if (!p) throw new ErrorPedido(404, 'no-existe');
        if (p.estado !== 'pagado' && p.estado !== 'error_envio') return p;
        if (p.envioSeur && p.envioSeur.shipmentCode) return p;
        try {
            const r = await seur.crearEnvio(p, deps.seurOpts);
            p.envioSeur = { shipmentCode: r.shipmentCode, ecbs: r.ecbs, parcelNumbers: r.parcelNumbers, simulado: !!r.simulado, fecha: new Date().toISOString() };
            p.estado = 'enviado';
            delete p.errorEnvio;
            apunta(p, 'envio_creado', { codigo: r.shipmentCode, simulado: !!r.simulado });
        } catch (e) {
            p.estado = 'error_envio';
            p.errorEnvio = String(e.message || e).slice(0, 300);
            apunta(p, 'error_envio', { msg: p.errorEnvio });
            console.error('SEUR', p.ref, p.errorEnvio);
        }
        return await guardar(cred, p, deps);
    } finally {
        await supply.redis(cred, [['DEL', 'envios:lock:' + ref]]).catch(() => {});
    }
}

// Lo que se enseña al cliente (nunca el pedido entero).
const publico = p => ({ ref: p.ref, estado: p.estado, total: p.total, envio: p.envio, lineas: p.lineas.map(l => ({ nombre: l.nombre, talla: l.talla, cantidad: l.cantidad, importe: l.importe })) });

module.exports = { ErrorPedido, validar, zonasPermitidas, tarifaEnvio, envioGratisDesde, crear, leer, listar, guardar, liberar, marcarPagado, enviar, publico, MIN_VIDA_MIN };
