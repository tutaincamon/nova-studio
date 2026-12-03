/* ══════════════════════════════════════════════════════════════════════════
   /api/envios   ·   para el taller: pedidos online y su envío con SEUR
   ──────────────────────────────────────────────────────────────────────────
   Protegido con la misma clave que el panel (PANEL_CLAVE), mandada en la
   cabecera  Authorization: Bearer LA-CLAVE  (nunca en la dirección: las
   direcciones quedan en historiales y registros).

     GET  /api/envios                    últimos pedidos (JSON)
     GET  /api/envios?ref=NS-XXXXXXXX    un pedido
     GET  /api/envios?ref=…&etiqueta=1   etiqueta PDF de SEUR en base64
     GET  /api/envios?formato=csv        pedidos pagados sin enviar, en CSV
                                         (plan B: subirlos a mano al portal
                                         de SEUR si la API aún no está)
     POST /api/envios {ref, accion:"reintentar"}   repite el alta en SEUR
   ══════════════════════════════════════════════════════════════════════════ */
const pedidos = require('./_pedidos');
const seur = require('./_seur');
const supply = require('./_supply');

function mismaClave(a, b) {
    const x = String(a || ''), y = String(b || '');
    if (!y || x.length !== y.length) return false;
    let d = 0;
    for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
    return d === 0;
}
const csvCelda = v => { let s = String(v == null ? '' : v); if (/^[=+\-@\t]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };

function aCsv(lista) {
    const cab = ['referencia', 'nombre', 'telefono', 'correo', 'calle', 'cp', 'ciudad', 'pais', 'nif', 'unidades', 'peso_kg_aprox', 'valor_eur', 'observaciones'];
    const cfg = seur.config();
    const filas = lista.map(p => {
        const u = p.lineas.reduce((n, l) => n + l.cantidad, 0);
        const d = p.destino;
        return [p.ref, d.nombre, d.tel, d.correo, d.calle, d.cp, d.ciudad, d.pais, d.nif, u, Math.round(cfg.pesoKg * u * 100) / 100, p.subtotal, d.notas];
    });
    return [cab].concat(filas).map(f => f.map(csvCelda).join(';')).join('\r\n');
}

module.exports = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const clave = String(process.env.PANEL_CLAVE || '').trim();
    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
    // Mismo mensaje con la clave mal, sin clave o sin configurar.
    if (!clave || !m || !mismaClave(m[1].trim(), clave)) return res.status(404).json({ ok: false });

    const cred = supply.credenciales();
    if (!cred) return res.status(500).json({ ok: false, error: 'sin-base' });
    const q = req.query || {};

    try {
        if (req.method === 'POST') {
            let c = req.body;
            if (typeof c === 'string') { try { c = JSON.parse(c); } catch { c = {}; } }
            if (!c || c.accion !== 'reintentar') return res.status(400).json({ ok: false, error: 'accion' });
            const p = await pedidos.enviar(cred, String(c.ref || ''));
            if (!p) return res.status(404).json({ ok: false, error: 'no-existe' });
            return res.status(200).json({ ok: true, pedido: p });
        }
        if (req.method !== 'GET') { res.setHeader('Allow', 'GET, POST'); return res.status(405).json({ ok: false }); }

        if (q.ref) {
            const p = await pedidos.leer(cred, String(q.ref));
            if (!p) return res.status(404).json({ ok: false, error: 'no-existe' });
            if (q.etiqueta) {
                if (!p.envioSeur || !p.envioSeur.shipmentCode) return res.status(409).json({ ok: false, error: 'sin-envio' });
                return res.status(200).json({ ok: true, ...(await seur.etiqueta(p.envioSeur.shipmentCode)) });
            }
            return res.status(200).json({ ok: true, pedido: p });
        }
        const lista = await pedidos.listar(cred, Math.min(100, Number(q.n) || 50));
        if (q.formato === 'csv') {
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', 'attachment; filename="pedidos-seur.csv"');
            return res.status(200).send('\ufeff' + aCsv(lista.filter(p => p.estado === 'pagado' || p.estado === 'error_envio')));
        }
        return res.status(200).json({ ok: true, seur: { simulacion: seur.config().simulacion, entorno: seur.config().entorno }, pedidos: lista });
    } catch (e) {
        if (e instanceof pedidos.ErrorPedido) return res.status(e.estado).json({ ok: false, error: e.codigo });
        console.error('envios', e.message);
        return res.status(500).json({ ok: false, error: 'interno' });
    }
};
