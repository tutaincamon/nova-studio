// Copia a ./public solo lo que se publicaba en Vercel (respeta .vercelignore)
// y deja fuera el código de servidor y la configuración.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const raiz = new URL("..", import.meta.url).pathname;
const destino = join(raiz, "public");
const ignorados = readFileSync(join(raiz, ".vercelignore"), "utf8")
  .split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
  .map((l) => l.replace(/\/$/, ""));
const siempreFuera = new Set([
  ...ignorados, "api", "public", "scripts", "node_modules", ".git", ".wrangler", ".gitignore",
  ".vercelignore", "vercel.json", "worker.js", "wrangler.jsonc", "package.json", "package-lock.json",
  ".dev.vars", "CLOUDFLARE.md",
]);

rmSync(destino, { recursive: true, force: true });
mkdirSync(destino);
let n = 0;
for (const nombre of readdirSync(raiz)) {
  if (siempreFuera.has(nombre) || nombre.startsWith(".env")) continue;
  cpSync(join(raiz, nombre), join(destino, nombre), { recursive: true });
  n++;
}
// Redirección de vercel.json: /camisetas -> / (temporal, como en Vercel).
writeFileSync(join(destino, "_redirects"), "/camisetas / 307\n");
if (!existsSync(join(destino, "index.html"))) throw new Error("Falta index.html");
console.log(`public/ listo: ${n} entradas`);
