// Genera una copia de la app con otra marca (p. ej. la demo «Faro Barber Club»).
//
//   node scripts/build-brand.js demo <outDir> [--allow-missing-assets]
//
// Copia reservas/ (sin node_modules, test, scripts, brands, dev-*, README…),
// aplica `replace` de brands/<marca>/brand.js a todos los archivos de texto,
// escribe api/_lib/brand.json con `config`, copia las imágenes SOLO de
// brands/<marca>/assets/ (más fonts/ y leaflet/) y comprueba que no queda ni
// un rastro de la marca de origen. Sin la marca, la app de Nova no cambia.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEXT = /\.(js|mjs|html|css|json|webmanifest|xml|txt|md)$/i;
const SKIP = new Set(["node_modules", "test", "scripts", "brands", "dev-seed.js", "dev-server.js", "package-lock.json", ".git", ".vercel", ".env", "assets"]);
const SKIP_RE = /^(README|\.env)/i;

// Lo que NO puede quedar en la copia. «renovación» y «novalidate» son palabras
// españolas/HTML normales que contienen «nova»: se quitan antes de buscar.
export const LEAK = /nova|airam|ehedey|noah?\b|marrero|matas|vecindario|novasupply/i;
const SAFE_WORDS = /renova\w*|novalidate/gi;
// Datos reales de Nova que tampoco pueden salir (teléfono, NIF, dirección, coordenadas).
const REAL = /658 ?356 ?428|34658356428|54172828P|Atl[áa]ntico,? 317|\b35110\b|27\.8398|-15\.4413/i;
export function leaksIn(text) {
  const clean = text.replace(SAFE_WORDS, (m) => " ".repeat(m.length));
  const out = [];
  clean.split("\n").forEach((l, i) => {
    if (LEAK.test(l) || REAL.test(l)) out.push(i + 1);
  });
  return out;
}

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

