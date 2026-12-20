// After `next build`: traced (deployable) bytes per route function from .next/**/*.nft.json (H-11).
// Usage: node src/server/harness/artifacts/measure/trace-size.mjs [filter]  -> JSON lines, plus which routes trace a heavy library.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = process.cwd();
const filter = process.argv[2] ?? "";
const HEAVY = ["pdf-lib", "@react-pdf", "node_modules/docx/", "exceljs", "pptxgenjs", "node_modules/vega/", "vega-lite", "resvg-wasm", "katex", "quickjs", "tesseract", "mammoth"];
const walk = (d, out = []) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".nft.json")) out.push(p);
  }
  return out;
};
const size = (f) => { try { return statSync(f).size; } catch { return 0; } };
const rows = [];
for (const nft of walk(join(root, ".next", "server", "app"))) {
  const rel = nft.slice(join(root, ".next", "server", "app").length).replace(/\\/g, "/").replace(/\/route\.js\.nft\.json$|\/page\.js\.nft\.json$/, "");
  if (filter && !rel.includes(filter)) continue;
  const files = JSON.parse(readFileSync(nft, "utf8")).files.map((f) => resolve(dirname(nft), f));
  const uniq = [...new Set(files)];
  const bytes = uniq.reduce((n, f) => n + size(f), 0);
  const heavy = HEAVY.filter((h) => uniq.some((f) => f.replace(/\\/g, "/").includes(h)));
  rows.push({ route: rel, files: uniq.length, mb: +(bytes / 1048576).toFixed(2), heavy });
}
rows.sort((a, b) => b.mb - a.mb);
for (const r of rows) console.log(JSON.stringify(r));
if (!existsSync(join(root, ".next"))) console.error("no .next directory: run next build first");
