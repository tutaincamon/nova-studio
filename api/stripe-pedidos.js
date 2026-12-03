/* ══════════════════════════════════════════════════════════════════════════
   POST /api/stripe-pedidos   ·   aviso de Stripe (webhook) tras el pago
   ──────────────────────────────────────────────────────────────────────────
   En Stripe → Developers → Webhooks, añadir el endpoint
     https://www.novasupply.es/api/stripe-pedidos
   con los eventos  checkout.session.completed  y  checkout.session.expired
   y copiar el «Signing secret» (whsec_…) en STRIPE_WEBHOOK_SECRET.

   Al cobrarse: baja el stock, apunta la venta y da de alta el envío en SEUR
   (api/_seur.js). Es seguro de repetir: Stripe reenvía los avisos.
   Si SEUR falla se responde 200 igualmente (el pago ya está hecho y no hay
   que reintentar el aviso): el pedido queda en «error_envio» y se reintenta
   desde api/envios.js.
   ══════════════════════════════════════════════════════════════════════════ */
const pedidos = require('./_pedidos');
const stripe = require('./_stripe');
const supply = require('./_supply');

// El cuerpo sin interpretar: la firma se calcula sobre los bytes exactos.
async function cuerpoCrudo(req) {
    if (typeof req.body === 'string') return req.body;
    if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
    const trozos = [];
    for await (const t of req) trozos.push(Buffer.from(t));
    return Buffer.concat(trozos).toString('utf8');
}

module.exports = async (req, res) => {
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).end(); }
    const secreto = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim();
    if (!secreto) return res.status(503).json({ ok: false, error: 'sin-secreto' });

    const crudo = await cuerpoCrudo(req);
    if (!stripe.verificarFirma(crudo, req.headers['stripe-signature'], secreto)) return res.status(400).json({ ok: false, error: 'firma' });

    let ev;
    try { ev = JSON.parse(crudo); } catch { return res.status(400).json({ ok: false, error: 'json' }); }
    const s = ev && ev.data && ev.data.object;
    const ref = s && (s.client_reference_id || (s.metadata && s.metadata.ref));
    if (!ref) return res.status(200).json({ ok: true, ignorado: true });

    const cred = supply.credenciales();
    if (!cred) return res.status(500).json({ ok: false, error: 'sin-base' });

    try {
        if (ev.type === 'checkout.session.completed' && s.payment_status === 'paid') {
            const p = await pedidos.marcarPagado(cred, ref, { metodo: 'stripe', sesion: s.id, intento: s.payment_intent, importe: (s.amount_total || 0) / 100 });
            return res.status(200).json({ ok: true, estado: p && p.estado });
        }
        if (ev.type === 'checkout.session.expired') {
            await pedidos.liberar(cred, ref, 'caducado');
            return res.status(200).json({ ok: true });
        }
        return res.status(200).json({ ok: true, ignorado: true });
    } catch (e) {
        console.error('stripe-pedidos', ref, e.message);
        return res.status(500).json({ ok: false, error: 'interno' }); // Stripe lo reintenta
    }
};
