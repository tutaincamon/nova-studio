/* ══════════════════════════════════════════════════════════════════════════
   POST /api/checkout   ·   crea el pedido y devuelve el enlace de pago
   ──────────────────────────────────────────────────────────────────────────
   Cuerpo (JSON): { nombre, correo, tel, calle, ciudad, cp, nif?, notas?,
                    condiciones: true, lineas: [{ prenda, talla, cantidad }] }
   Respuesta:     { ok: true, ref, url }   → llevar al cliente a `url` (Stripe)

   El precio y el envío los calcula el servidor (catálogo compartido + oferta
   + ENVIO_PRECIO_*): lo que mande el navegador no cuenta. Las unidades se
   APARTAN al pedir y se devuelven solas si el pago caduca (35 min).

   Está APAGADO mientras no haya STRIPE_SECRET_KEY. Para probar en una vista
   previa sin cobrar: PEDIDOS_SIMULACION=1 (el pago se da por bueno y el
   envío de SEUR también es simulado si faltan las credenciales de SEUR).
   NUNCA poner PEDIDOS_SIMULACION=1 en producción: regalaría el stock.
   ══════════════════════════════════════════════════════════════════════════ */
const pedidos = require('./_pedidos');
const stripe = require('./_stripe');
const supply = require('./_supply');

module.exports = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).json({ ok: false, error: 'metodo' }); }

    const simulacion = process.env.PEDIDOS_SIMULACION === '1' && !stripe.clave();
    if (!stripe.clave() && !simulacion) return res.status(503).json({ ok: false, error: 'pagos-no-activos' });

    let cuerpo = req.body;
    if (typeof cuerpo === 'string') { try { cuerpo = JSON.parse(cuerpo); } catch { cuerpo = {}; } }

    const cred = supply.credenciales();
    if (!cred) { console.error('Faltan las variables de la base de datos'); return res.status(500).json({ ok: false, error: 'sin-base' }); }

    let pedido;
    try {
        pedido = await pedidos.crear(cred, cuerpo || {});
    } catch (e) {
        if (e instanceof pedidos.ErrorPedido) return res.status(e.estado).json({ ok: false, error: e.codigo });
        console.error('checkout', e.message);
        return res.status(500).json({ ok: false, error: 'interno' });
    }

    if (simulacion) {
        const p = await pedidos.marcarPagado(cred, pedido.ref, { metodo: 'simulado' });
        return res.status(200).json({ ok: true, ref: p.ref, simulado: true, estado: p.estado });
    }

    try {
        const s = await stripe.crearSesion(pedido);
        pedido.pago = { metodo: 'stripe', sesion: s.id };
        await pedidos.guardar(cred, pedido);
        return res.status(200).json({ ok: true, ref: pedido.ref, url: s.url });
    } catch (e) {
        console.error('checkout stripe', e.message);
        await pedidos.liberar(cred, pedido.ref, 'cancelado').catch(() => {});
        return res.status(502).json({ ok: false, error: 'pago' });
    }
};
