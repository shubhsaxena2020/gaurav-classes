import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { and, eq } from "drizzle-orm";
import { extractText, getDocumentProxy } from "unpdf";
import { createTestDb, type DB } from "@/db";
import { batchTeachers } from "@/db/schema";
import { harnessArtifactBudget, harnessArtifacts } from "@/db/harness/artifacts";
import { DEMO_IDS } from "@/db/seed";
import { newRunId } from "@/server/harness/core/ids";
import type { ArtifactManifest, AuthorityLoader } from "@/server/harness/core/contract";
import { checkDocSpecSize, DocSpecTooLarge, parseDocSpec, type DocSpec } from "@/server/harness/artifacts/docspec";
import { LIMITS } from "@/server/harness/artifacts/limits";
import { memoryBucket } from "@/server/harness/artifacts/bucket";
import { createArtifact } from "@/server/harness/artifacts/service";
import { BudgetExhausted, purgeArtifacts, readForDownload, saveArtifact } from "@/server/harness/artifacts/store";
import { loadAuthorityFromDb } from "@/server/harness/artifacts/acl";
import tool from "@/server/harness/tools/artifact-create.tool";
import { validateTool } from "@/server/harness/core/registry";
import { fakeCtx } from "@/server/harness/test-kit";
import { neutralise } from "@/server/harness/artifacts/render/csv";

const SQL = readFileSync(resolve(__dirname, "../../../drizzle/harness/h03_artifacts.sql"), "utf8");

let db: DB;
const teacherMath = DEMO_IDS.teacherMath;
const teacherEnglish = DEMO_IDS.teacherEnglish;
let loader: AuthorityLoader;

beforeAll(async () => {
  db = await createTestDb("multi");
  await (db as unknown as { $client: { exec(s: string): Promise<unknown> } }).$client.exec(SQL);
  loader = loadAuthorityFromDb(db);
});

const demoSpec = (): DocSpec => ({
  v: 1,
  title: "Class 10 Maths Unit Test",
  subtitle: "Algebra and Geometry",
  footer: "Gaurav Classes",
  confidentiality: "Internal. Do not forward.",
  blocks: [
    { type: "heading", level: 1, text: "Section A" },
    { type: "paragraph", text: "Answer every question. Show your working." },
    { type: "list", ordered: true, items: ["Read the paper", "Write neatly"] },
    { type: "question", kind: "mcq", text: "What is 12 x 12?", options: ["124", "144", "154", "164"], key: "B", solution: "12 x 12 = 144", marks: 2 },
    { type: "question", kind: "numeric", text: "Solve 3x + 2 = 11.", options: [], key: "3", marks: 3 },
    { type: "math", latex: "x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}" },
    { type: "table", caption: "Marks scheme", columns: ["Section", "Marks"], rows: [["A", 20], ["B", 30], ["=cmd|' /C calc'!A0", "=1+1"]] },
    { type: "chart", kind: "bar", title: "Class average", labels: ["Test 1", "Test 2"], series: [{ name: "Maths", values: [62, 71] }] },
  ],
});

const manifest = (over: Partial<Omit<ArtifactManifest, "artifactId" | "expiresAt">> = {}) => ({
  ownerActorId: teacherMath,
  runId: newRunId(),
  purpose: "paper_pack",
  sensitivity: "D1" as const,
  acl: { kind: "actors" as const, actorIds: [teacherMath, DEMO_IDS.adminGeeta] },
  tainted: false,
  requires: [] as string[],
  ...over,
});

async function pdfText(bytes: Buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: false });
  return { pages: text as string[], pageCount: pdf.numPages };
}
const parseCsv = (s: string): string[][] => {
  const rows: string[][] = [];
  let row: string[] = [], cur = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"' && s[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n") { row.push(cur.replace(/\r$/, "")); rows.push(row); row = []; cur = ""; }
    else cur += c;
  }
  return rows;
};

