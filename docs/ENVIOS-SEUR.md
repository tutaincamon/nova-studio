# Pedidos online de NOVA Supply + envíos con SEUR

Estado: **rama `seur-pedidos`, sin desplegar a producción, sin cobrar ni contactar con nadie.**
Mientras no haya `STRIPE_SECRET_KEY`, `/api/checkout` responde 503 y la web sigue exactamente igual
(solo «reservar y recoger en tienda»). La web **no tiene todavía** formulario de compra: falta la parte visual.

## Qué hay hecho

| Pieza | Archivo | Qué hace |
|---|---|---|
| Cliente SEUR | `api/_seur.js` | Token OAuth2, alta de envío (`POST /pic/v1/shipments`), etiqueta PDF. **Modo simulación** si faltan credenciales. |
| Pedidos | `api/_pedidos.js` | Modelo de pedido, precio de servidor, apartar/bajar stock (el mismo `supply:*`), apuntar venta, paso a SEUR, reintentos. |
| Stripe | `api/_stripe.js` | Sesión de Checkout alojado + verificación de firma del webhook. Sin librerías. |
| Crear pedido | `api/checkout.js` | `POST /api/checkout` → `{ok, ref, url}` (la `url` es la página de pago de Stripe). |
| Webhook | `api/stripe-pedidos.js` | Tras el pago: stock, venta, **crea el envío en SEUR**. Idempotente. |
| Taller | `api/envios.js` | Lista de pedidos, etiqueta, **CSV para subir a mano a SEUR** (plan B) y reintento. Clave `PANEL_CLAVE` por cabecera. |
| Pruebas | `test/*.test.js` | `node --test test/seur.test.js test/pedidos.test.js test/endpoints.test.js` (22 pruebas, sin red). |

Ciclo del pedido: `pendiente_pago → pagado → enviado` (o `error_envio` → reintentar; `caducado`/`cancelado` liberan stock;
`revisar_importe` si lo cobrado no coincide con el pedido: no se envía nada solo).

## Variables de entorno (solo nombres; los valores van en Vercel)

SEUR (todas vacías = simulación): `SEUR_CLIENT_ID`, `SEUR_CLIENT_SECRET`, `SEUR_USERNAME`, `SEUR_PASSWORD`, `SEUR_ACCOUNT`
(CCC `NNNNN-NN`), `SEUR_ENTORNO` (`pre` por defecto / `produccion`), `SEUR_REMITENTE_NOMBRE|NIF|TELEFONO|EMAIL|CALLE|CIUDAD|CP`,
opcionales `SEUR_SERVICE_CODE`, `SEUR_PRODUCT_CODE`, `SEUR_PESO_KG`.

Stripe: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PUBLIC_URL` (opcional).
Tienda: `ENVIO_PRECIO_CANARIAS` (€; **obligatoria**, no se inventa), `ENVIO_ZONAS` (por defecto `canarias`; admite
`canarias,peninsula,baleares,ceuta-melilla`), `ENVIO_GRATIS_DESDE` (€, opcional), `PANEL_CLAVE` (la misma del panel).
Solo para pruebas en vista previa: `PEDIDOS_SIMULACION=1` (**nunca en producción**).

## Cómo probarlo cuando haya claves

1. Vista previa de Vercel con `PEDIDOS_SIMULACION=1` y `ENVIO_PRECIO_CANARIAS`: un `POST /api/checkout` recorre todo el flujo sin cobrar ni llamar a SEUR.
2. Stripe en modo test (`sk_test_…`, tarjeta `4242 4242 4242 4242`) + webhook de pruebas.
3. SEUR en `pre` (preproducción) con las credenciales de pruebas que da SEUR: ver que el alta devuelve `shipmentCode` y la etiqueta sale.
4. Solo entonces `SEUR_ENTORNO=produccion` y Stripe en vivo.

## Lo que NO está resuelto (sin inventar)

- **Servicio/producto de SEUR con origen Canarias**: el manual solo lista la tabla desde Península (Canarias = 13/2, Baleares-Ceuta-Melilla = 15/2, resto = 1/2). Hay que confirmar los códigos de Airam (`SEUR_SERVICE_CODE`/`SEUR_PRODUCT_CODE`).
- **Envíos a la Península**: salir de Canarias exige factura comercial y despacho de aduanas (DUA de importación, IVA). Por eso `ENVIO_ZONAS=canarias` por defecto. Abrirlo requiere decidir quién hace el DUA y cómo se cobra.
- **Impuestos**: el precio de la camiseta (47,50 €) se trata como precio final con IGIC incluido. Hay que confirmarlo con la gestoría, y la **factura** de cada pedido no está hecha.
- **Textos legales**: `condiciones.html`, `aviso-legal.html` y `privacidad.html` hoy dicen que no hay pago online. Hay que reescribirlos (desistimiento de 14 días, devoluciones, tratamiento de dirección/teléfono, SEUR y Stripe como encargados).
- **Peso y medidas** del paquete (hoy 0,6 kg por camiseta, 30×5×40 cm, a confirmar pesando una).
- **Pantalla de compra** en la web (carrito/formulario → `POST /api/checkout`), correo de confirmación al cliente y página de seguimiento.
- Devoluciones (etiqueta de vuelta), contra reembolso (no incluido a propósito) y límite de peticiones por IP.

## Qué pedir a SEUR

Ver el informe: credenciales de la API (client_id/secret, usuario y contraseña, entorno de preproducción y de producción),
CCC y unidad de negocio, códigos de servicio/producto para origen Canarias, condiciones de aduanas, etiqueta, tarifa y recogidas.
