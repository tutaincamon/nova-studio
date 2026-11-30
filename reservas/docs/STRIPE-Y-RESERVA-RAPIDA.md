# Reserva rápida y tarjeta en garantía (Stripe)

## Qué hay

- **Reserva sin cuenta** para el cliente de paso: `https://nova.appflu.es/reservar` → servicio → barbero (o «Me da igual») → hoy/mañana primero → nombre y móvil (correo opcional) → confirmación con calendario, «Cómo llegar» y enlace para cambiar o cancelar. Sin código, sin contraseña, sin sesión.
- **Enlaces directos**: `/reservar`, `/reservar/<servicio>`, `/reservar/<servicio>/<barbero>` (o `any`). También valen con `#`: `/#reservar/corte/any`.
- **Enlace mágico** `/cita/<id>/<token>`: ver, cambiar de hora, cancelar y, si el banco lo pide, confirmar el pago de una falta. El token es un HMAC del id (se genera solo y se guarda en la base de datos; opcionalmente `MAGIC_LINK_SECRET`). Caduca 7 días después de la cita.
- **Garantía con tarjeta**: opcional y **apagada por defecto**. No se cobra nada al reservar; si el cliente no viene ni cancela a tiempo, el equipo cobra la falta desde la ficha de la cita.

**Sin Stripe la app funciona igual y no se pide tarjeta.**

## Variables (Vercel → Settings → Environment Variables)

| Variable | Para qué |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_live_…` (o `sk_test_…`). Sin ella no hay cobros reales. |
| `STRIPE_PUBLISHABLE_KEY` | `pk_live_…` (o `pk_test_…`). Sale en el catálogo público. |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` del webhook (ver abajo). |
| `CARD_GUARANTEE` | `1` = pedir tarjeta al reservar (necesita las dos claves). Cualquier otra cosa = apagado. El dueño también lo enciende/apaga en las normas (`POST staff/rules` con `guarantee`) y eso manda sobre la variable. |
| `NO_SHOW_FEE_EUR` | Importe **fijo** en euros si no viene (p. ej. `10`). `0` o vacío = se usa el % del precio (`noShowFeePct` / `lateFeePct`, 100 % por defecto). El mínimo que se cobra es 0,50 €. También editable en normas (`noShowFeeEur`). |
| `CANCEL_HOURS` | Horas de antelación para cambiar/cancelar gratis (por defecto 24). Las normas del dueño mandan sobre ella. |
| `MAGIC_LINK_SECRET` | Opcional. Si no existe, se crea uno al azar y se guarda en la base de datos. |

La garantía solo se activa si hay claves **y** está encendida. En Vercel sin claves, `catalog.card.enabled` es `false` y `POST book` no exige tarjeta, aunque `CARD_GUARANTEE=1`.

## Webhook en Stripe

Dashboard → Developers → Webhooks → *Add endpoint*:

- URL: `https://nova.appflu.es/api/stripe/webhook`
- Eventos:
  - Faltas (cobro por no presentarse): `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.requires_action` (y, si quieres verlo, `payment_intent.amount_capturable_updated`; se ignora).
  - Membresía: `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`.
  - Tienda NOVA Supply: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`.
- Copia el *Signing secret* (`whsec_…`) a `STRIPE_WEBHOOK_SECRET`.

El webhook verifica la firma y es idempotente: un cobro ya `succeeded` no se pisa con un evento más viejo. Solo toca citas que tengan `metadata.booking` y cuyo `payment_intent` coincida con el cargo guardado.

## Apple Pay y Google Pay

La app monta el *Express Checkout Element* encima del formulario de tarjeta (un toque) cuando el móvil lo tiene. Para **Apple Pay** hay que verificar el dominio:

1. Stripe Dashboard → Settings → Payment methods → Apple Pay → *Add new domain* → `nova.appflu.es`.
2. Stripe te da un archivo `apple-developer-merchantid-domain-association`. Guárdalo en `reservas/.well-known/apple-developer-merchantid-domain-association` (sin extensión).
3. En Vercel se sirve tal cual como archivo estático (`/.well-known/apple-developer-merchantid-domain-association`); no hace falta rewrite (los rewrites de `vercel.json` no lo tocan). Despliega y pulsa *Verify* en Stripe.

Google Pay no necesita verificación. El *SetupIntent* se crea con `automatic_payment_methods`, así que los métodos activos en tu Dashboard salen solos.

## Probar en modo test

1. Pon `sk_test_…` / `pk_test_…`, `CARD_GUARANTEE=1` y el webhook de pruebas.
2. Tarjetas: `4242 4242 4242 4242` (correcta), `4000 0000 0000 0002` (rechazada al cobrar), `4000 0000 0000 3155` (el banco pide confirmación → `requires_action`).
3. Reserva en `/reservar`, ve a la ficha de la cita en el panel, márcala **«No vino»** (cuando haya pasado la hora) y pulsa **«Cobrar no presentado»**.
4. En local, sin claves (`npm run dev`), hay un **modo prueba que imita a Stripe**: con la garantía encendida pide una tarjeta falsa y las mismas terminaciones (`…0002` rechaza, `…3155` pide confirmación, otra cobra bien). No hay red.

## Poner el enlace en Google e Instagram

- **Google Business Profile** → Editar perfil → *Reservas* (enlace de cita): `https://nova.appflu.es/reservar`.
- **Instagram**: enlace de la bio o botón «Reservar»: la misma URL.
- Para llevar a un servicio concreto: `https://nova.appflu.es/reservar/corte`.

## Cómo funciona el cobro

- Al reservar **no se cobra nada**. La tarjeta solo queda guardada (SetupIntent `off_session`).
- Reserva sin cuenta: la tarjeta queda atada a **esa cita** (no a ninguna cuenta); el cliente de Stripe se crea al vuelo. Hay un tope de 6 preparaciones de tarjeta por hora y por conexión.
- El cobro lo hace el **equipo**: ficha de la cita → «No vino» → «Cobrar no presentado» (o «Cobrar cancelación tardía»). Si el banco pide confirmación (`requires_action`), al cliente le llega un correo (si dejó correo) y puede confirmarlo desde su enlace mágico; el webhook actualiza el estado.
- El dueño puede perdonar la falta o devolver el dinero desde la misma ficha.

## Datos de quien reserva sin cuenta

- Se guarda una ficha mínima `guest: true` con un correo **sintético** `g.<móvil>@guest.nova.local`. Nunca se envía correo a ese dominio. Si el cliente dejó un correo real, se usa para la confirmación.
- Si ya existe una cuenta con ese móvil (índice `phone:<dígitos>`) o ese correo, la cita se apunta a esa cuenta sin pisar sus datos. Si el móvil es de una cuenta y el correo de otra, manda el correo y no se fusionan.
- Sin sesión no se aplica la membresía ni se piden artículos de la tienda.
- SMS y WhatsApp: hueco preparado (`sendSms` / `sendWhatsApp` en `api/_lib/mail.js`, hoy no hacen nada). Se llaman desde `notifyCustomer` en `handler.js`.
