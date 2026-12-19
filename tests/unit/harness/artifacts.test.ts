import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { harnessArtifactBudget, harnessArtifacts } from "@/db/harness/artifacts";
import { checkDocSpecSize, DocSpecTooLarge, parseDocSpec, type DocSpec } from "@/server/harness/artifacts/docspec";
import { LIMITS } from "@/server/harness/artifacts/limits";
import { createArtifact, markingFor } from "@/server/harness/artifacts/service";
import { ArtifactCancelled, BudgetExhausted, purgeArtifacts, saveArtifact } from "@/server/harness/artifacts/store";
import { StagingDenied } from "@/server/harness/artifacts/stage";
import { renderDocSpec, renderStats } from "@/server/harness/artifacts/render";
import { neutralise } from "@/server/harness/artifacts/render/csv";
import tool from "@/server/harness/tools/artifact-create.tool";
import { validateTool } from "@/server/harness/core/registry";
import { fakeCtx } from "@/server/harness/test-kit";
import { authorityFor, freshDb, ids, ledger, parseCsv, pdfRuns, pdfText, seedTest, stage, STABLE_BATCH } from "./artifacts-helpers";

let db: DB;
const teacherMath = ids.teacherMath;

beforeAll(async () => {
  ({ db } = await freshDb());
});
afterEach(async () => {
  const l = await ledger(db);
  expect(l.retained).toBe(l.rows); // quota never drifts from the rows that hold files
});

const make = async (kind: "pdf" | "csv" = "pdf", o: Parameters<typeof stage>[1] = {}, extra: { effectKey?: string } = {}) =>
  createArtifact(db, authorityFor, { kind, name: "Unit test", manifest: await stage(db, o), ...extra });
const content = async (id: string) => (await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, id)))[0].content;
const FAR = () => new Date(Date.now() + 400 * 86400_000);

