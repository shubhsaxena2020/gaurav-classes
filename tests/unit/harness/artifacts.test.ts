import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { harnessArtifactBudget, harnessArtifacts } from "@/db/harness/artifacts";
import type { AuthorityLoader } from "@/server/harness/core/contract";
import { checkDocSpecSize, DocSpecTooLarge, parseDocSpec, type DocSpec } from "@/server/harness/artifacts/docspec";
import { LIMITS } from "@/server/harness/artifacts/limits";
import { memoryBucket, singleBucket, type ArtifactBucket } from "@/server/harness/artifacts/bucket";
import { createArtifact, markingFor } from "@/server/harness/artifacts/service";
import { ArtifactCancelled, BudgetExhausted, purgeArtifacts, readForDownload, saveArtifact } from "@/server/harness/artifacts/store";
import { stageManifest, StagingDenied } from "@/server/harness/artifacts/stage";
import { renderStats } from "@/server/harness/artifacts/render";
import { neutralise } from "@/server/harness/artifacts/render/csv";
import tool from "@/server/harness/tools/artifact-create.tool";
import { validateTool } from "@/server/harness/core/registry";
import { fakeCtx } from "@/server/harness/test-kit";
import { demoSpec, freshDb, ids, ledger, parseCsv, pdfRuns, pdfText, SQL_FILE, stage, STABLE_BATCH } from "./artifacts-helpers";

let db: DB;
let loader: AuthorityLoader;
const teacherMath = ids.teacherMath;

beforeAll(async () => {
  ({ db, loader } = await freshDb());
});
afterEach(async () => {
  const l = await ledger(db);
  expect(l.retained).toBe(l.rows); // quota never drifts from the rows that hold objects
});

const make = async (bucket: ArtifactBucket, kind: "pdf" | "csv" | "html" = "pdf", o: Parameters<typeof stage>[2] = {}, spec: unknown = demoSpec(), extra: { effectKey?: string; pinDays?: number } = {}) =>
  createArtifact(db, bucket, { spec, kind, name: "Unit test", manifest: await stage(db, loader, o), ...extra });
const first = (b: ReturnType<typeof memoryBucket>) => [...b.objects.values()][0];
const FAR = () => new Date(Date.now() + 400 * 86400_000);

