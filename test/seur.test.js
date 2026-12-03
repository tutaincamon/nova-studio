const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const seur = require('../api/_seur');

const pedido = () => ({
    ref: 'NS-AAAA1111', subtotal: 95,
    lineas: [{ prenda: 'camiseta-rosa', talla: 'L', cantidad: 2 }],
    destino: { nombre: 'Carlos Pérez', correo: 'c@x.com', tel: '600111222', calle: 'Calle Mayor 12', ciudad: 'Telde', cp: '35200', pais: 'ES', notas: 'Llamar antes' }
});
const CRED = { SEUR_CLIENT_ID: 'id', SEUR_CLIENT_SECRET: 'sec', SEUR_USERNAME: 'u', SEUR_PASSWORD: 'p&+x', SEUR_ACCOUNT: '12345-67', SEUR_REMITENTE_NOMBRE: 'NOVA Supply', SEUR_REMITENTE_CALLE: 'Av. del Atlántico 317', SEUR_REMITENTE_CIUDAD: 'Vecindario', SEUR_REMITENTE_CP: '35110' };

test('sin credenciales → simulación, sin red', async () => {
    H.entorno();
    const cfg = seur.config({});
    assert.equal(cfg.simulacion, true);
    assert.deepEqual(cfg.faltan.length, 5);
    global.fetch = () => { throw new Error('no debería haber red'); };
    const r = await seur.crearEnvio(pedido(), { cfg });
    assert.equal(r.simulado, true);
    assert.match(r.shipmentCode, /^SIM-/);
});

test('con credenciales: entorno pre por defecto, producción solo si se pide', () => {
    assert.equal(seur.config(CRED).simulacion, false);
    assert.equal(seur.config(CRED).base, 'https://servicios.apipre.seur.io');
    assert.equal(seur.config({ ...CRED, SEUR_ENTORNO: 'produccion' }).base, 'https://servicios.api.seur.io');
});

test('zona y servicio por código postal', () => {
    assert.equal(seur.zona('35200'), 'canarias');
    assert.equal(seur.zona('38001'), 'canarias');
    assert.equal(seur.zona('28001'), 'peninsula');
    assert.equal(seur.zona('07001'), 'baleares');
    assert.equal(seur.zona('52001'), 'ceuta-melilla');
    assert.equal(seur.zona('1000', 'PT'), 'internacional');
    const cfg = seur.config(CRED);
    assert.deepEqual(seur.servicioPara({ cp: '35200' }, cfg).serviceCode, 13);
    assert.deepEqual(seur.servicioPara({ cp: '28001' }, cfg).serviceCode, 1);
    const f = seur.config({ ...CRED, SEUR_SERVICE_CODE: '31', SEUR_PRODUCT_CODE: '2' });
    assert.equal(seur.servicioPara({ cp: '35200' }, f).serviceCode, 31);
});

test('el cuerpo del envío sigue el manual de SEUR', () => {
    const b = seur.construirEnvio(pedido(), seur.config(CRED));
    assert.equal(b.charges, 'P');
    assert.equal(b.reference, 'NS-AAAA1111');
    assert.equal(b.sender.accountNumber, '12345-67');
    assert.equal(b.receiver.address.postalCode, '35200');
    assert.equal(b.receiver.address.country, 'ES');
    assert.equal(b.parcels.length, 1);
    assert.equal(b.parcels[0].weight, 1.2); // 2 uds × 0,6 kg
    assert.deepEqual(b.declaredValue, { currencyCode: 'EUR', amount: 95 });
    assert.equal(b.codValue, undefined, 'sin contra reembolso');
});

test('token + alta de envío (API simulada) y token en caché', async () => {
    seur._reiniciaToken();
    H.entorno();
    const base = H.nuevaBase();
    const llamadas = H.instalaFetch(base, {
        'https://servicios.apipre.seur.io/pic_token': () => ({ estado: 200, json: { access_token: 'tok', expires_in: 1800 } }),
        'https://servicios.apipre.seur.io/pic/v1/shipments': () => ({ estado: 201, json: { shipmentCode: '028111000201420210716', ecbs: ['E1'], parcelNumbers: ['P1'] } })
    });
    const cfg = seur.config(CRED);
    const r = await seur.crearEnvio(pedido(), { cfg });
    assert.equal(r.shipmentCode, '028111000201420210716');
    assert.equal(r.simulado, false);
    await seur.crearEnvio(pedido(), { cfg });
    assert.equal(llamadas.filter(l => l.url.endsWith('/pic_token')).length, 1, 'el token se reutiliza');
    const tk = llamadas[0];
    assert.match(tk.init.body, /grant_type=password/);
    assert.match(tk.init.body, /password=p%26%2Bx/, 'la contraseña va codificada');
    assert.equal(llamadas[1].init.headers.Authorization, 'Bearer tok');
});

test('error de SEUR: mensaje útil y sin secretos', async () => {
    seur._reiniciaToken();
    H.entorno();
    H.instalaFetch(H.nuevaBase(), {
        'https://servicios.apipre.seur.io/pic_token': () => ({ estado: 200, json: { access_token: 'tok-secreto', expires_in: 1800 } }),
        'https://servicios.apipre.seur.io/pic/v1/shipments': () => ({ estado: 400, json: { message: 'Postal code not valid' } })
    });
    await assert.rejects(seur.crearEnvio(pedido(), { cfg: seur.config(CRED) }), e => /400/.test(e.message) && /Postal code/.test(e.message) && !/tok-secreto|p&\+x/.test(e.message));
});