describe("rendering round-trip from real test rows", () => {
  it("PDF: a paper carries the questions and never the key; the key kind carries answers (separately enforced content kinds)", async () => {
    const a = await make("pdf", { contentKind: "paper" });
    const bytes = await content(a.artifactId);
    const { pages, pageCount } = await pdfText(bytes);
    const all = pages.join("\n");
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pageCount).toBe(1);
    for (const needle of ["Class 10 Maths Unit Test", "Q1. What is 12 x 12? [2 marks]", "(B) 144", "Q2. Solve 3x + 2 = 11. [3 marks]", "Page 1 of 1"]) expect(all).toContain(needle);
    expect(all).not.toContain("Answer:");
    expect(all).not.toContain("12 x 12 = 144");
    const k = await make("pdf", { contentKind: "key" });
    const t = (await pdfText(await content(k.artifactId))).pages.join("\n");
    expect(t).toContain("Answer: B");
    expect(t).toContain("Answer: 3");
    expect(t).toContain("Solution: 12 x 12 = 144");
    expect(t).toContain("Answer key: teachers only");
  });

  it("every format carries the code-owned marking (H3-16)", async () => {
    for (const kind of ["pdf", "csv"] as const) {
      const a = await make(kind, { contentKind: "paper" });
      const b = await content(a.artifactId);
      const txt = kind === "pdf" ? (await pdfText(b)).pages.join("\n") : b.toString("utf8");
      expect(txt).toContain("Gaurav Classes. Internal. Prepared by the assistant for authorised staff only");
    }
    expect(markingFor({ sensitivity: "D2", contentKind: "key" })).toContain("Private and confidential");
  });

  it("CSV round-trips and quotes every text field; the student file has no key columns, the key file has answer and solution", async () => {
    const a = await make("csv", { contentKind: "paper" });
    const csv = (await content(a.artifactId)).toString("utf8").replace(/^\ufeff/, "");
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(["Class 10 Maths Unit Test"]);
    expect(rows.some((r) => r[2] === "What is 12 x 12?" && r[3] === "124" && r[11] === "2" && r[12] === undefined)).toBe(true);
    expect(csv.split("\r\n")[0]).toBe('"Class 10 Maths Unit Test"');
    const k = await make("csv", { contentKind: "key" });
    const kr = parseCsv((await content(k.artifactId)).toString("utf8").replace(/^\ufeff/, ""));
    expect(kr.some((r) => r[2] === "What is 12 x 12?" && r[3] === "124" && r[11] === "2" && r[12] === "B" && r[13] === "12 x 12 = 144")).toBe(true);
    expect(kr.some((r) => r[1] === "numeric" && r[11] === "3" && r[12] === "3")).toBe(true);
  });

  it("H3-11: a five-option question exports every option, the key and the solution (teacher only)", async () => {
    const qs = [{ body: "Pick", options: ["a", "b", "c", "d", "e"], answer: [4], explanation: "because e", marks: 1 }];
    const rows = parseCsv((await content((await make("csv", { contentKind: "key", qs })).artifactId)).toString("utf8").replace(/^\ufeff/, ""));
    const q = rows.find((r) => r[2] === "Pick")!;
    expect(q.slice(3, 11)).toEqual(["a", "b", "c", "d", "e", "", "", ""]);
    expect(q[12]).toBe("E");
    expect(q[13]).toBe("because e");
    expect((await content((await make("csv", { contentKind: "paper", qs })).artifactId)).toString("utf8")).not.toContain("because e");
  });

  it("H3-09: leading line breaks, ignorable prefixes and alternate-delimiter importers cannot expose a formula", async () => {
    for (const s of ["=1+1", "+1", "-1+2", "@SUM(A1)", "\t=x", "\r=x", "\n=x", "\n\n=cmd", "\u00a0=x", "\u2028=x", "\u00ad=x", "\u061c=x", "\uff1d1", " =1", "\u200b=1", "\ufeff=1"]) expect(neutralise(s).startsWith("'")).toBe(true);
    expect(neutralise("Plain text")).toBe("Plain text");
    const spec: DocSpec = { v: 1, title: "T", blocks: [{ type: "table", columns: ["a;b", "c"], rows: [['\n=HYPERLINK("x")', "x;=1+1;y"], ["ok", "=2"]] }] };
    const csv = (await renderDocSpec(spec, "csv", "student", { marking: "m" })).bytes.toString("utf8").replace(/^\ufeff/, "");
    for (const sep of [",", ";"]) for (const r of parseCsv(csv, sep)) for (const c of r) expect(/^[=+\-@\t\r\n]/.test(c)).toBe(false);
  });

  it("H3-10: an over-tall table row splits across pages with the header repeated; a long footer cannot remove the marking; nothing leaves the margins", async () => {
    const cell = Array.from({ length: 120 }, (_, i) => (i === 119 ? "last" : "x")).join("\n");
    const spec: DocSpec = { v: 1, title: "Tall", header: "Header\nwith break", footer: "F".repeat(280) + "\nsecond line", blocks: [{ type: "table", columns: ["Col A", "Col B"], rows: [[cell, "x"], ["end", "end"]] }] };
    const runs = await pdfRuns((await renderDocSpec(spec, "pdf", "student", { marking: "Gaurav Classes. Internal." })).bytes);
    const text = runs.map((r) => r.str).join(" ");
    expect(runs.every((r) => r.y >= 20 && r.y <= 842)).toBe(true);
    const body = runs.filter((r) => !/^(Gaurav Classes\.|Page \d|F{20}|Header)/.test(r.str));
    expect(body.every((r) => r.y >= 50)).toBe(true);
    expect(runs.every((r) => r.x >= 49 && r.x <= 546)).toBe(true);
    expect(text).toContain("Gaurav Classes. Internal.");
    expect(text).toContain("last");
    expect(runs.filter((r) => r.str === "Col A").length).toBeGreaterThanOrEqual(2);
  });

  it("a 60-question test with long options renders within a time budget", async () => {
    const long = "w".repeat(280);
    const qs = Array.from({ length: 60 }, (_, i) => ({ body: `Question ${i + 1} ${"lorem ipsum ".repeat(12)}`, options: ["short", "a much longer option ".repeat(6), long, "d"], answer: [0], marks: 1 }));
    const t0 = Date.now();
    const a = await make("pdf", { actor: ids.teacherPhysics, qs, batch: STABLE_BATCH });
    expect(Date.now() - t0).toBeLessThan(10_000);
    const { pageCount, pages } = await pdfText(await content(a.artifactId));
    expect(pageCount).toBeGreaterThan(3);
    expect(pages.join("\n")).toContain("Question 60");
  });
});

