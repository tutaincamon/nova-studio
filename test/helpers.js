// Una «base» Redis falsa en memoria (el mismo protocolo /pipeline de Upstash)
// y un fetch falso, para probar sin red ni credenciales.
const crypto = require('node:crypto');

function nuevaBase() {
    const kv = new Map();
    const hash = k => { if (!kv.has(k)) kv.set(k, {}); return kv.get(k); };
    const lista = k => { if (!kv.has(k)) kv.set(k, []); return kv.get(k); };
    const exec = ([c, ...a]) => {
        switch (c) {
            case 'GET': return kv.has(a[0]) ? kv.get(a[0]) : null;
            case 'SET': {
                if (a.includes('NX') && kv.has(a[0])) return null;
                kv.set(a[0], a[1]); return 'OK';
            }
            case 'DEL': return kv.delete(a[0]) ? 1 : 0;
            case 'HGET': { const h = kv.get(a[0]); return h && h[a[1]] !== undefined ? String(h[a[1]]) : null; }
            case 'HSET': hash(a[0])[a[1]] = a[2]; return 1;
            case 'HINCRBY': { const h = hash(a[0]); h[a[1]] = Number(h[a[1]] || 0) + Number(a[2]); return h[a[1]]; }
            case 'HGETALL': return Object.entries(kv.get(a[0]) || {}).flatMap(([k, v]) => [k, String(v)]);
            case 'LPUSH': lista(a[0]).unshift(a[1]); return lista(a[0]).length;
            case 'LTRIM': { const l = lista(a[0]); kv.set(a[0], l.slice(Number(a[1]), Number(a[2]) + 1)); return 'OK'; }
            case 'LRANGE': { const l = lista(a[0]); const fin = Number(a[2]); return l.slice(Number(a[1]), fin < 0 ? undefined : fin + 1); }
            default: throw new Error('comando no soportado en el test: ' + c);
        }
    };
    return { kv, exec };
}

// `rutas`: { 'https://host/ruta': (req) => ({ estado, json }) } además de la base.
function instalaFetch(base, rutas = {}) {
    const llamadas = [];
    global.fetch = async (url, init = {}) => {
        const u = String(url);
        llamadas.push({ url: u, init });
        if (u === 'https://fake.upstash.test/pipeline') {
            const out = JSON.parse(init.body).map(o => ({ result: base.exec(o) }));
            return { ok: true, status: 200, json: async () => out };
        }
        const clave = Object.keys(rutas).find(k => u.startsWith(k));
        if (!clave) throw new Error('fetch inesperado en el test: ' + u);
        const r = await rutas[clave]({ url: u, init });
        return { ok: r.estado >= 200 && r.estado < 300, status: r.estado, json: async () => r.json };
    };
    return llamadas;
}

function entorno(extra = {}) {
    for (const k of Object.keys(process.env)) if (/^(SEUR_|STRIPE_|ENVIO_|PEDIDOS_|PANEL_|KV_|UPSTASH_|REDIS_)/.test(k)) delete process.env[k];
    process.env.KV_REST_API_URL = 'https://fake.upstash.test';
    process.env.KV_REST_API_TOKEN = 'token-falso';
    Object.assign(process.env, extra);
}

function catalogoDePrueba(base) {
    base.kv.set('supply:catalogo', JSON.stringify([
        { id: 'camiseta-rosa', nombre: 'Camiseta', variante: 'Rosa', color: 'rosa', precio: 47.5, estado: 'disponible', tallas: ['L', 'XL', 'XXL'] },
        { id: 'camiseta', nombre: 'Camiseta', variante: 'Gris', color: 'gris', precio: 47.5, estado: 'agotado', tallas: [] }
    ]));
    base.kv.set('supply:stock', { 'camiseta-rosa|L': 2, 'camiseta-rosa|XL': 1 });
}

const firma = (cuerpo, secreto, t = Math.floor(Date.now() / 1000)) => 't=' + t + ',v1=' + crypto.createHmac('sha256', secreto).update(t + '.' + cuerpo).digest('hex');

const entradaValida = (extra = {}) => Object.assign({
    nombre: 'Carlos Pérez', correo: 'Carlos@Example.com', tel: '600 111 222', calle: 'Calle Mayor 12, 2ºA', ciudad: 'Telde', cp: '35200',
    condiciones: true, lineas: [{ prenda: 'camiseta-rosa', talla: 'L', cantidad: 1 }]
}, extra);

module.exports = { nuevaBase, instalaFetch, entorno, catalogoDePrueba, firma, entradaValida };
