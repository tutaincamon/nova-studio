const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const seur = require('../api/_seur');
const ped = require('../api/_pedidos');
const supply = require('../api/_supply');

const ENV = { ENVIO_PRECIO_CANARIAS: '4,90' };
const CRED_SEUR = { SEUR_CLIENT_ID: 'id', SEUR_CLIENT_SECRET: 'sec', SEUR_USERNAME: 'u', SEUR_PASSWORD: 'p', SEUR_ACCOUNT: '12345-67' };
const prep = (extra = {}) => { H.entorno({ ...ENV, ...extra }); const base = H.nuevaBase(); H.catalogoDePrueba(base); const llamadas = H.instalaFetch(base); return { base, llamadas, cred: supply.credenciales() }; };

test('validar: campos y zona', () => {
    process.env.ENVIO_ZONAS = '';
    assert.equal(ped.validar(H.entradaValida({ nombre: 'A' })).error, 'nombre');
    assert.equal(ped.validar(H.entradaValida({ correo: 'mal' })).error, 'correo');
    assert.equal(ped.validar(H.entradaValida({ cp: '3520' })).error, 'cp');
    assert.equal(ped.validar(H.entradaValida({ condiciones: false })).error, 'condiciones');
    assert.equal(ped.validar(H.entradaValida({ cp: '28001' })).error, 'zona-no-disponible', 'por defecto solo Canarias');
    assert.equal(ped.validar(H.entradaValida({ cp: '28001' }), { ENVIO_ZONAS: 'canarias,peninsula' }).zona, 'peninsula');
    assert.equal(ped.validar(H.entradaValida({ lineas: [{ prenda: 'x', talla: 'L', cantidad: 9 }] })).error, 'demasiadas-unidades');
    assert.equal(ped.validar(H.entradaValida()).destino.correo, 'carlos@example.com');
});

test('crear: el precio sale del servidor, aparta stock y suma el envío', async () => {
    const { base, cred } = prep();
    const p = await ped.crear(cred, H.entradaValida({ lineas: [{ prenda: 'camiseta-rosa', talla: 'L', cantidad: 2, unitario: 0.01, precio: 1 }] }), { ahora: new Date('2026-12-05T10:00:00Z') });
    assert.equal(p.subtotal, 95);
    assert.equal(p.envio, 4.9);
    assert.equal(p.total, 99.9);
    assert.equal(p.estado, 'pendiente_pago');
    assert.match(p.ref, /^NS-[A-F0-9]{8}$/);
    assert.equal(base.kv.get('supply:apartadas')['camiseta-rosa|L'], 2);
    assert.equal(base.kv.get('envios:lista')[0], p.ref);
});

test('crear: en oferta Black Friday usa el precio rebajado', async () => {
    const { cred } = prep();
    const p = await ped.crear(cred, H.entradaValida(), { ahora: new Date('2026-11-25T10:00:00Z') });
    assert.equal(p.lineas[0].unitario, 33.25);
});

test('crear: agotado, sin tarifa y envío gratis', async () => {
    let { cred } = prep();
    await ped.crear(cred, H.entradaValida({ lineas: [{ prenda: 'camiseta-rosa', talla: 'XL', cantidad: 1 }] }));
    await assert.rejects(ped.crear(cred, H.entradaValida({ lineas: [{ prenda: 'camiseta-rosa', talla: 'XL', cantidad: 1 }] })), e => e.codigo === 'agotado');
    await assert.rejects(ped.crear(cred, H.entradaValida({ lineas: [{ prenda: 'camiseta', talla: 'L', cantidad: 1 }] })), e => e.codigo === 'agotado');
    ({ cred } = prep({ ENVIO_PRECIO_CANARIAS: '' }));
    await assert.rejects(ped.crear(cred, H.entradaValida()), e => e.codigo === 'sin-tarifa-envio');
    ({ cred } = prep({ ENVIO_GRATIS_DESDE: '40' }));
    assert.equal((await ped.crear(cred, H.entradaValida())).envio, 0);
});

