import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildManifest, findToolFiles, main, OUT_FILE, TOOLS_DIR } from "../../../scripts/gen-tool-manifest";

describe("gen-tool-manifest", () => {
  it("is deterministic and order-independent", () => {
    const a = buildManifest(["b/x.tool.ts", "a.tool.ts"]);
    expect(a).toBe(buildManifest(["a.tool.ts", "b/x.tool.ts"]));
    expect(a).toContain('"./a.tool"');
    expect(a.indexOf("./a.tool")).toBeLessThan(a.indexOf("./b/x.tool"));
    expect(a).not.toMatch(/20\d\d-\d\d-\d\d/);
  });
  it("empty manifest still exports an empty list", () => {
    expect(buildManifest([])).toContain("export const manifestTools");
  });
  it("finds only *.tool.ts, recursively, sorted, with posix paths", () => {
    const root = mkdtempSync(join(tmpdir(), "mf-"));
    mkdirSync(join(root, "sub"));
    for (const f of ["z.tool.ts", "sub/a.tool.ts", "plain.ts", "x.tool.tsx", "tools.generated.ts"]) writeFileSync(join(root, f), "export {}");
    expect(findToolFiles(root)).toEqual(["sub/a.tool.ts", "z.tool.ts"]);
  });
  it("main() writes the same file twice", () => {
    const cwd = mkdtempSync(join(tmpdir(), "mf2-"));
    mkdirSync(join(cwd, TOOLS_DIR), { recursive: true });
    writeFileSync(join(cwd, TOOLS_DIR, "q.tool.ts"), "export default {}");
    expect(main(cwd)).toBe(1);
    const one = readFileSync(join(cwd, OUT_FILE), "utf8");
    main(cwd);
    expect(readFileSync(join(cwd, OUT_FILE), "utf8")).toBe(one);
  });
});
