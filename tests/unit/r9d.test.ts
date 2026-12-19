/**
 * R9d: Codex review findings H4 (per-snapshot AI review), M5 (PDF limits), M6 (job budget), M7 (atomic generation), M8 (type on review edit),
 * M14 (attempt atomicity), L1 (source coverage and object deletion). In-memory Postgres (PGlite); the real-Postgres race checks live in
 * tests/unit/r9d-pg.test.ts (TEST_PG_URL).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { studentContext, type StudentContext } from "@/server/access";
import { setSwitch } from "@/server/ai/service";
import { addSourceDocument, MAX_UPLOADS_PER_USER_HOUR, purgeDeletedSourceObjects, removeSourceDoc } from "@/server/ai/testgen/bank";
import { generateTest } from "@/server/ai/testgen/generate";
import { JOB_LIMITS, reserveGenerationJob } from "@/server/ai/testgen/jobs";
import { editQuestion, getReviewTest, markReviewed } from "@/server/ai/testgen/review";
import { DEFAULT_PDF_LIMITS, extractPdfText, PdfLimitError } from "@/server/ai/testgen/extract";
import { readJsonBounded } from "@/server/ai/testgen/web";
import { createTest, saveAnswer, setTestPublished, startAttempt, submitAttempt } from "@/server/tests";
import { reviewDigest } from "@/server/review-digest";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import { readDemoFile, storeFor } from "@/server/storage";
import { UserError } from "@/lib/errors";
import { PAPERS, paperPdf } from "../../scripts/ai-eval/fixtures/papers";
import { makePagedPdf } from "../../scripts/ai-eval/fixtures/pdf";

let db: DB;
let owner: Scope;
const KD = DEMO_IDS.kakadeo;

beforeAll(async () => {
  db = await createTestDb("multi");
  const u = await loadAuthedUser(db, DEMO_IDS.owner);
  owner = makeScope(u!);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) {
    await setSwitch(db, owner, b, "assistant", true);
    await setSwitch(db, owner, b, "test_generator", true);
  }
  for (const p of PAPERS) await addSourceDocument(db, owner, { branchId: KD, title: p.title, exam: p.exam, year: p.year, subjectName: p.subject, file: { bytes: paperPdf(p), name: `p${p.year}.pdf` } });
});

const gen = (extra: Record<string, unknown> = {}, llm = scriptedLlm()) => generateTest({ db, scope: owner, ip: "", llm }, { batchId: DEMO_IDS.batchKdBank, exam: "SSC CGL Tier 1", subject: "Quantitative Aptitude", count: 8, ...extra } as never);

describe("H4: review state belongs to the test snapshot, not the shared bank row", () => {
  let a: string;
  let b: string;
  it("approving a flagged question in test A does not approve test B's copy of it", async () => {
    const r = await gen({ title: "H4 A" });
    a = r.testId;
    const ta = await getReviewTest(db, owner, a);
    const flagged = ta.rows.filter((q) => q.flagged);
    expect(flagged.length).toBeGreaterThan(0);
    // Test B copies the very same bank questions, built BEFORE anyone reviewed A.
    const picks = ta.questions.map((q) => ({ questionId: q.questionId! }));
    const t = ta.test;
    b = (await createTest(db, owner, { batchId: t.batchId, title: "H4 B", startsAt: t.startsAt, endsAt: t.endsAt, durationMin: t.durationMin, marks: 100, negative: 0, picks })).id;
    expect((await getReviewTest(db, owner, b)).flagged).toBe(flagged.length);
    for (const q of flagged) await markReviewed(db, owner, a, q.id);
    expect((await getReviewTest(db, owner, a)).flagged).toBe(0);
    await setTestPublished(db, owner, a, true);
    // B still holds unchecked copies and cannot publish, even though the shared bank row was approved through A.
    expect((await getReviewTest(db, owner, b)).flagged).toBe(flagged.length);
    await expect(setTestPublished(db, owner, b, true)).rejects.toThrow(/AI-flagged/);
  });

  it("a snapshot built later from the byte-identical approved bank question is already approved", async () => {
    const ta = await getReviewTest(db, owner, a);
    const picks = ta.questions.map((q) => ({ questionId: q.questionId! }));
    const t = ta.test;
    const c = await createTest(db, owner, { batchId: t.batchId, title: "H4 C", startsAt: t.startsAt, endsAt: t.endsAt, durationMin: t.durationMin, marks: 100, negative: 0, picks });
    expect((await getReviewTest(db, owner, c.id)).flagged).toBe(0);
  });

  it("a material change after approval makes the approval stale and blocks publishing", async () => {
    const r = await gen({ title: "H4 D" });
    const t = await getReviewTest(db, owner, r.testId);
    for (const q of t.rows.filter((x) => x.flagged)) await markReviewed(db, owner, r.testId, q.id);
    expect((await getReviewTest(db, owner, r.testId)).flagged).toBe(0);
    const victim = t.rows.find((x) => x.aiGenerated && t.questions.find((y) => y.id === x.id)!.aiFlagged)!;
    // a change that bypassed the review path (for example a direct write) invalidates that approval
    await db.update(s.testQuestions).set({ answer: { options: [(((victim.answer as { options: number[] }).options[0]) + 1) % 4] } }).where(eq(s.testQuestions.id, victim.id));
    expect((await getReviewTest(db, owner, r.testId)).flagged).toBe(1);
    await expect(setTestPublished(db, owner, r.testId, true)).rejects.toThrow(/1 AI-flagged/);
  });

  it("an edit through review is a new revision approved by that edit, and only that snapshot changes", async () => {
    const r = await gen({ title: "H4 E" });
    const t = await getReviewTest(db, owner, r.testId);
    const q = t.rows.find((x) => x.flagged)!;
    await editQuestion(db, owner, r.testId, q.id, { type: q.type, body: `${q.body} (checked)`, options: q.options, answer: q.answer, explanation: q.explanation });
    const row = (await db.select().from(s.testQuestions).where(eq(s.testQuestions.id, q.id)))[0];
    expect(row.reviewedDigest).toBe(reviewDigest(row));
    expect((await getReviewTest(db, owner, r.testId)).rows.find((x) => x.id === q.id)!.flagged).toBe(false);
  });

  it("review and edits are refused once the test is no longer a draft (checked under the test lock)", async () => {
    const t = await getReviewTest(db, owner, a);
    await expect(markReviewed(db, owner, a, t.rows[0].id)).rejects.toThrow(/draft/);
  });
});

describe("M8: a review edit cannot change the question type", () => {
  it("rejects a different type and leaves the stored question untouched", async () => {
    const r = await gen({ title: "M8" });
    const t = await getReviewTest(db, owner, r.testId);
    const q = t.rows.find((x) => x.type === "mcq_single")!;
    await expect(editQuestion(db, owner, r.testId, q.id, { type: "numeric", body: q.body, options: [], answer: { value: 5, tolerance: 0 }, explanation: "" })).rejects.toThrow(/type cannot be changed/);
    const after = (await db.select().from(s.testQuestions).where(eq(s.testQuestions.id, q.id)))[0];
    expect(after.type).toBe("mcq_single");
    expect(after.answer).toEqual(q.answer);
  });
});

describe("M5: PDF resource limits", () => {
  const pages = (n: number) => makePagedPdf(Array.from({ length: n }, (_, i) => [`Page ${i + 1} has enough readable text to count as a text page.`]));
  it("refuses a file over the page ceiling before extracting anything", async () => {
    await expect(extractPdfText(new Uint8Array(pages(5)), { ...DEFAULT_PDF_LIMITS, hardMaxPages: 4 })).rejects.toBeInstanceOf(PdfLimitError);
  });
  it("extracts only the allowed pages and reports the true page count", async () => {
    const t = await extractPdfText(new Uint8Array(pages(6)), { ...DEFAULT_PDF_LIMITS, maxPages: 2 });
    expect(t.pageCount).toBe(6);
    expect(t.pages).toHaveLength(2);
    expect(t.truncated).toBe(true);
  });
  it("stops at the decoded-text budget", async () => {
    const t = await extractPdfText(new Uint8Array(pages(6)), { ...DEFAULT_PDF_LIMITS, maxChars: 100 });
    expect(t.pages.length).toBeLessThan(6);
    expect(t.truncated).toBe(true);
  });
  it("rate-limits uploads per user and keeps the centre inside its document budget", async () => {
    const u = owner.userId;
    const ins = Array.from({ length: MAX_UPLOADS_PER_USER_HOUR }, (_, i) => ({ branchId: KD, title: `fill ${i}`, filename: `f${i}.pdf`, createdBy: u, text: "" }));
    await db.insert(s.aiSourceDocs).values(ins);
    await expect(addSourceDocument(db, owner, { branchId: KD, title: "one too many", file: { bytes: paperPdf(PAPERS[0]), name: "x.pdf" } })).rejects.toThrow(/uploaded .* documents this hour/);
    await db.delete(s.aiSourceDocs).where(sql`${s.aiSourceDocs.title} like 'fill %'`);
  });
});

describe("M6: the job budget is reserved atomically before any paid work", () => {
  it("parallel reservations beyond the per-user cap are refused, and a refused generation never calls the search provider", async () => {
    const userId = DEMO_IDS.owner;
    const res = await Promise.allSettled(Array.from({ length: JOB_LIMITS.perUserHour + 6 }, () => reserveGenerationJob(db, { branchId: KD, userId, useWeb: false })));
    // the centre-wide running cap bites first (3 at once), so far fewer than the per-user number get through
    const ok = res.filter((r) => r.status === "fulfilled").length;
    expect(ok).toBeLessThanOrEqual(JOB_LIMITS.centreRunning);
    expect(ok).toBeGreaterThan(0);
    let searched = 0;
    const search = { name: "spy", search: async () => (searched++, []) };
    await expect(generateTest({ db, scope: owner, ip: "", llm: scriptedLlm(), search }, { batchId: DEMO_IDS.batchKdBank, exam: "SSC CGL Tier 1", count: 5, useWeb: true } as never)).rejects.toThrow(UserError);
    expect(searched).toBe(0);
    await db.delete(s.aiJobs);
  });
  it("a retry with the same work id returns the first result instead of paying again", async () => {
    const workId = crypto.randomUUID();
    const first = await gen({ title: "work id", workId });
    const calls = (await db.select().from(s.aiCalls)).length;
    const again = await gen({ title: "work id", workId });
    expect(again.testId).toBe(first.testId);
    expect((await db.select().from(s.aiCalls)).length).toBe(calls);
    expect((await db.select().from(s.aiJobs).where(eq(s.aiJobs.workId, workId))).length).toBe(1);
  });
  it("bounds a provider response before buffering it", async () => {
    const big = new Response(JSON.stringify({ data: [{ url: "https://x", markdown: "a".repeat(50_000) }] }), { headers: { "content-length": "9999999" } });
    await expect(readJsonBounded(big, 10_000)).rejects.toThrow(/too large/);
    const streamed = new Response(new ReadableStream({ start(c) { for (let i = 0; i < 20; i++) c.enqueue(new TextEncoder().encode("x".repeat(1000))); c.close(); } }));
    await expect(readJsonBounded(streamed, 5_000)).rejects.toThrow(/too large/);
    expect(await readJsonBounded(new Response('{"a":1}'), 100)).toEqual({ a: 1 });
  });
});

describe("M7: generation is validated first and saved all-or-nothing", () => {
  const counts = async () => ({
    q: (await db.select({ n: sql<number>`count(*)::int` }).from(s.questions))[0].n,
    meta: (await db.select({ n: sql<number>`count(*)::int` }).from(s.aiQuestionMeta))[0].n,
    runs: (await db.select({ n: sql<number>`count(*)::int` }).from(s.aiGenerationRuns))[0].n,
    tests: (await db.select({ n: sql<number>`count(*)::int` }).from(s.tests))[0].n,
    docs: (await db.select({ n: sql<number>`count(*)::int` }).from(s.aiSourceDocs))[0].n,
  });
  it("bad schedule parameters are rejected before any model call, search or write", async () => {
    let called = 0;
    const base = scriptedLlm();
    const spy = { ...base, chat: async (...a: Parameters<typeof base.chat>) => (called++, base.chat(...a)) };
    let searched = 0;
    const search = { name: "spy", search: async () => (searched++, []) };
    const before = await counts();
    await expect(generateTest({ db, scope: owner, ip: "", llm: spy, search }, { batchId: DEMO_IDS.batchKdBank, count: 5, useWeb: true, startsAt: "2030-01-02T10:00:00+05:30", endsAt: "2030-01-02T09:00:00+05:30" } as never)).rejects.toThrow(/window must end/);
    await expect(generateTest({ db, scope: owner, ip: "", llm: spy, search }, { batchId: DEMO_IDS.batchKdBank, count: 5, useWeb: true, durationMin: 200, startsAt: "2030-01-02T09:00:00+05:30", endsAt: "2030-01-02T10:00:00+05:30" } as never)).rejects.toThrow(/shorter than the duration/);
    expect(called).toBe(0);
    expect(searched).toBe(0);
    expect(await counts()).toEqual(before);
  });
  it("a failure while saving leaves no run, questions, flags or test; the same work id then succeeds once", async () => {
    await db.execute(sql`create or replace function r9d_block() returns trigger language plpgsql as $$ begin raise exception 'r9d forced failure'; end $$`);
    await db.execute(sql`create trigger r9d_block_tests before insert on tests for each row execute function r9d_block()`);
    const workId = crypto.randomUUID();
    const before = await counts();
    await expect(gen({ title: "M7", workId })).rejects.toThrow();
    expect(await counts()).toEqual(before);
    const [job] = await db.select().from(s.aiJobs).where(eq(s.aiJobs.workId, workId));
    expect(job.status).toBe("failed");
    await db.execute(sql`drop trigger r9d_block_tests on tests`);
    const ok = await gen({ title: "M7", workId });
    const again = await gen({ title: "M7", workId });
    expect(again.testId).toBe(ok.testId);
    expect((await db.select().from(s.aiJobs).where(eq(s.aiJobs.workId, workId)))[0].status).toBe("done");
    expect((await counts()).tests).toBe(before.tests + 1);
    // every question of the run has its review metadata
    const orphan = await db.execute(sql`select count(*)::int as n from questions q where q.created_by is not null and not exists (select 1 from ai_question_meta m where m.question_id = q.id) and q.id in (select question_id from test_questions where test_id = ${ok.testId})`);
    expect((orphan as unknown as { rows: { n: number }[] }).rows[0].n).toBe(0);
  });
});

describe("M14: autosave, final submit and the stored score agree", () => {
  let ctx: StudentContext;
  let testId: string;
  let qids: string[];
  beforeAll(async () => {
    ctx = (await studentContext(db, DEMO_IDS.student2))!;
    const batchId = ctx.batchIds[0];
    const bank = await db.select().from(s.questions).where(eq(s.questions.branchId, ctx.branchId)).limit(3);
    expect(bank.length).toBeGreaterThanOrEqual(2);
    const now = Date.now();
    const t = await createTest(db, owner, { batchId, title: "M14", startsAt: new Date(now - 3600_000), endsAt: new Date(now + 36 * 3600_000), durationMin: 60, marks: 100, negative: 0, picks: bank.map((q) => ({ questionId: q.id })) });
    testId = t.id;
    await db.update(s.tests).set({ status: "published" }).where(eq(s.tests.id, testId));
    qids = (await db.select().from(s.testQuestions).where(eq(s.testQuestions.testId, testId))).map((q) => q.id);
  });
  it("a submit with an unknown question saves none of its answers and leaves the attempt open", async () => {
    const a = await startAttempt(db, ctx, testId);
    await expect(submitAttempt(db, ctx, a.id, { [qids[0]]: { options: [0] }, [crypto.randomUUID()]: { options: [1] } })).rejects.toThrow(UserError);
    expect((await db.select().from(s.attemptAnswers).where(eq(s.attemptAnswers.attemptId, a.id))).length).toBe(0);
    expect((await db.select().from(s.attempts).where(eq(s.attempts.id, a.id)))[0].submittedAt).toBeNull();
  });
  it("the stored score is the score of the stored answers, and a late autosave changes nothing", async () => {
    const a = await startAttempt(db, ctx, testId);
    await saveAnswer(db, ctx, a.id, qids[0], { options: [0] });
    const r = await submitAttempt(db, ctx, a.id, { [qids[1]]: { options: [1] } });
    await expect(saveAnswer(db, ctx, a.id, qids[0], { options: [2] })).rejects.toThrow(/closed/);
    const rows = await db.select().from(s.attemptAnswers).where(eq(s.attemptAnswers.attemptId, a.id));
    expect(rows.length).toBe(2);
    const done = (await db.select().from(s.attempts).where(eq(s.attempts.id, a.id)))[0];
    expect(done.correct! + done.wrong! + done.skipped!).toBe(qids.length);
    expect(r.attempt.scoreHundredths).toBe(done.scoreHundredths);
    const again = await submitAttempt(db, ctx, a.id, { [qids[0]]: { options: [3] } });
    expect(again.already).toBe(true);
  });
  it("the first attempt cannot start on a test that was hidden", async () => {
    const ctx3 = (await studentContext(db, DEMO_IDS.student))!;
    const hidden = (await db.select().from(s.tests).where(eq(s.tests.id, testId)))[0];
    await db.update(s.tests).set({ status: "draft" }).where(eq(s.tests.id, hidden.id));
    await expect(startAttempt(db, ctx3, testId)).rejects.toThrow();
    await db.update(s.tests).set({ status: "published" }).where(eq(s.tests.id, hidden.id));
  });
});

describe("L1: source coverage is honest and deleting a source deletes its stored original", () => {
  it("a document with no recognisable questions is flagged as unusable, not 'ready as study material'", async () => {
    const r = await addSourceDocument(db, owner, { branchId: KD, title: "Plain notes", kind: "notes", text: "Photosynthesis happens in the chloroplast of plant cells. It converts light into chemical energy stored as glucose." });
    expect(r.status).toBe("no_questions");
    expect(r.message).toMatch(/cannot be used as a style example/);
    expect(r.message).not.toMatch(/study material/);
    const [doc] = await db.select().from(s.aiSourceDocs).where(eq(s.aiSourceDocs.id, r.id));
    expect(doc.text).toBe("");
  });
  it("removing a source deletes the stored object and clears the text; a failed deletion is retried by the sweeper", async () => {
    const r = await addSourceDocument(db, owner, { branchId: KD, title: "Temp paper", file: { bytes: paperPdf(PAPERS[1]), name: "temp.pdf" } });
    const [doc] = await db.select().from(s.aiSourceDocs).where(eq(s.aiSourceDocs.id, r.id));
    expect(doc.storageKey).not.toBe("");
    expect(readDemoFile(doc.storageKey)).not.toBeNull();
    await removeSourceDoc(db, owner, r.id);
    expect(readDemoFile(doc.storageKey)).toBeNull();
    const [gone] = await db.select().from(s.aiSourceDocs).where(eq(s.aiSourceDocs.id, r.id));
    expect(gone.storageKey).toBe("");
    expect(gone.text).toBe("");
    // a store that is down keeps the key so the sweeper can retry
    const r2 = await addSourceDocument(db, owner, { branchId: KD, title: "Temp paper 2", file: { bytes: paperPdf(PAPERS[2]), name: "temp2.pdf" } });
    const [d2] = await db.select().from(s.aiSourceDocs).where(eq(s.aiSourceDocs.id, r2.id));
    await db.update(s.aiSourceDocs).set({ storageKind: "r2", deletedAt: new Date() }).where(eq(s.aiSourceDocs.id, r2.id));
    expect(await purgeDeletedSourceObjects(db)).toBe(0);
    expect((await db.select().from(s.aiSourceDocs).where(eq(s.aiSourceDocs.id, r2.id)))[0].storageKey).toBe(d2.storageKey);
    await db.update(s.aiSourceDocs).set({ storageKind: "demo" }).where(eq(s.aiSourceDocs.id, r2.id));
    expect(await purgeDeletedSourceObjects(db)).toBe(1);
    expect(readDemoFile(d2.storageKey)).toBeNull();
    void storeFor;
  });
});