describe("rendering round-trip", () => {
  it("PDF of a demo report carries the content, with keys only for the teacher", async () => {
    const bucket = memoryBucket();
    const ref = await createArtifact(db, bucket, { spec: demoSpec(), kind: "pdf", audience: "student", name: "Unit test", manifest: manifest() });
    const bytes = [...bucket.objects.values()][0];
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const { pages, pageCount } = await pdfText(bytes);
    const all = pages.join("\n");
    expect(pageCount).toBe(1);
    for (const needle of ["Class 10 Maths Unit Test", "Algebra and Geometry", "Section A", "What is 12 x 12?", "(B) 144", "Solve 3x + 2 = 11.", "Marks scheme", "Class average", "Page 1 of 1", "Internal. Do not forward."]) expect(all).toContain(needle);
    expect(all).not.toContain("Answer: B");
    expect(all).not.toContain("12 x 12 = 144");
    expect(ref.bytes).toBe(bytes.length);
    const tb = memoryBucket();
    await createArtifact(db, tb, { spec: demoSpec(), kind: "pdf", audience: "teacher", name: "Key", manifest: manifest() });
    const t = (await pdfText([...tb.objects.values()][0])).pages.join("\n");
    expect(t).toContain("Answer: B");
    expect(t).toContain("Solution: 12 x 12 = 144");
  });

  it("CSV of the same report round-trips and neutralises formulas", async () => {
    const bucket = memoryBucket();
    await createArtifact(db, bucket, { spec: demoSpec(), kind: "csv", audience: "teacher", name: "Report", manifest: manifest() });
    const csv = [...bucket.objects.values()][0].toString("utf8").replace(/^\ufeff/, "");
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(["Class 10 Maths Unit Test"]);
    expect(rows).toContainEqual(["Section", "Marks"]);
    expect(rows).toContainEqual(["A", "20"]);
    expect(rows).toContainEqual(["B", "30"]);
    expect(rows).toContainEqual(["Maths".replace("Maths", "Test 1"), "62"]);
    expect(rows.some((r) => r[2] === "What is 12 x 12?" && r[3] === "124" && r[7] === "2" && r[8] === "B")).toBe(true);
    // No cell may begin with a formula trigger.
    for (const r of rows) for (const c of r) expect(/^[=+\-@\t\r]/.test(c)).toBe(false);
    expect(rows).toContainEqual(["A", "20"]);
    expect(rows.some((r) => r[0] === "'=cmd|' /C calc'!A0" && r[1] === "'=1+1")).toBe(true);
  });

  it("neutralise handles lookalike and padded triggers", () => {
    for (const s of ["=1+1", "+1", "-1+2", "@SUM(A1)", "\t=x", "\r=x", "\uff1d1", " =1", "\u200b=1"]) expect(neutralise(s).startsWith("'")).toBe(true);
    expect(neutralise("Plain text")).toBe("Plain text");
  });

  it("stress DocSpecs render within margins without error (60 questions, long options, wide table, long token)", async () => {
    const long = "w".repeat(280);
    const spec: DocSpec = {
      v: 1, title: "Stress", blocks: [
        ...Array.from({ length: 60 }, (_, i): DocSpec["blocks"][number] => ({ type: "question", kind: "mcq", text: `Question ${i + 1} ${"lorem ipsum ".repeat(12)}`, options: ["short", "a much longer option ".repeat(6), long, "d"], marks: 1 })),
        { type: "table", columns: Array.from({ length: 12 }, (_, i) => `Col ${i}`), rows: Array.from({ length: 30 }, () => Array.from({ length: 12 }, () => long.slice(0, 40))) },
      ],
    };
    const bucket = memoryBucket();
    const t0 = Date.now();
    await createArtifact(db, bucket, { spec, kind: "pdf", name: "Stress", manifest: manifest({ ownerActorId: teacherEnglish, acl: { kind: "actors", actorIds: [teacherEnglish] } }) });
    const { pageCount, pages } = await pdfText([...bucket.objects.values()][0]);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(pageCount).toBeGreaterThan(3);
    expect(pages.join("\n")).toContain("Question 60");
  });
});

