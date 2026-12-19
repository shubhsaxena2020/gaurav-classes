import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";

describe("bundle isolation (H-11): no renderer on non-artifact paths", () => {
  const root = resolve(__dirname, "../../../src");
  const HEAVY = ["pdf-lib", "@react-pdf/renderer", "docx", "exceljs", "pptxgenjs", "vega", "vega-lite", "@resvg/resvg-wasm", "katex", "quickjs-emscripten", "tesseract.js", "mammoth"];
  const STATIC_IMPORT = /(?:^|\n)\s*(?:import|export)\s[^'"`;]*?from\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']/g;
  const resolveSpec = (from: string, spec: string): string | null => {
    const base = spec.startsWith("@/") ? join(root, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
    if (!base) return null;
    for (const c of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) { try { if (statSync(c).isFile()) return c; } catch {} }
    return null;
  };
  /** Files and packages reachable through STATIC imports only (dynamic import() is the lazy boundary). */
  function reach(entry: string) {
    const seen = new Set<string>(), pkgs = new Set<string>(), q = [entry];
    while (q.length) {
      const f = q.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(STATIC_IMPORT)) {
        const spec = (m[1] ?? m[2])!;
        const r = resolveSpec(f, spec);
        if (r) q.push(r); else pkgs.add(spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);
      }
    }
    return { seen, pkgs };
  }
  const art = (p: string) => join(root, "server/harness/artifacts", p);
  const render = (f: string) => f.replace(/\\/g, "/").includes("/artifacts/render/") && !/render\/index\.ts$/.test(f.replace(/\\/g, "/"));

  it.each([
    ["core contract", join(root, "server/harness/core/contract.ts")],
    ["core tool", join(root, "server/harness/core/tool.ts")],
    ["docspec", art("docspec.ts")],
    ["store (download/purge path)", art("store.ts")],
    ["acl", art("acl.ts")],
    ["stage", art("stage.ts")],
    ["delivery", art("delivery.ts")],
    ["bucket", art("bucket.ts")],
    ["runtime", art("runtime.ts")],
    ["download route", join(root, "app/api/harness/artifacts/[id]/route.ts")],
    ["service (create path) reaches only the lazy render index", art("service.ts")],
    ["artifact tool (statically imported by the tool manifest)", join(root, "server/harness/tools/artifact-create.tool.ts")],
  ])("%s statically reaches no renderer module and no heavy library", (_n, entry) => {
    const { seen, pkgs } = reach(entry);
    expect([...seen].filter(render)).toEqual([]);
    expect(HEAVY.filter((h) => pkgs.has(h))).toEqual([]);
  });

  it("each renderer is reachable only through a dynamic import in render/index.ts", () => {
    const src = readFileSync(art("render/index.ts"), "utf8");
    for (const r of ["csv", "html", "pdf"]) expect(src).toMatch(new RegExp(`await import\\("\\./${r}"\\)`));
    expect(src).not.toMatch(/^import .*from "\.\/(csv|html|pdf)"/m);
    const files = readdirSync(art("render"));
    expect(files.sort()).toEqual(["common.ts", "csv.ts", "html.ts", "index.ts", "pdf.ts"]);
  });
});