describe("rendering round-trip", () => {
  it("PDF: a paper carries the content and never the key; the key kind carries answers (separately enforced content kinds)", async () => {
    const pb = memoryBucket();
    await make(pb, "pdf", { contentKind: "paper" });
    const { pages, pageCount } = await pdfText(first(pb));
    const all = pages.join("\n");
    expect(first(pb).subarray(0, 5).toString()).toBe("%PDF-");
    expect(pageCount).toBe(1);
    for (const needle of ["Class 10 Maths Unit Test", "What is 12 x 12?", "(B) 144", "Page 1 of 1"]) expect(all).toContain(needle);
    expect(all).not.toContain("Answer: B");
    expect(all).not.toContain("12 x 12 = 144");
    const kb = memoryBucket();
    await make(kb, "pdf", { contentKind: "key" });
    const t = (await pdfText(first(kb))).pages.join("\n");
    expect(t).toContain("Answer: B");
    expect(t).toContain("Solution: 12 x 12 = 144");
    expect(t).toContain("Answer key: teachers only");
  });

  it("every format carries the code-owned marking (H3-16)", async () => {
    for (const kind of ["pdf", "csv", "html"] as const) {
      const b = memoryBucket();
      await make(b, kind, { contentKind: "paper" });
      const txt = kind === "pdf" ? (await pdfText(first(b))).pages.join("\n") : first(b).toString("utf8");
      expect(txt).toContain("Gaurav Classes. Internal. Prepared by the assistant for authorised staff only");
    }
    expect(markingFor({ sensitivity: "D2", contentKind: "report" })).toContain("Private and confidential");
  });

  it("CSV round-trips, quotes every text field and neutralises formulas", async () => {
    const bucket = memoryBucket();
    await make(bucket, "csv");
    const csv = first(bucket).toString("utf8").replace(/^\ufeff/, "");
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(["Class 10 Maths Unit Test"]);
    expect(rows).toContainEqual(["Section", "Marks"]);
    expect(rows).toContainEqual(["A", "20"]);
    expect(rows).toContainEqual(["Test 1", "62"]);
    expect(rows.some((r) => r[2] === "What is 12 x 12?" && r[3] === "124" && r[11] === "2" && r[12] === undefined)).toBe(true); // student audience: no key columns
    const kb = memoryBucket();
    await make(kb, "csv", { contentKind: "key" });
    expect(parseCsv(first(kb).toString("utf8").replace(/^\ufeff/, "")).some((r) => r[2] === "What is 12 x 12?" && r[3] === "124" && r[11] === "2" && r[12] === "B" && r[13] === "12 x 12 = 144")).toBe(true);
    for (const r of rows) for (const c of r) expect(/^[=+\-@\t\r]/.test(c)).toBe(false);
    expect(rows.some((r) => r[0] === "'=cmd|' /C calc'!A0" && r[1] === "'=1+1")).toBe(true);
    expect(csv.split("\r\n")[0]).toBe('"Class 10 Maths Unit Test"');
  });

  it("H3-11: a five-option question exports every option, the key and the solution (teacher only)", async () => {
    const qs = [{ body: "Pick", options: ["a", "b", "c", "d", "e"], answer: "E", explanation: "because e", marks: 1 }];
    const bucket = memoryBucket();
    await make(bucket, "csv", { contentKind: "key", qs });
    const rows = parseCsv(first(bucket).toString("utf8").replace(/^\ufeff/, ""));
    const q = rows.find((r) => r[2] === "Pick")!;
    expect(q.slice(3, 11)).toEqual(["a", "b", "c", "d", "e", "", "", ""]);
    expect(q[12]).toBe("E");
    expect(q[13]).toBe("because e");
    const sb = memoryBucket();
    await make(sb, "csv", { contentKind: "paper", qs });
    expect(first(sb).toString("utf8")).not.toContain("because e");
  });

  it("H3-09: leading line breaks, ignorable prefixes and alternate-delimiter importers cannot expose a formula", async () => {
    for (const s of ["=1+1", "+1", "-1+2", "@SUM(A1)", "\t=x", "\r=x", "\n=x", "\n\n=cmd", "\u00a0=x", "\u2028=x", "\u00ad=x", "\u061c=x", "\uff1d1", " =1", "\u200b=1", "\ufeff=1"]) expect(neutralise(s).startsWith("'")).toBe(true);
    expect(neutralise("Plain text")).toBe("Plain text");
    const spec: DocSpec = { v: 1, title: "T", blocks: [{ type: "table", columns: ["a;b", "c"], rows: [['\n=HYPERLINK("x")', "x;=1+1;y"], ["ok", "=2"]] }] };
    const bucket = memoryBucket();
    await make(bucket, "csv", {}, spec);
    const csv = first(bucket).toString("utf8").replace(/^\ufeff/, "");
    for (const sep of [",", ";"]) for (const r of parseCsv(csv, sep)) for (const c of r) expect(/^[=+\-@\t\r\n]/.test(c)).toBe(false);
  });

  it("H3-10: an over-tall table row splits across pages with the header repeated; a long footer cannot remove the marking; nothing leaves the margins", async () => {
    const cell = Array.from({ length: 120 }, (_, i) => (i === 119 ? "last" : "x")).join("\n");
    const spec: DocSpec = { v: 1, title: "Tall", header: "Header\nwith break", footer: "F".repeat(280) + "\nsecond line", blocks: [{ type: "table", columns: ["Col A", "Col B"], rows: [[cell, "x"], ["end", "end"]] }] };
    const bucket = memoryBucket();
    await make(bucket, "pdf", {}, spec);
    const runs = await pdfRuns(first(bucket));
    const text = runs.map((r) => r.str).join(" ");
    expect(runs.every((r) => r.y >= 20 && r.y <= 842)).toBe(true);
    const body = runs.filter((r) => !/^(Gaurav Classes\.|Page \d|F{20}|Header)/.test(r.str));
    expect(body.every((r) => r.y >= 50)).toBe(true);
    expect(runs.every((r) => r.x >= 49 && r.x <= 546)).toBe(true);
    expect(text).toContain("Gaurav Classes. Internal.");
    expect(text).toContain("last");
    expect(runs.filter((r) => r.str === "Col A").length).toBeGreaterThanOrEqual(2);
  });

  it("stress DocSpecs render without error within a time budget (60 questions, long options, wide table, long token)", async () => {
    const long = "w".repeat(280);
    const spec: DocSpec = {
      v: 1, title: "Stress", blocks: [
        ...Array.from({ length: 60 }, (_, i): DocSpec["blocks"][number] => ({ type: "question", kind: "mcq", text: `Question ${i + 1} ${"lorem ipsum ".repeat(12)}`, options: ["short", "a much longer option ".repeat(6), long, "d"], marks: 1 })),
        { type: "table", columns: Array.from({ length: 12 }, (_, i) => `Col ${i}`), rows: Array.from({ length: 30 }, () => Array.from({ length: 12 }, () => long.slice(0, 40))) },
      ],
    };
    const bucket = memoryBucket();
    const t0 = Date.now();
    await make(bucket, "pdf", { actor: ids.teacherPhysics }, spec);
    expect(Date.now() - t0).toBeLessThan(10_000);
    const { pageCount, pages } = await pdfText(first(bucket));
    expect(pageCount).toBeGreaterThan(3);
    expect(pages.join("\n")).toContain("Question 60");
  });
});