describe("limits before expensive work (H-12)", () => {
  it("rejects an oversized DocSpec before any renderer or storage work", async () => {
    const bucket = memoryBucket();
    const before = await db.select().from(harnessArtifactBudget);
    const huge = { v: 1, title: "x", blocks: [{ type: "paragraph", text: "a".repeat(LIMITS.textChars) }] } as unknown as DocSpec;
    huge.blocks = Array.from({ length: 80 }, () => ({ type: "paragraph", text: "a".repeat(LIMITS.textChars) })) as DocSpec["blocks"];
    await expect(createArtifact(db, bucket, { spec: huge, kind: "pdf", name: "x", manifest: manifest() })).rejects.toBeInstanceOf(DocSpecTooLarge);
    await expect(createArtifact(db, bucket, { spec: JSON.stringify(huge), kind: "pdf", name: "x", manifest: manifest() })).rejects.toBeInstanceOf(DocSpecTooLarge);
    expect(bucket.objects.size).toBe(0);
    expect(await db.select().from(harnessArtifactBudget)).toEqual(before);
  });
  it("rejects too many blocks, rows, cells and questions", () => {
    const blocks = Array.from({ length: LIMITS.blocks + 1 }, () => ({ type: "page_break" }));
    expect(() => checkDocSpecSize({ v: 1, title: "t", blocks })).toThrow(DocSpecTooLarge);
    expect(() => checkDocSpecSize({ blocks: [{ type: "table", columns: ["a"], rows: Array.from({ length: LIMITS.tableRows + 1 }, () => ["x"]) }] })).toThrow(DocSpecTooLarge);
    expect(() => checkDocSpecSize({ blocks: Array.from({ length: LIMITS.questions + 1 }, () => ({ type: "question", text: "q" })) })).toThrow(DocSpecTooLarge);
    expect(() => checkDocSpecSize("{not json")).toThrow(DocSpecTooLarge);
  });
  it("validates shape and refuses control characters", () => {
    expect(() => parseDocSpec({ v: 1, title: "t", blocks: [{ type: "paragraph", text: "bad\u0000" }] })).toThrow();
    expect(() => parseDocSpec({ v: 1, title: "t", blocks: [{ type: "image", artifactId: "http://evil/x", alt: "a" }] })).toThrow();
    expect(() => parseDocSpec({ v: 1, title: "t", blocks: [{ type: "script", text: "x" }] })).toThrow();
  });
});

