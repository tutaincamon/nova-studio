/* ══════════════════════════════════════════════════════════════════════════
   SEUR · cliente de la API REST de SEUR («PIC», también llamada Atlas)
   ──────────────────────────────────────────────────────────────────────────
   No es una dirección de la web (empieza por guion bajo). Lo usan
   api/_pedidos.js y api/envios.js.

   Qué hace:
     · pide el token OAuth2   POST {base}/pic_token   (grant_type=password)
     · da de alta el envío     POST {base}/pic/v1/shipments
     · descarga la etiqueta    GET  {base}/pic/v1/labels?code=…&type=PDF

   Variables de entorno (solo los nombres; los valores los da SEUR y van en
   Vercel, nunca en el repo). Todas vacías = MODO SIMULACIÓN: no sale ni una
   petición a SEUR y los envíos se «crean» con un código SIM-….
     SEUR_CLIENT_ID, SEUR_CLIENT_SECRET   credenciales de la aplicación
     SEUR_USERNAME, SEUR_PASSWORD         usuario del contrato
     SEUR_ACCOUNT                         CCC «NNNNN-NN» (cuenta-unidad de negocio)
     SEUR_ENTORNO                         «pre» (pruebas, por defecto) o «produccion»
     SEUR_REMITENTE_NOMBRE, _NIF, _TELEFONO, _EMAIL, _CALLE, _CIUDAD, _CP
                                          quién envía (el local de Airam)
   Opcionales: SEUR_SERVICE_CODE y SEUR_PRODUCT_CODE (fuerzan el servicio),
   SEUR_PESO_KG (peso por defecto de un paquete), SEUR_TIMEOUT_MS.

   OJO: lo que NO está confirmado con SEUR está marcado «SIN CONFIRMAR». La
   especificación pública no dice qué código de servicio hay que usar con
   origen Canarias; eso lo decide el contrato de Airam.
   ══════════════════════════════════════════════════════════════════════════ */

const URL_BASE = {
    pre: 'https://servicios.apipre.seur.io',
    produccion: 'https://servicios.api.seur.io'
};

const limpia = v => String(v == null ? '' : v).trim();

function config(env = process.env) {
    const c = {
        clientId: limpia(env.SEUR_CLIENT_ID),
        clientSecret: limpia(env.SEUR_CLIENT_SECRET),
        username: limpia(env.SEUR_USERNAME),
        password: limpia(env.SEUR_PASSWORD),
        cuenta: limpia(env.SEUR_ACCOUNT),
        entorno: limpia(env.SEUR_ENTORNO).toLowerCase() === 'produccion' ? 'produccion' : 'pre',
        servicio: limpia(env.SEUR_SERVICE_CODE),
        producto: limpia(env.SEUR_PRODUCT_CODE),
        pesoKg: Number(env.SEUR_PESO_KG) > 0 ? Number(env.SEUR_PESO_KG) : 0.6,
        timeout: Number(env.SEUR_TIMEOUT_MS) > 0 ? Number(env.SEUR_TIMEOUT_MS) : 15000,
        remitente: {
            nombre: limpia(env.SEUR_REMITENTE_NOMBRE),
            nif: limpia(env.SEUR_REMITENTE_NIF),
            telefono: limpia(env.SEUR_REMITENTE_TELEFONO),
            email: limpia(env.SEUR_REMITENTE_EMAIL),
            calle: limpia(env.SEUR_REMITENTE_CALLE),
            ciudad: limpia(env.SEUR_REMITENTE_CIUDAD),
            cp: limpia(env.SEUR_REMITENTE_CP)
        }
    };
    c.base = URL_BASE[c.entorno];
    // Simulación = falta cualquiera de las cinco credenciales.
    c.faltan = ['clientId', 'clientSecret', 'username', 'password', 'cuenta'].filter(k => !c[k]);
    c.simulacion = c.faltan.length > 0;
    return c;
}

// Código postal español → zona. 35xxx Las Palmas, 38xxx Santa Cruz de Tenerife.
function zona(cp, pais = 'ES') {
    if (String(pais).toUpperCase() !== 'ES') return 'internacional';
    const p = String(cp || '').slice(0, 2);
    if (p === '35' || p === '38') return 'canarias';
    if (p === '51' || p === '52') return 'ceuta-melilla';
    if (p === '07') return 'baleares';
    return 'peninsula';
}

// Servicio y producto de SEUR según el destino. SIN CONFIRMAR para origen
// Canarias: la tabla de SEUR (apartado 5 del manual) está pensada desde la
// Península (Canarias = servicio 13, Baleares/Ceuta/Melilla = 15, resto = 1,
// producto 2). Un envío Canarias→Canarias o Canarias→Península puede llevar
// otro código: se fija con SEUR_SERVICE_CODE / SEUR_PRODUCT_CODE.
function servicioPara(destino, cfg = config()) {
    if (cfg.servicio && cfg.producto) return { serviceCode: Number(cfg.servicio), productCode: Number(cfg.producto), origen: 'entorno' };
    const z = zona(destino.cp, destino.pais);
    if (z === 'internacional') return { serviceCode: 77, productCode: 70, origen: 'tabla' };
    if (z === 'canarias') return { serviceCode: 13, productCode: 2, origen: 'tabla' };
    if (z === 'ceuta-melilla' || z === 'baleares') return { serviceCode: 15, productCode: 2, origen: 'tabla' };
    return { serviceCode: 1, productCode: 2, origen: 'tabla' };
}

