const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const stripe = require('../api/_stripe');

function res() {
    const r = { code: 200, headers: {}, body: undefined };
    r.setHeader = (k, v) => { r.headers[k] = v; };
    r.status = c => { r.code = c; return r; };
    r.json = b => { r.body = b; return r; };
    r.send = b => { r.body = b; return r; };
    r.end = () => r;
    return r;
}
const ENV = { ENVIO_PRECIO_CANARIAS: '4.9' };
const prep = (extra = {}) => { H.entorno({ ...ENV, ...extra }); const base = H.nuevaBase(); H.catalogoDePrueba(base); const llamadas = H.instalaFetch(base, { 'https://api.stripe.com/v1/checkout/sessions': () => ({ estado: 200, json: { id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' } }) }); return { base, llamadas }; };

test('checkout: apagado sin Stripe ni simulación', async () => {
    prep();
    const r = res();
    await require('../api/checkout')({ method: 'POST', body: H.entradaValida() }, r);
    assert.equal(r.code, 503);
    assert.equal(r.body.error, 'pagos-no-activos');
});

test('checkout con Stripe: devuelve la URL de pago y el pedido queda pendiente', async () => {
    const { base, llamadas } = prep({ STRIPE_SECRET_KEY: 'sk_test_x' });
    const r = res();
    await require('../api/checkout')({ method: 'POST', body: H.entradaValida() }, r);
    assert.equal(r.code, 200);
    assert.equal(r.body.url, 'https://checkout.stripe.com/c/pay/cs_test_1');
    const s = llamadas.find(l => l.url.includes('stripe.com'));
    const f = new URLSearchParams(s.init.body);
    assert.equal(f.get('line_items[0][price_data][unit_amount]'), '4750');
    assert.equal(f.get('line_items[1][price_data][unit_amount]'), '490');
    assert.equal(f.get('metadata[ref]'), r.body.ref);
    assert.equal(s.init.headers.Authorization, 'Bearer sk_test_x');
    assert.equal(JSON.parse(base.kv.get('envios:pedido:' + r.body.ref)).estado, 'pendiente_pago');
});

test('checkout simulado (vista previa): pago y envío simulados de punta a punta', async () => {
    const { base } = prep({ PEDIDOS_SIMULACION: '1' });
    const r = res();
    await require('../api/checkout')({ method: 'POST', body: H.entradaValida() }, r);
    assert.equal(r.body.simulado, true);
    assert.equal(r.body.estado, 'enviado');
    assert.equal(base.kv.get('supply:stock')['camiseta-rosa|L'], 1);
});

test('checkout: la simulación NO vale si hay clave de Stripe', async () => {
    prep({ PEDIDOS_SIMULACION: '1', STRIPE_SECRET_KEY: 'sk_test_x' });
    const r = res();
    await require('../api/checkout')({ method: 'POST', body: H.entradaValida() }, r);
    assert.ok(r.body.url, 'se cobra de verdad, no se simula');
});

test('webhook: firma mala → 400; buena → pedido enviado; repetido → igual; expirada → libera', async () => {
    const { base } = prep({ STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test' });
    const c = res();
    await require('../api/checkout')({ method: 'POST', body: H.entradaValida() }, c);
    const ref = c.body.ref;
    const hook = require('../api/stripe-pedidos');
    const evento = { type: 'checkout.session.completed', data: { object: { id: 'cs_test_1', client_reference_id: ref, payment_status: 'paid', amount_total: 5240, payment_intent: 'pi_1' } } };
    const crudo = JSON.stringify(evento);

    let r = res();
    await hook({ method: 'POST', body: crudo, headers: { 'stripe-signature': 't=1,v1=00' } }, r);
    assert.equal(r.code, 400);
    r = res();
    await hook({ method: 'POST', body: crudo, headers: { 'stripe-signature': H.firma(crudo + ' ', 'whsec_test') } }, r);
    assert.equal(r.code, 400, 'cuerpo alterado');

    for (let i = 0; i < 2; i++) {
        r = res();
        await hook({ method: 'POST', body: crudo, headers: { 'stripe-signature': H.firma(crudo, 'whsec_test') } }, r);
        assert.equal(r.code, 200);
        assert.equal(r.body.estado, 'enviado');
    }
    assert.equal(base.kv.get('supply:ventas').length, 1);

    const c2 = res();
    await require('../api/checkout')({ method: 'POST', body: H.entradaValida() }, c2);
    const exp = JSON.stringify({ type: 'checkout.session.expired', data: { object: { client_reference_id: c2.body.ref } } });
    r = res();
    await hook({ method: 'POST', body: exp, headers: { 'stripe-signature': H.firma(exp, 'whsec_test') } }, r);
    assert.equal(JSON.parse(base.kv.get('envios:pedido:' + c2.body.ref)).estado, 'caducado');
});

test('firma: tolerancia de tiempo y varias firmas v1', () => {
    const cuerpo = '{"a":1}';
    const ahora = 2000000000000;
    const ok = H.firma(cuerpo, 's', ahora / 1000);
    assert.equal(stripe.verificarFirma(cuerpo, ok, 's', { ahora }), true);
    assert.equal(stripe.verificarFirma(cuerpo, ok, 's', { ahora: ahora + 10 * 60 * 1000 }), false, 'aviso viejo');
    assert.equal(stripe.verificarFirma(cuerpo, ok + ',v1=abcd', 's', { ahora }), true);
    assert.equal(stripe.verificarFirma(cuerpo, ok, '', { ahora }), false);
});

test('envios: sin clave 404; con clave lista, CSV y reintento', async () => {
    const { base } = prep({ PEDIDOS_SIMULACION: '1', PANEL_CLAVE: 'clave-larga-de-prueba' });
    const c = res();
    await require('../api/checkout')({ method: 'POST', body: H.entradaValida({ nombre: '=cmd|x' }) }, c);
    const api = require('../api/envios');
    let r = res();
    await api({ method: 'GET', headers: {}, query: {} }, r);
    assert.equal(r.code, 404);
    r = res();
    await api({ method: 'GET', headers: { authorization: 'Bearer otra' }, query: {} }, r);
    assert.equal(r.code, 404);
    const h = { authorization: 'Bearer clave-larga-de-prueba' };
    r = res();
    await api({ method: 'GET', headers: h, query: {} }, r);
    assert.equal(r.body.pedidos.length, 1);
    assert.equal(r.body.seur.simulacion, true);
    // el pedido ya está enviado, así que no sale en el CSV de pendientes
    r = res();
    await api({ method: 'GET', headers: h, query: { formato: 'csv' } }, r);
    assert.equal(r.body.trim().split('\r\n').length, 1);
    // uno pagado sin enviar sí
    const p = JSON.parse(base.kv.get('envios:pedido:' + c.body.ref));
    p.estado = 'error_envio'; p.envioSeur = null;
    base.kv.set('envios:pedido:' + p.ref, JSON.stringify(p));
    r = res();
    await api({ method: 'GET', headers: h, query: { formato: 'csv' } }, r);
    const filas = r.body.trim().split('\r\n');
    assert.equal(filas.length, 2);
    assert.match(filas[1], /"'=cmd\|x"/, 'sin inyección de fórmulas');
    r = res();
    await api({ method: 'POST', headers: h, body: { ref: p.ref, accion: 'reintentar' } }, r);
    assert.equal(r.body.pedido.estado, 'enviado');
    r = res();
    await api({ method: 'POST', headers: h, body: { ref: 'NS-00000000', accion: 'reintentar' } }, r);
    assert.equal(r.code, 404);
});