test('crear: si falla a medias se devuelven las unidades apartadas', async () => {
    const { base, cred } = prep();
    await assert.rejects(ped.crear(cred, H.entradaValida({ lineas: [{ prenda: 'camiseta-rosa', talla: 'L', cantidad: 2 }, { prenda: 'camiseta-rosa', talla: 'XL', cantidad: 2 }] })), e => e.codigo === 'agotado');
    assert.equal(base.kv.get('supply:apartadas')['camiseta-rosa|L'], 0);
    assert.equal(base.kv.get('supply:apartadas')['camiseta-rosa|XL'], 0);
});

test('pago: baja el stock, apunta la venta y crea el envío simulado; repetir no duplica', async () => {
    const { base, cred } = prep();
    const p = await ped.crear(cred, H.entradaValida({ lineas: [{ prenda: 'camiseta-rosa', talla: 'L', cantidad: 2 }] }));
    const a = await ped.marcarPagado(cred, p.ref, { metodo: 'stripe', importe: 99.9 });
    assert.equal(a.estado, 'enviado');
    assert.equal(a.envioSeur.simulado, true);
    assert.equal(base.kv.get('supply:stock')['camiseta-rosa|L'], 0);
    assert.equal(base.kv.get('supply:apartadas')['camiseta-rosa|L'], 0);
    const ventas = base.kv.get('supply:ventas');
    assert.equal(ventas.length, 1);
    assert.equal(JSON.parse(ventas[0]).canal, 'web');
    const b = await ped.marcarPagado(cred, p.ref, { metodo: 'stripe', importe: 99.9 });
    assert.equal(b.envioSeur.shipmentCode, a.envioSeur.shipmentCode);
    assert.equal(base.kv.get('supply:ventas').length, 1, 'no se apunta dos veces');
    assert.equal(base.kv.get('supply:stock')['camiseta-rosa|L'], 0, 'no baja dos veces');
});

test('pago: si lo cobrado no cuadra, no se envía', async () => {
    const { cred } = prep();
    const p = await ped.crear(cred, H.entradaValida());
    const r = await ped.marcarPagado(cred, p.ref, { metodo: 'stripe', importe: 10 });
    assert.equal(r.estado, 'revisar_importe');
    assert.equal(r.envioSeur, null);
});

test('SEUR falla → error_envio, y reintentar lo deja enviado sin cobrar otra vez', async () => {
    seur._reiniciaToken();
    const { base, cred } = prep(CRED_SEUR);
    let fallar = true;
    H.instalaFetch(base, {
        'https://servicios.apipre.seur.io/pic_token': () => ({ estado: 200, json: { access_token: 't', expires_in: 1800 } }),
        'https://servicios.apipre.seur.io/pic/v1/shipments': () => (fallar ? { estado: 503, json: { message: 'caído' } } : { estado: 201, json: { shipmentCode: 'REAL1', ecbs: [], parcelNumbers: [] } })
    });
    const p = await ped.crear(cred, H.entradaValida());
    const a = await ped.marcarPagado(cred, p.ref, { metodo: 'stripe', importe: 52.4 });
    assert.equal(a.estado, 'error_envio');
    assert.match(a.errorEnvio, /503/);
    assert.equal(base.kv.get('supply:ventas').length, 1);
    fallar = false;
    const b = await ped.enviar(cred, p.ref);
    assert.equal(b.estado, 'enviado');
    assert.equal(b.envioSeur.shipmentCode, 'REAL1');
    assert.equal(b.envioSeur.simulado, false);
    assert.equal(base.kv.get('supply:ventas').length, 1);
});

test('caducar libera las unidades; pagar un pedido caducado lo reabre si hay stock', async () => {
    const { base, cred } = prep();
    const p = await ped.crear(cred, H.entradaValida());
    await ped.liberar(cred, p.ref, 'caducado');
    assert.equal(base.kv.get('supply:apartadas')['camiseta-rosa|L'], 0);
    assert.equal((await ped.leer(cred, p.ref)).estado, 'caducado');
    await ped.liberar(cred, p.ref, 'caducado');
    assert.equal(base.kv.get('supply:apartadas')['camiseta-rosa|L'], 0, 'idempotente');
    const r = await ped.marcarPagado(cred, p.ref, { metodo: 'stripe', importe: 52.4 });
    assert.equal(r.estado, 'enviado');
    assert.equal(base.kv.get('supply:stock')['camiseta-rosa|L'], 1);
});
