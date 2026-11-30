import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// isPastEnd vive en panel.js (script de navegador): se extrae del archivo.
const src = fs.readFileSync(path.join(__dirname, "..", "panel.js"), "utf8");
const m = src.match(/function isPastEnd\([\s\S]*?\n\}/);
assert.ok(m, "isPastEnd no encontrada en panel.js");
const hm = (t) => {
  const [h, mi] = t.split(":").map(Number);
  return h * 60 + mi;
};
const isPastEnd = new Function("hm", m[0] + "; return isPastEnd;")(hm);

const NOW = "2026-11-30",
  MIN = hm("12:00");
test("acabó hace 1 min: pasada", () => assert.equal(isPastEnd(NOW, "11:59", NOW, MIN), true));
test("en curso: no pasada", () => assert.equal(isPastEnd(NOW, "12:30", NOW, MIN), false));
test("mañana: no pasada", () => assert.equal(isPastEnd("2026-12-01", "09:00", NOW, MIN), false));
test("ayer: pasada", () => assert.equal(isPastEnd("2026-11-29", "23:00", NOW, MIN), true));
test("fin == ahora: pasada", () => assert.equal(isPastEnd(NOW, "12:00", NOW, MIN), true));