describe("limits before expensive work (H-12, H3-07, H3-15)", () => {
  it("rejects an oversized DocSpec before any renderer or storage work", async () => {
    const bucket = memoryBucket();
    const before = await ledger(db);
    const started = renderStats.started;
    const huge = { v: 1, title: "x", blocks: Array.from({ length: 80 }, () => ({ type: "paragraph", text: "a".repeat(LIMITS.textChars) })) };
    await expect(make(bucket, "pdf", {}, huge)).rejects.toBeInstanceOf(DocSpecTooLarge);
    await expect(make(bucket, "pdf", {}, JSON.stringify(huge))).rejects.toBeInstanceOf(DocSpecTooLarge);
    expect(bucket.objects.size).toBe(0);
    expect(renderStats.started).toBe(started);
    expect(await ledger(db)).toEqual(before);
  });
  it("the tool boundary caps the raw argument BEFORE parsing or walking it", () => {
    const base = { kind: "pdf", name: "x", source: { perm: "tests.manage", rights: [{ kind: "batch", id: STABLE_BATCH }] } };
    const over = "[" + "0,".repeat(LIMITS.docSpecBytes) + "0]";
    const t0 = Date.now();
    expect(tool.input.safeParse({ ...base, spec: over }).success).toBe(false);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(tool.input.safeParse({ ...base, spec: JSON.stringify(demoSpec()) }).success).toBe(true);
    expect(tool.input.safeParse({ ...base, spec: JSON.stringify(demoSpec()), kind: "docx" }).success).toBe(false);
    expect(tool.input.safeParse({ ...base, spec: JSON.stringify(demoSpec()), source: { perm: "staff.manage", rights: base.source.rights } }).success).toBe(false);
  });
  it("a wide in-memory object is rejected by a bounded walk that counts JSON punctuation", () => {
    const t0 = Date.now();
    expect(() => checkDocSpecSize({ v: 1, title: "t", blocks: [{ type: "list", items: new Array(2_000_000).fill("x") }] })).toThrow(DocSpecTooLarge);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(() => checkDocSpecSize({ blocks: [{ type: "list", items: Array.from({ length: LIMITS.docSpecBytes / 4 }, () => "") }] })).toThrow(DocSpecTooLarge);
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
  it("a cancelled run stops before render and before any reservation; an exhausted budget stops before render", async () => {
    const bucket = memoryBucket();
    const ac = new AbortController();
    ac.abort();
    const before = await ledger(db);
    const started = renderStats.started;
    await expect(createArtifact(db, bucket, { spec: demoSpec(), kind: "pdf", name: "x", manifest: await stage(db, loader), signal: ac.signal })).rejects.toBeInstanceOf(ArtifactCancelled);
    await expect(createArtifact(db, bucket, { spec: demoSpec(), kind: "pdf", name: "x", manifest: await stage(db, loader), deadlineAt: Date.now() - 1 })).rejects.toBeInstanceOf(ArtifactCancelled);
    expect(renderStats.started).toBe(started);
    expect(bucket.objects.size).toBe(0);
    expect(await ledger(db)).toEqual(before);
    await db.update(harnessArtifactBudget).set({ capBytes: 1 }).where(eq(harnessArtifactBudget.id, "global"));
    await expect(make(bucket, "pdf")).rejects.toBeInstanceOf(BudgetExhausted);
    expect(renderStats.started).toBe(started);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
  });
  it("a render cancelled mid-way stops instead of finishing", async () => {
    const spec: DocSpec = { v: 1, title: "Long", blocks: Array.from({ length: 28 }, () => ({ type: "paragraph", text: "word ".repeat(1000) })) };
    const bucket = memoryBucket();
    const ac = new AbortController();
    const p = createArtifact(db, bucket, { spec, kind: "pdf", name: "x", manifest: await stage(db, loader), signal: ac.signal, deadlineAt: Date.now() + 2 });
    await expect(p).rejects.toThrow(/cancel/i);
    expect(bucket.objects.size).toBe(0);
  });
});

describe("byte budget and recoverable lifecycle (H-10, H3-03, H3-04, H3-05, H3-08, H3-13)", () => {
  it("an exhausted retained budget blocks the save, writes nothing and leaves counters alone", async () => {
    await db.update(harnessArtifactBudget).set({ capBytes: 1 }).where(eq(harnessArtifactBudget.id, "global"));
    const bucket = memoryBucket();
    const rowsBefore = (await db.select().from(harnessArtifacts)).length;
    await expect(make(bucket, "csv")).rejects.toBeInstanceOf(BudgetExhausted);
    expect(bucket.objects.size).toBe(0);
    expect((await db.select().from(harnessArtifacts)).length).toBe(rowsBefore);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
  });
  it("concurrent saves cannot both pass a budget that fits one", async () => {
    const bytes = Buffer.from("a,b\r\n1,2\r\n");
    const g = (await db.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global")))[0];
    await db.update(harnessArtifactBudget).set({ capBytes: g.retainedBytes + bytes.length + 2 }).where(eq(harnessArtifactBudget.id, "global"));
    const bucket = memoryBucket();
    const res = await Promise.allSettled([1, 2, 3].map(async () => saveArtifact(db, bucket, { kind: "csv", bytes, name: "c", manifest: await stage(db, loader) })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(bucket.objects.size).toBe(1);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
  });
  it("H3-03: simultaneous saves at the ACTOR quota cannot both pass", async () => {
    const o = { actor: ids.teacherCommerce, rights: [{ kind: "branch" as const, id: ids.kalyanpur }] };
    const bucket = memoryBucket();
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes * 10 }).where(eq(harnessArtifactBudget.id, "global"));
    const big = Buffer.alloc(LIMITS.artifactBytes - 10, 97);
    const n = Math.floor(LIMITS.perActorBytes / big.length);
    for (let i = 0; i < n - 1; i++) await saveArtifact(db, bucket, { kind: "csv", bytes: big, name: "big", manifest: await stage(db, loader, o) });
    const res = await Promise.allSettled([1, 2, 3, 4].map(async () => saveArtifact(db, bucket, { kind: "csv", bytes: big, name: "big", manifest: await stage(db, loader, o) })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(res.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason?.which === "actor")).toBe(true);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
    await purgeArtifacts(db, singleBucket(bucket), FAR(), 200);
  });
  it("H3-03: a worker lost around the write leaves a row for every charge, and purge recovers it", async () => {
    const bucket = memoryBucket();
    bucket.put = async () => { throw new Error("worker lost"); };
    bucket.delete = async () => { throw new Error("storage down"); };
    await expect(make(bucket, "csv")).rejects.toThrow(/worker lost/);
    const l = await ledger(db);
    expect(l.retained).toBe(l.rows);
    const stuck = (await db.select().from(harnessArtifacts)).filter((r) => r.status === "purge_pending");
    expect(stuck.length).toBeGreaterThan(0);
    const sb = singleBucket(memoryBucket(bucket.name));
    // An uncertain row needs two delete passes a settle window apart: the first keeps the charge.
    expect((await purgeArtifacts(db, sb, new Date(Date.now() + 60_000))).purged).toBe(0);
    expect((await ledger(db)).retained).toBe(l.retained);
    expect((await purgeArtifacts(db, sb, new Date(Date.now() + 60_000 + LIMITS.settleMs + 1000))).purged).toBe(stuck.length);
  });
  it("H3-04: overlapping purge workers credit an artifact once; a failed delete keeps it charged until retried", async () => {
    const bucket = memoryBucket();
    const a = await make(bucket, "csv");
    const before = (await ledger(db)).retained;
    const rs = await Promise.all([1, 2, 3].map(() => purgeArtifacts(db, singleBucket(bucket), FAR())));
    expect(rs.reduce((n, r) => n + r.purged, 0)).toBe(1);
    expect(before - (await ledger(db)).retained).toBe(a.bytes);
    expect((await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId)))[0].status).toBe("deleted");
    const b2 = memoryBucket();
    const c = await make(b2, "csv");
    b2.failNextDelete = true;
    const retained = (await ledger(db)).retained;
    expect(await purgeArtifacts(db, singleBucket(b2), FAR())).toMatchObject({ failed: 1 });
    expect((await ledger(db)).retained).toBe(retained);
    expect((await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, c.artifactId)))[0].status).toBe("purge_pending");
    expect(await purgeArtifacts(db, singleBucket(b2), new Date(FAR().getTime() + 10 * 60_000))).toMatchObject({ purged: 1 });
  });
  it("H3-04: a slow upload that finishes after its stale reservation was purged is not resurrected, and the late object is removed", async () => {
    const mem = memoryBucket();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: ArtifactBucket = { name: mem.name, get: mem.get, delete: mem.delete, async put(k, b, c, s) { await gate; return mem.put(k, b, c, s); } };
    const p = make(slow, "csv");
    p.catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    await purgeArtifacts(db, singleBucket(mem), new Date(Date.now() + 30 * 60_000));
    release();
    await expect(p).rejects.toThrow(/expired before the file was finalised/);
    expect(mem.objects.size).toBe(0);
    // Not tombstoned yet: the charge stays until the second pass, so a failed late delete could not leave an uncharged object.
    const row = (await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.status, "purge_pending")))[0];
    expect(row).toBeTruthy();
    expect((await purgeArtifacts(db, singleBucket(mem), new Date(Date.now() + 30 * 60_000 + LIMITS.settleMs + 2000))).purged).toBeGreaterThanOrEqual(1);
  });
  it("H3-05: purge and download use the bucket RECORDED on the row; an unknown or foreign bucket keeps the charge and denies the read", async () => {
    const mem = memoryBucket("bucket-one");
    const a = await make(mem, "csv");
    const other = memoryBucket("bucket-two");
    const retained = (await ledger(db)).retained;
    expect(await readForDownload(db, singleBucket(other), loader, teacherMath, a.artifactId)).toEqual({ ok: false, why: "unavailable" });
    expect((await readForDownload(db, singleBucket(mem), loader, teacherMath, a.artifactId)).ok).toBe(true);
    expect(await purgeArtifacts(db, singleBucket(other), FAR())).toMatchObject({ purged: 0 });
    expect((await ledger(db)).retained).toBe(retained);
    expect(await purgeArtifacts(db, singleBucket(mem), new Date(FAR().getTime() + 10 * 60_000))).toMatchObject({ purged: 1 });
  });
  it("H3-08: the accounting month comes from the server clock, and a retry with the same effect key charges once", async () => {
    const bucket = memoryBucket();
    const key = "run_x:effect-1";
    const r0 = (await ledger(db)).retained;
    const a = await make(bucket, "csv", {}, demoSpec(), { effectKey: key });
    const b = await make(bucket, "csv", {}, demoSpec(), { effectKey: key });
    expect(b.artifactId).toBe(a.artifactId);
    expect((await ledger(db)).retained - r0).toBe(a.bytes);
    expect(bucket.objects.size).toBe(1);
    await saveArtifact(db, bucket, { kind: "csv", bytes: Buffer.from("x\r\n"), name: "o", manifest: await stage(db, loader) }, new Date("2024-01-15T00:00:00Z"));
    const periods = (await db.select().from(harnessArtifactBudget)).map((r) => r.id).filter((i) => i.startsWith("m:"));
    expect(periods).toEqual([`m:${new Date().toISOString().slice(0, 7)}`]);
  });
  it("H3-13: pins extend expiry within a maximum, draw on their own quota, expired pinned files are purged and tombstones are scrubbed", async () => {
    const bucket = memoryBucket();
    const a = await make(bucket, "csv", {}, demoSpec(), { pinDays: 9999 });
    const row = (await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId)))[0];
    expect(row.pinned).toBe(true);
    const days = (row.pinnedUntil!.getTime() - Date.now()) / 86400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThanOrEqual(30.01);
    expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(row.pinnedUntil!.getTime() - 1000);
    const o = { actor: ids.teacherEnglish, rights: [{ kind: "batch" as const, id: ids.batchKdBank }] };
    for (const n of ["p1", "p2", "p3"]) await saveArtifact(db, bucket, { kind: "csv", bytes: Buffer.alloc(LIMITS.artifactBytes, 97), name: n, manifest: await stage(db, loader, o), pinDays: 5 });
    await expect(saveArtifact(db, bucket, { kind: "csv", bytes: Buffer.alloc(LIMITS.pinnedBytesPerActor - 3 * LIMITS.artifactBytes + 100, 97), name: "p4", manifest: await stage(db, loader, o), pinDays: 5 })).rejects.toMatchObject({ which: "pins" });
    await purgeArtifacts(db, singleBucket(bucket), new Date(Date.now() + 40 * 86400_000), 200);
    const t = (await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId)))[0];
    expect(t.status).toBe("deleted");
    expect(t.name).toBe("");
    expect(t.acl).toEqual({});
    expect(t.requires).toEqual([]);
  });
  it("a failed object write releases the reservation once the object is confirmed absent", async () => {
    const bucket = memoryBucket();
    const r0 = (await ledger(db)).retained;
    bucket.failNextPut = true;
    await expect(make(bucket, "csv")).rejects.toThrow(/put failed/);
    expect((await ledger(db)).retained).toBe(r0);
  });
});