describe("limits before expensive work (H-12, H3-07, H3-15)", () => {
  it("rejects an oversized DocSpec before any renderer is loaded", async () => {
    const started = renderStats.started;
    const huge = { v: 1, title: "x", blocks: Array.from({ length: 80 }, () => ({ type: "paragraph", text: "a".repeat(LIMITS.textChars) })) };
    await expect(renderDocSpec(huge, "pdf", "student", { marking: "m" })).rejects.toBeInstanceOf(DocSpecTooLarge);
    await expect(renderDocSpec(JSON.stringify(huge), "pdf", "student", { marking: "m" })).rejects.toBeInstanceOf(DocSpecTooLarge);
    expect(renderStats.started).toBe(started);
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
    const ac = new AbortController();
    ac.abort();
    const before = await ledger(db);
    const started = renderStats.started;
    await expect(createArtifact(db, authorityFor, { kind: "pdf", name: "x", manifest: await stage(db), signal: ac.signal })).rejects.toBeInstanceOf(ArtifactCancelled);
    await expect(createArtifact(db, authorityFor, { kind: "pdf", name: "x", manifest: await stage(db), deadlineAt: Date.now() - 1 })).rejects.toBeInstanceOf(ArtifactCancelled);
    expect(renderStats.started).toBe(started);
    expect(await ledger(db)).toEqual(before);
    await db.update(harnessArtifactBudget).set({ capBytes: 1 }).where(eq(harnessArtifactBudget.id, "global"));
    await expect(make("pdf")).rejects.toBeInstanceOf(BudgetExhausted);
    expect(renderStats.started).toBe(started);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
  });
  it("a render cancelled mid-way stops instead of finishing", async () => {
    const spec: DocSpec = { v: 1, title: "Long", blocks: Array.from({ length: 28 }, () => ({ type: "paragraph", text: "word ".repeat(1000) })) };
    await expect(renderDocSpec(spec, "pdf", "student", { marking: "m", deadlineAt: Date.now() + 2 })).rejects.toThrow(/cancel|deadline/i);
  });
});

describe("byte budget and lifecycle (H-10, H3-03, H3-08, H3-13)", () => {
  const csvBytes = Buffer.from("a,b\r\n1,2\r\n");
  it("an exhausted retained budget blocks the save, writes nothing and leaves counters alone", async () => {
    await db.update(harnessArtifactBudget).set({ capBytes: 1 }).where(eq(harnessArtifactBudget.id, "global"));
    const rowsBefore = (await db.select().from(harnessArtifacts)).length;
    await expect(make("csv")).rejects.toBeInstanceOf(BudgetExhausted);
    expect((await db.select().from(harnessArtifacts)).length).toBe(rowsBefore);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
  });
  it("concurrent saves cannot both pass a budget that fits one", async () => {
    const g = (await db.select().from(harnessArtifactBudget).where(eq(harnessArtifactBudget.id, "global")))[0];
    await db.update(harnessArtifactBudget).set({ capBytes: g.retainedBytes + csvBytes.length + 2 }).where(eq(harnessArtifactBudget.id, "global"));
    const res = await Promise.allSettled([1, 2, 3].map(async () => saveArtifact(db, authorityFor, { kind: "csv", bytes: csvBytes, name: "c", manifest: await stage(db) })));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
  });
  it("H3-03: simultaneous saves at the ACTOR quota cannot both pass", async () => {
    const o = { actor: ids.teacherCommerce, batch: ids.batchKpCommerce12 };
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes * 10 }).where(eq(harnessArtifactBudget.id, "global"));
    const big = Buffer.alloc(LIMITS.artifactBytes - 10, 97);
    const n = Math.floor(LIMITS.perActorBytes / big.length);
    for (let i = 0; i < n; i++) await saveArtifact(db, authorityFor, { kind: "csv", bytes: big, name: "big", manifest: await stage(db, o) });
    const res = await Promise.allSettled([1, 2].map(async () => saveArtifact(db, authorityFor, { kind: "csv", bytes: big, name: "big", manifest: await stage(db, o) })));
    expect(res.filter((r) => r.status === "fulfilled").length).toBeLessThanOrEqual(1);
    expect(res.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason?.which === "actor")).toBe(true);
    await db.update(harnessArtifactBudget).set({ capBytes: LIMITS.retainedCapBytes }).where(eq(harnessArtifactBudget.id, "global"));
    await purgeArtifacts(db, FAR(), 200);
  });
  it("the database refuses a file over the per-file cap or a row whose bytes do not match its length", async () => {
    const m = await stage(db);
    await expect(saveArtifact(db, authorityFor, { kind: "csv", bytes: Buffer.alloc(LIMITS.artifactBytes + 1, 97), name: "x", manifest: m })).rejects.toBeInstanceOf(BudgetExhausted);
    const a = await make("csv");
    await expect(db.update(harnessArtifacts).set({ bytes: a.bytes + 1 }).where(eq(harnessArtifacts.id, a.artifactId))).rejects.toThrow();
    await expect(db.update(harnessArtifacts).set({ content: Buffer.alloc(LIMITS.artifactBytes + 1), bytes: LIMITS.artifactBytes + 1 }).where(eq(harnessArtifacts.id, a.artifactId))).rejects.toThrow();
  });
  it("H3-04: overlapping purge workers credit an artifact once, and tombstones are scrubbed", async () => {
    const a = await make("csv");
    const before = (await ledger(db)).retained;
    const rs = await Promise.all([1, 2, 3].map(() => purgeArtifacts(db, FAR())));
    expect(rs.reduce((n, r) => n + r.purged, 0)).toBeGreaterThanOrEqual(1);
    expect(before - (await ledger(db)).retained).toBeGreaterThanOrEqual(a.bytes);
    const t = (await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, a.artifactId)))[0];
    expect(t).toMatchObject({ status: "deleted", name: "", acl: {}, requires: [], runId: "", purpose: "", sourcePerm: "", sourceId: null, effectKey: null });
    expect(t.content.length).toBe(0);
  });
  it("H3-08: the accounting month comes from the server clock, and a retry with the same effect key charges once", async () => {
    const key = "run_x:effect-1";
    const r0 = (await ledger(db)).retained;
    const a = await make("csv", {}, { effectKey: key });
    const b = await make("csv", {}, { effectKey: key });
    expect(b.artifactId).toBe(a.artifactId);
    expect((await ledger(db)).retained - r0).toBe(a.bytes);
    await saveArtifact(db, authorityFor, { kind: "csv", bytes: Buffer.from("x\r\n"), name: "o", manifest: await stage(db) }, new Date("2024-01-15T00:00:00Z")).catch(() => {});
    const periods = (await db.select().from(harnessArtifactBudget)).map((r) => r.id).filter((i) => i.startsWith("m:"));
    expect(periods).toEqual([`m:${new Date().toISOString().slice(0, 7)}`]);
  });
});

