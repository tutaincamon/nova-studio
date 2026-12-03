/* ══════════════════════════════════════════════════════════════════════════
   STRIPE · lo mínimo para cobrar un pedido, sin instalar nada (HTTP directo)
   ──────────────────────────────────────────────────────────────────────────
   No es una dirección de la web (empieza por guion bajo).
   Variables (solo nombres; los valores van en Vercel):
     STRIPE_SECRET_KEY       sk_test_… para probar, sk_live_… para cobrar de verdad
     STRIPE_WEBHOOK_SECRET   whsec_… del endpoint /api/stripe-pedidos
     PUBLIC_URL              por defecto https://www.novasupply.es
   Se usa Stripe Checkout alojado: los datos de la tarjeta nunca pasan por
   esta web (menos riesgo y menos trabajo de cumplimiento PCI).
   ══════════════════════════════════════════════════════════════════════════ */
const crypto = require('node:crypto');

const clave = (env = process.env) => String(env.STRIPE_SECRET_KEY || '').trim();

// Aplana { a: { b: 1 }, c: [ {d: 2} ] } al formato de Stripe: a[b]=1&c[0][d]=2
function formulario(obj, prefijo, salida = new URLSearchParams()) {
    for (const [k, v] of Object.entries(obj)) {
        const nombre = prefijo ? prefijo + '[' + k + ']' : k;
        if (v === undefined || v === null) continue;
        if (Array.isArray(v)) v.forEach((x, i) => (typeof x === 'object' ? formulario(x, nombre + '[' + i + ']', salida) : salida.append(nombre + '[' + i + ']', String(x))));
        else if (typeof v === 'object') formulario(v, nombre, salida);
        else salida.append(nombre, String(v));
    }
    return salida;
}
const centimos = eur => Math.round(eur * 100);

// Sesión de Checkout para un pedido. El envío va como una línea más.
async function crearSesion(pedido, { env = process.env, fetcher = fetch, ahora = Date.now() } = {}) {
    const base = String(env.PUBLIC_URL || 'https://www.novasupply.es').replace(/\/+$/, '');
    const lineas = pedido.lineas.map(l => ({
        quantity: l.cantidad,
        price_data: { currency: 'eur', unit_amount: centimos(l.unitario), product_data: { name: l.nombre + ' · talla ' + l.talla } }
    }));
    if (pedido.envio > 0) lineas.push({ quantity: 1, price_data: { currency: 'eur', unit_amount: centimos(pedido.envio), product_data: { name: 'Envío con SEUR' } } });
    const cuerpo = {
        mode: 'payment',
        locale: 'es',
        client_reference_id: pedido.ref,
        customer_email: pedido.destino.correo,
        success_url: base + '/?pedido=' + pedido.ref + '&pago=ok',
        cancel_url: base + '/?pedido=' + pedido.ref + '&pago=cancelado',
        expires_at: Math.floor(ahora / 1000) + 35 * 60,
        metadata: { ref: pedido.ref },
        payment_intent_data: { metadata: { ref: pedido.ref } },
        line_items: lineas
    };
    const r = await fetcher('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + clave(env), 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': 'sess-' + pedido.ref },
        body: formulario(cuerpo).toString(),
        signal: AbortSignal.timeout(15000)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.url) throw new Error('Stripe ' + r.status + (j.error && j.error.message ? ': ' + String(j.error.message).slice(0, 200) : ''));
    return { id: j.id, url: j.url };
}

// Comprueba la firma del aviso (cabecera Stripe-Signature) sobre el cuerpo SIN tocar.
function verificarFirma(crudo, cabecera, secreto, { ahora = Date.now(), tolerancia = 300 } = {}) {
    if (!secreto || !cabecera) return false;
    const partes = Object.fromEntries(String(cabecera).split(',').map(x => { const i = x.indexOf('='); return [x.slice(0, i).trim(), x.slice(i + 1)]; }));
    const t = Number(partes.t);
    if (!t || Math.abs(ahora / 1000 - t) > tolerancia) return false;
    const esperada = crypto.createHmac('sha256', secreto).update(t + '.' + crudo).digest('hex');
    // Stripe puede mandar varias firmas v1 (rotación de secreto): vale cualquiera.
    return String(cabecera).split(',').filter(x => x.trim().startsWith('v1=')).some(x => {
        const a = Buffer.from(x.trim().slice(3)), b = Buffer.from(esperada);
        return a.length === b.length && crypto.timingSafeEqual(a, b);
    });
}

module.exports = { clave, crearSesion, verificarFirma, formulario };