describe("source-bound manifests (H3-01, H3-06)", () => {
  it("a manifest cannot be hand-built: saveArtifact refuses anything not produced by stageManifest", async () => {
    const forged = { artifactId: "art_00000000-0000-4000-8000-000000000000", ownerActorId: teacherMath, runId: "run_00000000-0000-4000-8000-000000000000", purpose: "x", sensitivity: "D0", acl: { kind: "role", role: "teacher" }, tainted: false, requires: [], expiresAt: new Date(Date.now() + 3600_000).toISOString(), sourcePerm: "assistant.use", contentKind: "report" };
    await expect(saveArtifact(db, memoryBucket(), { kind: "csv", bytes: Buffer.from("a\r\n"), name: "x", manifest: forged as never })).rejects.toThrow(/stageManifest/);
  });
  it("staging checks the author's CURRENT permission and object rights, and every extra audience member's", async () => {
    await expect(stage(db, loader, { perm: "fees.view" })).rejects.toBeInstanceOf(StagingDenied);
    await expect(stage(db, loader, { rights: [{ kind: "batch", id: ids.batchKdBank }] })).rejects.toBeInstanceOf(StagingDenied);
    await expect(stage(db, loader, { extra: [ids.teacherEnglish] })).rejects.toBeInstanceOf(StagingDenied);
    await expect(stage(db, loader, { extra: [ids.student] })).rejects.toBeInstanceOf(StagingDenied);
    await expect(stageManifest(db, { authority: (await loader(teacherMath))!, loadAuthority: loader, runId: "r", purpose: "p", contentKind: "key", source: { perm: "tests.manage", rights: [{ kind: "batch", id: STABLE_BATCH }] }, heldPrivate: false, tainted: false })).rejects.toBeInstanceOf(StagingDenied);
    await expect(stageManifest(db, { authority: (await loader(teacherMath))!, loadAuthority: loader, runId: "r", purpose: "p", contentKind: "report", source: { perm: "staff.manage" as never, rights: [] }, heldPrivate: false, tainted: false })).rejects.toBeInstanceOf(StagingDenied);
    const ok = await stage(db, loader, { extra: [ids.teacherPhysics] });
    expect(ok.acl).toEqual({ kind: "actors", actorIds: [teacherMath, ids.teacherPhysics] });
    expect(ok.requires).toEqual([`batch:${STABLE_BATCH}`]);
    expect(ok.sourcePerm).toBe("tests.manage");
  });
  it("private sources are D2; heldPrivate raises a D1 source", async () => {
    expect((await stage(db, loader, { actor: ids.adminGeeta, perm: "fees.view", rights: [{ kind: "branch", id: ids.geeta }] })).sensitivity).toBe("D2");
    expect((await stage(db, loader, { heldPrivate: true })).sensitivity).toBe("D2");
    expect((await stage(db, loader)).sensitivity).toBe("D1");
  });
  it("registry lint passes; the output is an opaque reference with a code-owned label (a private title never reaches the model)", async () => {
    expect(validateTool(tool)).toEqual([]);
    expect(tool.capability).toBe("write_artifact");
    const id = "art_" + "0".repeat(8) + "-0000-4000-8000-" + "0".repeat(12);
    expect(tool.output.parse({ artifact: { artifactId: id, kind: "pdf", bytes: 10, name: "Report" }, downloadPath: "/api/harness/artifacts/x" }).artifact.name).toBe("Report");
    expect(() => tool.output.parse({ artifact: { artifactId: id, kind: "pdf", bytes: 10, name: "Asha Verma fee statement" }, downloadPath: "x" })).toThrow();
    await expect(Promise.resolve(tool.run(fakeCtx(), tool.input.parse({ spec: JSON.stringify(demoSpec()), kind: "csv", name: "Asha Verma", source: { perm: "tests.manage", rights: [{ kind: "batch", id: STABLE_BATCH }] } })))).rejects.toThrow(/run id/);
  });
});