describe("byte budget (H-10)", () => {
  it("an exhausted retained budget blocks the save, writes nothing and leaves counters alone", async () => {
    await db.update(harnessArtifactBudget).set({ capBytes: 1 }).where(eq(harnessArtifactBudget.id, "global"));
    const bucket = memoryBucket();
    const rowsBefore = (await db.select().from(harnessArtifacts)).length;
    await expect(createArtifact(db, bucket, { spec: demoSpec(), kind: "csv", name: "x", manifest: manifest() })).rejects.toBeInstanceOf(BudgetExhausted);
    expect(bucket.objects.size).toBe(0);
    expect((await db.select().from(harnessArtifacts)).length).toBe(rowsBefore);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
  });
  it("concurrent saves cannot both pass a budget that fits one", async () => {
    const bytes = Buffer.from("a,b\r\n1,2\r\n");
    const [b] = await db.select().from(harnessArtifactBudget);
    await db.update(harnessArtifactBudget).set({ capBytes: b.retainedBytes + bytes.length + 2 }).where(eq(harnessArtifactBudget.id, "global"));
    const bucket = memoryBucket();
    const res = await Promise.allSettled([1, 2, 3].map(() => saveArtifact(db, bucket, { kind: "csv", bytes, name: "c", manifest: manifest() })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(res.filter((r) => r.status === "rejected")).toHaveLength(2);
    expect(bucket.objects.size).toBe(1);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
  });
  it("a per-actor quota stops one user taking the whole budget", async () => {
    const actor = DEMO_IDS.teacherCommerce;
    const bucket = memoryBucket();
    const m = manifest({ ownerActorId: actor, acl: { kind: "actors", actorIds: [actor] } });
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes * 10 }).where(eq(harnessArtifactBudget.id, "global"));
    const big = Buffer.alloc(LIMITS.artifactBytes - 10, 97);
    const n = Math.floor(LIMITS.perActorBytes / big.length);
    for (let i = 0; i < n; i++) await saveArtifact(db, bucket, { kind: "csv", bytes: big, name: "big", manifest: m });
    await expect(saveArtifact(db, bucket, { kind: "csv", bytes: big, name: "big", manifest: m })).rejects.toMatchObject({ which: "actor" });
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
  });
  it("purge returns bytes only after the object delete succeeded, and skips pinned", async () => {
    const bucket = memoryBucket();
    const a = await saveArtifact(db, bucket, { kind: "csv", bytes: Buffer.from("x,y\r\n"), name: "old", manifest: manifest({ ownerActorId: teacherEnglish, acl: { kind: "actors", actorIds: [teacherEnglish] } }), }, new Date("2026-01-01T00:00:00Z"));
    const p = await saveArtifact(db, bucket, { kind: "csv", bytes: Buffer.from("p,q\r\n"), name: "pinned", pinned: true, manifest: manifest({ ownerActorId: teacherEnglish, acl: { kind: "actors", actorIds: [teacherEnglish] } }) }, new Date("2026-01-01T00:00:00Z"));
    const retained = async () => (await db.select().from(harnessArtifactBudget))[0].retainedBytes;
    const r0 = await retained();
    bucket.failNextDelete = true;
    expect(await purgeArtifacts(db, bucket, new Date("2026-06-01T00:00:00Z"))).toMatchObject({ purged: 0, failed: 1 });
    expect(await retained()).toBe(r0);
    expect((await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId)))[0].status).toBe("purge_pending");
    expect(await purgeArtifacts(db, bucket, new Date("2026-06-01T00:00:00Z"))).toMatchObject({ purged: 1, failed: 0 });
    expect(await retained()).toBe(r0 - a.bytes);
    expect(bucket.objects.size).toBe(1);
    expect((await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, p.artifactId)))[0].status).toBe("ready");
  });
});

