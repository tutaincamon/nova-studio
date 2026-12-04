# nova-studio en Cloudflare Workers

Rama `cloudflare`. La web es la misma que en Vercel (commit de producción `49fa74c`); solo se añade lo necesario para servirla en Workers (plan gratis).

- `worker.js`: atiende solo `/api/*` y adapta cada petición al estilo `(req, res)` de Node que usan las funciones de `api/` (sin cambios).
- `wrangler.jsonc`: Worker `nova-studio`, `nodejs_compat`, estáticos en `./public`, `run_worker_first: ["/api/*"]`.
- `scripts/build-assets.mjs`: copia a `public/` lo que se publicaba en Vercel (respeta `.vercelignore`) y crea `_redirects` (`/camisetas` → `/` con 307, y `/reservas/` y `/reservas/index.html` → `/reservas` con 308, como en Vercel).

## Comandos

```bash
npm ci
npm run build          # genera public/
npx wrangler dev       # local; secretos en .dev.vars (no se sube)
npx wrangler deploy    # requiere sesión de Cloudflare
```

## Secretos (Workers → nova-studio → Settings → Variables and Secrets)

`KV_REST_API_URL`, `KV_REST_API_TOKEN`, `KV_REST_API_READ_ONLY_TOKEN`, `KV_URL`, `REDIS_URL`, `RESEND_API_KEY`, `AVISO_CORREO`, `PANEL_CLAVE`.

Los datos siguen en el mismo Redis de Upstash que usa nova-reservas.