// El cuerpo exacto de POST /pic/v1/shipments (manual de SEUR, apartado 3.6).
// `pedido` es el de api/_pedidos.js. Sin reembolso, porte pagado por la tienda.
function construirEnvio(pedido, cfg = config()) {
    const d = pedido.destino;
    const r = cfg.remitente;
    const unidades = pedido.lineas.reduce((n, l) => n + l.cantidad, 0);
    const sv = servicioPara(d, cfg);
    const cuerpo = {
        serviceCode: sv.serviceCode,
        productCode: sv.productCode,
        charges: 'P', // P = paga la tienda (remitente); D = paga el destinatario
        reference: pedido.ref,
        receiver: {
            name: d.nombre,
            contactName: d.nombre,
            email: d.correo,
            phone: d.tel,
            address: { streetName: d.calle, cityName: d.ciudad, postalCode: d.cp, country: d.pais || 'ES' }
        },
        sender: {
            name: r.nombre || 'NOVA Supply',
            contactName: r.nombre || 'NOVA Supply',
            email: r.email,
            phone: r.telefono,
            accountNumber: cfg.cuenta,
            address: { streetName: r.calle, cityName: r.ciudad, postalCode: r.cp, country: 'ES' }
        },
        comments: ('Pedido ' + pedido.ref + (d.notas ? ' · ' + d.notas : '')).slice(0, 100),
        // Una camiseta de algodón pesado doblada pesa ~0,6 kg. SIN CONFIRMAR: pesar un paquete real.
        parcels: [{ weight: Math.round(cfg.pesoKg * unidades * 100) / 100, width: 30, height: 5, length: 40 }],
        declaredValue: { currencyCode: 'EUR', amount: pedido.subtotal }
    };
    return cuerpo;
}

// Se guarda el token en memoria hasta poco antes de caducar (30 min según SEUR).
let _token = null;
async function token(cfg = config(), fetcher = fetch) {
    if (_token && _token.base === cfg.base && _token.hasta > Date.now() + 60000) return _token.valor;
    const cuerpo = new URLSearchParams({
        grant_type: 'password',
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        username: cfg.username,
        password: cfg.password
    });
    const r = await fetcher(cfg.base + '/pic_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: cuerpo.toString(),
        signal: AbortSignal.timeout(cfg.timeout)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new ErrorSeur('token', r.status, j);
    _token = { base: cfg.base, valor: j.access_token, hasta: Date.now() + (Number(j.expires_in) || 1800) * 1000 };
    return _token.valor;
}

class ErrorSeur extends Error {
    constructor(fase, estado, cuerpo) {
        // Nunca se vuelca el cuerpo entero a los logs: solo el mensaje de SEUR.
        const msg = (cuerpo && (cuerpo.message || cuerpo.error_description || cuerpo.error || (cuerpo.errors && JSON.stringify(cuerpo.errors)))) || '';
        super('SEUR ' + fase + ' ' + estado + (msg ? ': ' + String(msg).slice(0, 300) : ''));
        this.fase = fase;
        this.estado = estado;
    }
}

// Da de alta el envío. → { simulado, shipmentCode, ecbs, parcelNumbers }
async function crearEnvio(pedido, { cfg = config(), fetcher = fetch } = {}) {
    if (cfg.simulacion) {
        const h = require('node:crypto').createHash('sha1').update(pedido.ref).digest('hex').slice(0, 10).toUpperCase();
        return { simulado: true, shipmentCode: 'SIM-' + h, ecbs: ['SIM' + h], parcelNumbers: ['SIM' + h] };
    }
    const bearer = await token(cfg, fetcher);
    const r = await fetcher(cfg.base + '/pic/v1/shipments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + bearer },
        body: JSON.stringify(construirEnvio(pedido, cfg)),
        signal: AbortSignal.timeout(cfg.timeout)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.shipmentCode) throw new ErrorSeur('envio', r.status, j);
    return { simulado: false, shipmentCode: j.shipmentCode, ecbs: j.ecbs || [], parcelNumbers: j.parcelNumbers || [] };
}

// La etiqueta en PDF (base64). Se puede pedir las veces que haga falta.
async function etiqueta(shipmentCode, { cfg = config(), fetcher = fetch, tipo = 'PDF' } = {}) {
    if (cfg.simulacion) return { simulado: true, etiquetas: [] };
    const bearer = await token(cfg, fetcher);
    const q = new URLSearchParams({ code: shipmentCode, type: tipo, entity: 'EXPEDITIONS' });
    const r = await fetcher(cfg.base + '/pic/v1/labels?' + q, {
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + bearer },
        signal: AbortSignal.timeout(cfg.timeout)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new ErrorSeur('etiqueta', r.status, j);
    return { simulado: false, etiquetas: (j.data || []).map(x => ({ ecb: x.ecb, pack: x.pack, label: x.label })) };
}

module.exports = { config, zona, servicioPara, construirEnvio, token, crearEnvio, etiqueta, ErrorSeur, _reiniciaToken: () => { _token = null; } };