describe("session-gated delivery and revocation (C-03)", () => {
  async function seeded(over: Parameters<typeof manifest>[0] = {}) {
    const bucket = memoryBucket();
    const ref = await createArtifact(db, bucket, { spec: demoSpec(), kind: "pdf", name: "Paper", manifest: manifest(over) });
    return { bucket, ref };
  }
  it("the owner and a listed admin can download; the object name is generic", async () => {
    const { bucket, ref } = await seeded();
    const own = await readForDownload(db, bucket, loader, teacherMath, ref.artifactId);
    expect(own.ok).toBe(true);
    if (own.ok) {
      expect(own.filename).toMatch(/^document-[0-9a-f]{8}\.pdf$/);
      expect(own.contentType).toBe("application/pdf");
    }
    expect((await readForDownload(db, bucket, loader, DEMO_IDS.adminGeeta, ref.artifactId)).ok).toBe(true);
  });
  it("a user without rights is denied (not in ACL, wrong role, unknown id, unknown actor)", async () => {
    const { bucket, ref } = await seeded();
    expect(await readForDownload(db, bucket, loader, teacherEnglish, ref.artifactId)).toEqual({ ok: false, why: "not_in_acl" });
    expect(await readForDownload(db, bucket, loader, DEMO_IDS.student, ref.artifactId)).toMatchObject({ ok: false });
    expect(await readForDownload(db, bucket, loader, DEMO_IDS.parent, ref.artifactId)).toMatchObject({ ok: false });
    expect(await readForDownload(db, bucket, loader, "00000000-0000-4000-8000-0000000fffff", ref.artifactId)).toEqual({ ok: false, why: "no_authority" });
    expect(await readForDownload(db, bucket, loader, teacherMath, "art_00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, why: "not_found" });
  });
  it("a student in the ACL is still denied by role (no harness access for students)", async () => {
    const { bucket, ref } = await seeded({ acl: { kind: "actors", actorIds: [teacherMath, DEMO_IDS.student] } });
    expect(await readForDownload(db, bucket, loader, DEMO_IDS.student, ref.artifactId)).toEqual({ ok: false, why: "permission" });
  });
  it("revoking a teacher's batch blocks later downloads", async () => {
    const batchId = DEMO_IDS.batchGnMaths10;
    const { bucket, ref } = await seeded({ requires: [`batch:${batchId}`] });
    expect((await readForDownload(db, bucket, loader, teacherMath, ref.artifactId)).ok).toBe(true);
    await db.delete(batchTeachers).where(and(eq(batchTeachers.batchId, batchId), eq(batchTeachers.teacherId, teacherMath)));
    expect(await readForDownload(db, bucket, loader, teacherMath, ref.artifactId)).toEqual({ ok: false, why: "right_revoked" });
    // the owner's own bytes are untouched: access, not data, was revoked
    expect(bucket.objects.size).toBe(1);
  });
  it("an unknown right kind fails closed", async () => {
    const { bucket, ref } = await seeded({ requires: ["student:00000000-0000-4000-8000-000000000021"] });
    expect(await readForDownload(db, bucket, loader, teacherMath, ref.artifactId)).toEqual({ ok: false, why: "right_revoked" });
  });
  it("a deactivated account and an expired artifact are denied", async () => {
    const { bucket, ref } = await seeded();
    const off: AuthorityLoader = async (id) => ({ ...(await loader(id))!, active: false });
    expect(await readForDownload(db, bucket, off, teacherMath, ref.artifactId)).toEqual({ ok: false, why: "inactive" });
    const exp = await readForDownload(db, bucket, loader, teacherMath, ref.artifactId, new Date(Date.now() + 365 * 86400_000));
    expect(exp).toEqual({ ok: false, why: "expired" });
  });
  it("rejects structurally unsafe manifests (role-wide D2, D3 > 24h, owner missing from ACL)", async () => {
    const bucket = memoryBucket();
    const bytes = Buffer.from("a\r\n");
    await expect(saveArtifact(db, bucket, { kind: "csv", bytes, name: "x", manifest: manifest({ sensitivity: "D2", acl: { kind: "role", role: "teacher" } }) })).rejects.toThrow(/role-wide/);
    await expect(saveArtifact(db, bucket, { kind: "csv", bytes, name: "x", manifest: manifest({ sensitivity: "D3" }) })).rejects.toThrow(/24 hours/);
    await expect(saveArtifact(db, bucket, { kind: "csv", bytes, name: "x", manifest: manifest({ acl: { kind: "actors", actorIds: [DEMO_IDS.adminGeeta] } }) })).rejects.toThrow(/owner/);
    expect(bucket.objects.size).toBe(0);
  });
  it("a failed object write releases the reservation once the object is confirmed absent", async () => {
    const bucket = memoryBucket();
    const r0 = (await db.select().from(harnessArtifactBudget))[0].retainedBytes;
    bucket.failNextPut = true;
    await expect(saveArtifact(db, bucket, { kind: "csv", bytes: Buffer.from("a\r\n"), name: "x", manifest: manifest() })).rejects.toThrow(/put failed/);
    expect((await db.select().from(harnessArtifactBudget))[0].retainedBytes).toBe(r0);
  });
});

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

describe("artifact_create_document tool", () => {
  it("passes the registry lint (bounded outputs, known permission, declared effects)", () => {
    expect(validateTool(tool)).toEqual([]);
    expect(tool.capability).toBe("write_artifact");
  });
  it("rejects an oversized spec at the input schema, before run", () => {
    const big = { v: 1, title: "t", blocks: Array.from({ length: LIMITS.blocks + 1 }, () => ({ type: "page_break" })) };
    expect(tool.input.safeParse({ spec: big, kind: "pdf", name: "x" }).success).toBe(false);
    expect(tool.input.safeParse({ spec: demoSpec(), kind: "pdf", name: "x" }).success).toBe(true);
    expect(tool.input.safeParse({ spec: demoSpec(), kind: "docx", name: "x" }).success).toBe(false);
  });
  it("needs a run id", async () => {
    await expect(Promise.resolve(tool.run(fakeCtx(), tool.input.parse({ spec: demoSpec(), kind: "csv", name: "x" })))).rejects.toThrow(/run id/);
  });
});