describe("source-bound manifests (H3-01, H3-06)", () => {
  it("a manifest cannot be hand-built: saveArtifact refuses anything not produced by stageTestDocument", async () => {
    const forged = { artifactId: "art_00000000-0000-4000-8000-000000000000", ownerActorId: teacherMath, runId: "run_00000000-0000-4000-8000-000000000000", purpose: "x", sensitivity: "D0", acl: { kind: "role", role: "teacher" }, tainted: false, requires: [], expiresAt: new Date(Date.now() + 3600_000).toISOString(), sourcePerm: "assistant.use", contentKind: "paper" };
    await expect(saveArtifact(db, authorityFor, { kind: "csv", bytes: Buffer.from("a\r\n"), name: "x", manifest: forged as never })).rejects.toThrow(/stageTestDocument/);
  });
  it("staging checks the author's CURRENT permission and the test's batch, and refuses unprintable tests", async () => {
    const other = await seedTest(db, ids.batchKdBank);
    await expect(stage(db, { testId: other })).rejects.toBeInstanceOf(StagingDenied); // not teacherMath's batch
    await expect(stage(db, { actor: ids.student, testId: other })).rejects.toBeInstanceOf(StagingDenied);
    await expect(stage(db, { testId: "00000000-0000-4000-8000-0000000000aa" })).rejects.toBeInstanceOf(StagingDenied);
    const broken = await seedTest(db, STABLE_BATCH, [{ body: "q", options: ["a", "b"], answer: [7], marks: 1 }]);
    await expect(stage(db, { testId: broken })).rejects.toBeInstanceOf(StagingDenied); // answer index outside the options
    const ok = await stage(db);
    expect(ok.acl).toEqual({ kind: "actors", actorIds: [teacherMath] });
    expect(ok.requires).toEqual([`batch:${STABLE_BATCH}`]);
    expect(ok.sourcePerm).toBe("tests.manage");
    expect(ok.sensitivity).toBe("D1");
    expect((await stage(db, { heldPrivate: true })).sensitivity).toBe("D2");
  });
  it("registry lint passes; the output is an opaque reference with a code-owned label (a private title never reaches the model)", async () => {
    expect(validateTool(tool)).toEqual([]);
    expect(tool.capability).toBe("write_artifact");
    const id = "art_" + "0".repeat(8) + "-0000-4000-8000-" + "0".repeat(12);
    expect(tool.output.parse({ artifact: { artifactId: id, kind: "pdf", bytes: 10, name: "Answer key" }, downloadPath: "/api/harness/artifacts/x" }).artifact.name).toBe("Answer key");
    expect(() => tool.output.parse({ artifact: { artifactId: id, kind: "pdf", bytes: 10, name: "Asha Verma fee statement" }, downloadPath: "x" })).toThrow();
    const input = tool.input.parse({ testId: "00000000-0000-4000-8000-0000000000aa", kind: "csv", contentKind: "paper", name: "Asha Verma" });
    await expect(Promise.resolve(tool.run(fakeCtx(), input))).rejects.toThrow(/run id/);
  });
});