describe("migration privileges (H3-14)", () => {
  it("revokes PUBLIC/anon/authenticated and adds RESTRICTIVE policies, on a clean DB and on an upgrade with open grants and a permissive policy", async () => {
    const d = await createTestDb(false);
    const c = (d as unknown as { $client: { exec(s: string): Promise<unknown>; query(s: string): Promise<{ rows: unknown[] }> } }).$client;
    await c.exec("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;");
    await c.exec(SQL_FILE);
    await c.exec("GRANT ALL ON harness_artifacts TO PUBLIC, anon, authenticated; CREATE POLICY open_all ON harness_artifacts FOR ALL USING (true) WITH CHECK (true);");
    await c.exec(SQL_FILE);
    await c.exec("INSERT INTO harness_artifacts (id, owner_actor_id, run_id, purpose, sensitivity, acl, kind, name, bytes, bucket, storage_key, expires_at) VALUES ('art_x','00000000-0000-4000-8000-000000000001','run_x','p','D1','{}','csv','n',1,'b','k', now())");
    for (const role of ["anon", "authenticated"]) {
      await c.exec(`SET ROLE ${role}`);
      await expect(c.query("SELECT * FROM harness_artifacts")).rejects.toThrow(/permission denied/i);
      await expect(c.query("TRUNCATE harness_artifacts")).rejects.toThrow(/permission denied/i);
      await c.exec("RESET ROLE");
    }
    const pol = await c.query("SELECT permissive FROM pg_policies WHERE tablename='harness_artifacts' AND policyname='harness_artifacts_deny_all'");
    expect((pol.rows[0] as { permissive: string }).permissive).toBe("RESTRICTIVE");
  });
});