export async function build(brandName, outDir, { allowMissingAssets = false } = {}) {
  const brandDir = join(ROOT, "brands", brandName);
  const brand = (await import(pathToFileURL(join(brandDir, "brand.js")).href)).default;
  const apply = (s) => {
    for (const [pat, rep] of brand.replace) s = typeof pat === "string" ? s.split(pat).join(rep) : s.replace(pat, rep);
    return s;
  };
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const errors = [];

  // 1) Código y páginas (todo menos assets/).
  const copy = (from, to) => {
    for (const e of readdirSync(from, { withFileTypes: true })) {
      if (SKIP.has(e.name) || SKIP_RE.test(e.name)) continue;
      const src = join(from, e.name);
      const dst = join(to, apply(e.name));
      if (e.isDirectory()) {
        mkdirSync(dst, { recursive: true });
        copy(src, dst);
      } else if (TEXT.test(e.name)) writeFileSync(dst, apply(readFileSync(src, "utf8")));
      else cpSync(src, dst);
    }
  };
  copy(ROOT, outDir);

  // 2) package.json propio y vercel.json (cron y CSP igual; incluye la marca y las fotos).
  writeFileSync(
    join(outDir, "package.json"),
    JSON.stringify({ name: `${brand.slug}-demo`, private: true, type: "module", description: `App de reservas de ${brand.name} (demo)`, engines: { node: ">=20" } }, null, 2) + "\n",
  );
  const vp = join(outDir, "vercel.json");
  const vj = JSON.parse(readFileSync(vp, "utf8"));
  vj.functions["api/handler.js"].includeFiles = "{assets/supply/**,api/_lib/brand.json}";
  writeFileSync(vp, JSON.stringify(vj, null, 2) + "\n");

  // 3) Marca para config.js.
  writeFileSync(join(outDir, "api/_lib/brand.json"), JSON.stringify({ slug: brand.slug, name: brand.name, short: brand.short, config: brand.config }, null, 2) + "\n");

  // 4) Imágenes: fonts/ y leaflet/ de la app; el resto, solo de la marca.
  const assetsOut = join(outDir, "assets");
  mkdirSync(assetsOut, { recursive: true });
  for (const d of ["fonts", "leaflet"]) if (existsSync(join(ROOT, "assets", d))) cpSync(join(ROOT, "assets", d), join(assetsOut, d), { recursive: true });
  const bAssets = join(brandDir, "assets");
  if (existsSync(bAssets))
    for (const f of walk(bAssets)) {
      const rel = relative(bAssets, f).split(sep).map(apply).join("/");
      if (/(^|\/)\./.test(rel)) continue;
      mkdirSync(dirname(join(assetsOut, rel)), { recursive: true });
      cpSync(f, join(assetsOut, rel));
    }

  // 5) Todo asset que el código nombra tiene que estar.
  const REF = /\/?assets\/([A-Za-z0-9_.\-/]+\.(?:jpe?g|png|webp|svg|gif|ico))/g;
  const need = new Map();
  for (const f of walk(outDir)) {
    const rel = relative(outDir, f).split(sep).join("/");
    if (rel.startsWith("assets/") || !TEXT.test(f)) continue;
    readFileSync(f, "utf8").split("\n").forEach((l, i) => {
      for (const m of l.matchAll(REF)) if (!need.has(m[1])) need.set(m[1], `${rel}:${i + 1}`);
    });
  }
  const sf = JSON.parse(readFileSync(join(outDir, "api/_lib/brand.json"), "utf8")).config.supplySeed || [];
  for (const p of sf) if (p.foto && !need.has("supply/" + p.foto)) need.set("supply/" + p.foto, "brand.config.supplySeed");
  const missing = [...need].filter(([a]) => !existsSync(join(assetsOut, a))).map(([a, w]) => ({ asset: a, where: w }));
  if (missing.length && !allowMissingAssets)
    errors.push("Faltan imágenes en brands/" + brandName + "/assets/:\n" + missing.map((m) => `  assets/${m.asset}  (lo pide ${m.where})`).join("\n"));

  // 6) Ningún rastro de la marca de origen (contenido y nombres de archivo).
  for (const f of walk(outDir)) {
    const rel = relative(outDir, f).split(sep).join("/");
    if (leaksIn(rel).length) errors.push(`Nombre de archivo con rastro: ${rel}`);
    if (!TEXT.test(f)) continue;
    const text = readFileSync(f, "utf8");
    const lines = leaksIn(text);
    if (lines.length) errors.push(`Rastro de la marca de origen en ${rel}:${lines.slice(0, 5).join(",")}${lines.length > 5 ? "…" : ""}`);
  }

  // 7) El config de la marca es coherente con lo que sale tras `replace`.
  const C = await import(pathToFileURL(join(outDir, "api/_lib/config.js")).href + "?b=" + Date.now());
  const cfg = brand.config;
  const chk = (ok, m) => ok || errors.push("Config incoherente: " + m);
  chk(C.BUSINESS.name === brand.name, `BUSINESS.name «${C.BUSINESS.name}» ≠ «${brand.name}»`);
  chk(C.BUSINESS.short === brand.short, `BUSINESS.short «${C.BUSINESS.short}» ≠ «${brand.short}»`);
  const ids = C.PROVIDERS.map((p) => p.id);
  chk(JSON.stringify(ids) === JSON.stringify(cfg.PROVIDERS.map((p) => p.id)), "PROVIDERS");
  chk(Object.keys(C.COMMISSION).every((k) => ids.includes(k)), "COMMISSION con un barbero que no existe");
  chk(C.SERVICES.every((s) => (s.providers || []).every((p) => ids.includes(p))), "un servicio nombra a un barbero que no existe");
  chk(C.TRAINING.teacher === ids[0], "TRAINING.teacher no es el dueño");
  chk(C.SHOP.name === cfg.SHOP.name, "SHOP.name");
  chk(C.MEMBERSHIP.plans.length === 1 && C.MEMBERSHIP.plans[0].id === cfg.MEMBERSHIP.plans[0].id, "MEMBERSHIP.plans");
  chk(C.SERVICES.length === 5, "SERVICES: no coinciden los ids de la app");

  if (errors.length) throw new Error(errors.join("\n"));
  return { outDir, missing, assets: [...need.keys()].sort() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (args.length !== 2) {
    console.error("Uso: node scripts/build-brand.js <marca> <carpeta> [--allow-missing-assets]");
    process.exit(2);
  }
  build(args[0], args[1], { allowMissingAssets: process.argv.includes("--allow-missing-assets") })
    .then((r) => console.log(`Listo: ${r.outDir}` + (r.missing.length ? ` (faltan ${r.missing.length} imágenes, permitido)` : "")))
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
