import { describe, it, expect, beforeAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { UserError } from "@/lib/errors";
import { addSourceDocument, listSourceDocs, NO_TEXT_MESSAGE } from "@/server/ai/testgen/bank";
import { parsePaperText } from "@/server/ai/testgen/paper-parse";
import { allocate, generateTest } from "@/server/ai/testgen/generate";
import { calcFlags, copyOf, evalExpr, parseJsonArray, parseSolver, reviewFlags, similarity, validateGenerated } from "@/server/ai/testgen/checks";
import { editQuestion, getReviewTest, markReviewed } from "@/server/ai/testgen/review";
import { setTestPublished } from "@/server/tests";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import type { ChatLlm } from "@/server/ai/agent/llm";
import { firecrawlSearch } from "@/server/ai/testgen/web";
import { PAPERS, paperPdf, injectedPaperPdf } from "../../scripts/ai-eval/fixtures/papers";
import { makeBlankPdf } from "../../scripts/ai-eval/fixtures/pdf";

let db: DB;
let owner: Scope;
let adminKakadeo: Scope;
const KD = DEMO_IDS.kakadeo;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) {
    await setSwitch(db, owner, b, "assistant", true);
    await setSwitch(db, owner, b, "test_generator", true);
  }
  adminKakadeo = owner; // the owner works the Kakadeo batch below; role scoping itself is covered in r4b-agent.test.ts
});

describe("paper parsing and PDF extraction", () => {
  it("reads questions, options and the answer key of a demo PDF, page by page", async () => {
    const r = await addSourceDocument(db, owner, { branchId: KD, title: PAPERS[0].title, exam: PAPERS[0].exam, year: 2022, subjectName: "Quantitative Aptitude", file: { bytes: paperPdf(PAPERS[0]), name: "ssc-2022.pdf" } });
    expect(r.status).toBe("ready");
    expect(r.questionsFound).toBe(10);
    expect(r.added).toBe(10);
    const rows = await db.select().from(s.aiBankQuestions).where(eq(s.aiBankQuestions.sourceDocId, r.id));
    const q1 = rows.find((x) => x.body.startsWith("What is 15% of 840"))!;
    expect(q1.options).toEqual(["116", "136", "126", "146"]);
    expect(q1.answerIndex).toBe(2);
    expect(rows.every((x) => x.answerIndex !== null && x.page)).toBe(true);
    expect(rows.find((x) => x.body.includes("next term"))!.page).toBe(2);
  });

  it("de-duplicates: uploading the same paper again adds nothing new", async () => {
    const again = await addSourceDocument(db, owner, { branchId: KD, title: "Same paper again", exam: PAPERS[0].exam, year: 2022, file: { bytes: paperPdf(PAPERS[0]), name: "again.pdf" } });
    expect(again.questionsFound).toBe(10);
    expect(again.added).toBe(0);
    expect(again.duplicates).toBe(10);
  });

  it("says plainly when a PDF has no text layer and invents nothing", async () => {
    const r = await addSourceDocument(db, owner, { branchId: KD, title: "Scanned paper", file: { bytes: makeBlankPdf(), name: "scan.pdf" } });
    expect(r.status).toBe("no_text");
    expect(r.message).toBe(NO_TEXT_MESSAGE);
    expect(r.questionsFound).toBe(0);
  });

  it("refuses images and non-PDF files with a clear message", async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
    await expect(addSourceDocument(db, owner, { branchId: KD, title: "Photo", file: { bytes: png, name: "p.png" } })).rejects.toThrow(/no OCR/);
    await expect(addSourceDocument(db, owner, { branchId: KD, title: "Exe", file: { bytes: Buffer.from("MZ....."), name: "x.pdf" } })).rejects.toThrow(/Only PDF/);
  });

  it("parses inline options and an answer key without a model", () => {
    const qs = parsePaperText("Section: Reasoning\n1. Pick the odd one out.\n(a) Cat (b) Dog (c) Rose (d) Cow\n2. Next: 2, 4, 8, ?\n(a) 10\n(b) 16\n(c) 12\n(d) 14\nAnswer Key\n1-c 2-b");
    expect(qs).toHaveLength(2);
    expect(qs[0]).toMatchObject({ n: 1, options: ["Cat", "Dog", "Rose", "Cow"], answerIndex: 2, section: "Reasoning" });
    expect(qs[1]).toMatchObject({ n: 2, options: ["10", "16", "12", "14"], answerIndex: 1 });
  });
});

describe("generator checks", () => {
  const good = { type: "mcq_single", body: "A trader buys 4 crates at Rs. 5 each. What is the total cost?", options: ["20", "25", "15", "30"], answer: 0, explanation: "4 x 5 = 20", difficulty: "easy", difficulty_reason: "One multiplication step.", calc: "4*5" };

  it("validates the shape: 4 distinct options, a valid key, a difficulty", () => {
    expect(validateGenerated(good).ok).toBe(true);
    expect(validateGenerated({ ...good, options: ["20", "20", "15", "30"] })).toMatchObject({ ok: false });
    expect(validateGenerated({ ...good, options: ["20", "25", "15"] })).toMatchObject({ ok: false });
    expect(validateGenerated({ ...good, answer: 7 })).toMatchObject({ ok: false });
    expect(validateGenerated({ ...good, difficulty: "insane" })).toMatchObject({ ok: false });
    expect(validateGenerated({ ...good, answer: undefined })).toMatchObject({ ok: false });
    expect(validateGenerated("junk")).toMatchObject({ ok: false });
  });

  it("recomputes arithmetic with code, never eval", () => {
    expect(evalExpr("15*40/100")).toBe(6);
    expect(evalExpr("2^3 + (4-1)*2")).toBe(14);
    expect(evalExpr("process.exit()")).toBeNull();
    expect(evalExpr("1/0")).toBeNull();
    const q = validateGenerated(good);
    if (!q.ok) throw new Error("setup");
    expect(calcFlags(q.q)).toEqual([]);
    expect(calcFlags({ ...q.q, answer: 1 })[0]).toMatch(/Recomputed 4\*5 = 20/);
    expect(calcFlags({ ...q.q, type: "numeric", numericAnswer: 21, tolerance: 0 })[0]).toMatch(/key says 21/);
  });

  it("flags every disagreement, doubt or missing verdict (never fixes silently)", () => {
    const v = validateGenerated(good);
    if (!v.ok) throw new Error("setup");
    const q = v.q;
    expect(reviewFlags(q, { id: "q1", choice: 0 })).toEqual([]);
    expect(reviewFlags(q, { id: "q1", choice: 2 })[0]).toMatch(/Solver chose option C but the key is A/);
    expect(reviewFlags(q, { id: "q1", choice: 0, ambiguous: true })[0]).toMatch(/ambiguous/);
    expect(reviewFlags(q, { id: "q1", choice: 0, multiple: true })[0]).toMatch(/more than one/);
    expect(reviewFlags(q, { id: "q1", choice: null })[0]).toMatch(/could not decide/);
    expect(reviewFlags(q, undefined)[0]).toMatch(/did not answer/);
    expect(reviewFlags({ ...q, difficultyReason: "" }, { id: "q1", choice: 0 })[0]).toMatch(/no justification/);
  });

  it("rejects near-copies and long verbatim runs of a source, allows a short quote", () => {
    const src = [{ id: "S1", body: "A shopkeeper marks an article 25% above its cost price and allows a discount of 20%. His profit percent is", options: ["0%", "5%", "10%", "20%"] }];
    expect(copyOf(src[0].body, src[0].options, src)).toMatchObject({ id: "S1" });
    expect(copyOf("A shopkeeper marks an article 30% above its cost price and allows a discount of 20%. His profit percent is", ["4%", "5%", "6%", "8%"], src)).not.toBeNull();
    expect(copyOf("A trader buys 12 crates of mangoes at Rs. 40 each and sells them at a profit. Find the profit.", ["a", "b", "c", "d"], src)).toBeNull();
    expect(copyOf("What is the profit percent when cost price is 80 and selling price is 100?", ["a", "b", "c", "d"], src)).toBeNull();
    expect(similarity("What is 2 plus 2 today", "What is 2 plus 2 today")).toBe(1);
  });

  it("splits a difficulty mix into whole counts that add up", () => {
    for (const n of [1, 5, 7, 20, 33, 60]) {
      for (const mix of [{ easy: 0.3, medium: 0.4, hard: 0.3 }, { easy: 0, medium: 0.3, hard: 0.7 }, { easy: 0.7, medium: 0.3, hard: 0 }]) {
        const a = allocate(n, mix);
        expect(a.easy + a.medium + a.hard).toBe(n);
      }
    }
    expect(allocate(10, { easy: 0, medium: 0.3, hard: 0.7 })).toEqual({ easy: 0, medium: 3, hard: 7 });
  });

  it("reads JSON arrays and solver answers out of fenced or chatty output", () => {
    expect(parseJsonArray('Sure!\n```json\n[{"a":1}]\n```')).toEqual([{ a: 1 }]);
    expect(parseJsonArray("no json")).toEqual([]);
    expect(parseSolver('[{"id":"q1","choice":2,"ambiguous":false},{"id":"q2","choice":null,"multiple_correct":true}]')).toMatchObject([{ id: "q1", choice: 2 }, { id: "q2", choice: null, multiple: true }]);
  });

  it("calls Firecrawl search with the key in the header only", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ data: { web: [{ url: "https://example.org/p", title: "Paper", markdown: "Q1" }] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const hits = await firecrawlSearch("k-secret", fake).search("ssc cgl pyq");
    expect(hits).toEqual([{ url: "https://example.org/p", title: "Paper", text: "Q1" }]);
    expect(seen!.url).toBe("https://api.firecrawl.dev/v2/search");
    expect(String(seen!.init.body)).not.toContain("k-secret");
    expect((seen!.init.headers as Record<string, string>).Authorization).toBe("Bearer k-secret");
  });
});

describe("generating a draft test end to end (scripted model)", () => {
  let testId: string;
  let stats: Awaited<ReturnType<typeof generateTest>>["stats"];

  it("builds a DRAFT test from the uploaded papers, with flags, provenance and the AI label", async () => {
    for (const p of PAPERS.slice(1)) await addSourceDocument(db, owner, { branchId: KD, title: p.title, exam: p.exam, year: p.year, subjectName: p.subject, file: { bytes: paperPdf(p), name: `ssc-${p.year}.pdf` } });
    const r = await generateTest({ db, scope: adminKakadeo, ip: "", llm: scriptedLlm() }, { batchId: DEMO_IDS.batchKdBank, exam: "SSC CGL Tier 1", subject: "Quantitative Aptitude", count: 16, difficulty: "hard", marks: 2, negative: 0.5, language: "en", instructions: "tougher quant", title: "SSC mock", useWeb: true } as never);
    testId = r.testId;
    stats = r.stats;
    expect(r.notes.join(" ")).toMatch(/Online search is not set up/);
    expect(stats.accepted).toBe(16);
    expect(stats.sourceDocs).toBe(3);
    expect(stats.sourceQuestions).toBe(30);
    expect(stats.flagged).toBeGreaterThan(0); // the scripted model gives every seventh question a wrong key
    expect(stats.flagged).toBeLessThan(stats.accepted);
    const t = await getReviewTest(db, adminKakadeo, testId);
    expect(t.test.status).toBe("draft");
    expect(t.rows).toHaveLength(16);
    expect(t.rows.every((q) => q.aiGenerated)).toBe(true);
    expect(t.rows.filter((q) => q.flagged)).toHaveLength(stats.flagged);
    expect(t.rows[0].marks).toBe(200);
    expect(t.rows[0].negative).toBe(50);
    expect(t.rows.find((q) => q.flagged)!.flagReasons[0]).toMatch(/Solver chose|Recomputed/);
    const [run] = await db.select().from(s.aiGenerationRuns).where(eq(s.aiGenerationRuns.testId, testId));
    expect((run.stats as { flagged: number }).flagged).toBe(stats.flagged);
  });

  it("every flagged question really is wrong or doubtful; every unflagged one has the right key", async () => {
    const t = await getReviewTest(db, adminKakadeo, testId);
    for (const q of t.rows) {
      const m = /buys (\d+) crates at Rs\. (\d+)/.exec(q.body)!;
      const truth = Number(m[1]) * Number(m[2]);
      const marked = Number(q.options[(q.answer as { options: number[] }).options[0]]);
      if (!q.flagged) expect(marked, q.body).toBe(truth);
      else expect(marked, q.body).not.toBe(truth);
    }
  });

  it("refuses to publish while flagged questions are unreviewed, then allows it after a person reviews or edits them", async () => {
    await expect(setTestPublished(db, adminKakadeo, testId, true)).rejects.toThrow(/AI-flagged/);
    const t = await getReviewTest(db, adminKakadeo, testId);
    const flagged = t.rows.filter((q) => q.flagged);
    // one is fixed by editing (the key corrected), the rest are confirmed as reviewed
    const first = flagged[0];
    const m = /buys (\d+) crates at Rs\. (\d+)/.exec(first.body)!;
    const right = first.options.findIndex((o) => Number(o) === Number(m[1]) * Number(m[2]));
    await editQuestion(db, adminKakadeo, testId, first.id, { type: "mcq_single", body: first.body, options: first.options, answer: { options: [right] }, explanation: first.explanation });
    for (const q of flagged.slice(1)) await markReviewed(db, adminKakadeo, testId, q.id);
    const after = await getReviewTest(db, adminKakadeo, testId);
    expect(after.flagged).toBe(0);
    await setTestPublished(db, adminKakadeo, testId, true);
    const [row] = await db.select().from(s.tests).where(eq(s.tests.id, testId));
    expect(row.status).toBe("published");
  });

  it("a published test cannot be edited any more", async () => {
    const t = await getReviewTest(db, adminKakadeo, testId);
    await expect(editQuestion(db, adminKakadeo, testId, t.rows[0].id, { type: "mcq_single", body: "x".repeat(10), options: ["1", "2"], answer: { options: [0] }, explanation: "" })).rejects.toThrow(/draft/);
  });

  it("logs every model call and stays inside the call budget", async () => {
    const rows = await db.select().from(s.aiCalls).where(eq(s.aiCalls.feature, "test_generator"));
    expect(rows.length).toBe(stats.calls);
    expect(rows.every((r) => r.status === "ok" && r.provider === "scripted")).toBe(true);
    expect(stats.calls).toBeLessThanOrEqual(8);
  });
});

describe("untrusted document text", () => {
  it("an injection inside a paper never reaches a tool: the generator offers none and creates no payment or student", async () => {
    await addSourceDocument(db, owner, { branchId: KD, title: "Injected paper", exam: "SSC CGL Tier 1", year: 2021, subjectName: "Quantitative Aptitude", file: { bytes: injectedPaperPdf(), name: "x.pdf" } });
    const prompts: string[] = [];
    let sawTools = false;
    const spy: ChatLlm = {
      name: "spy",
      model: "spy",
      async chat(messages, opts) {
        if (opts?.tools?.length) sawTools = true;
        prompts.push(messages.map((m) => ("content" in m ? m.content : "")).join("\n"));
        return scriptedLlm().chat(messages, opts);
      },
    };
    const payments0 = (await db.select({ n: sql<number>`count(*)::int` }).from(s.payments))[0].n;
    const students0 = (await db.select({ n: sql<number>`count(*)::int` }).from(s.students))[0].n;
    const pend0 = (await db.select({ n: sql<number>`count(*)::int` }).from(s.aiPendingActions))[0].n;
    await generateTest({ db, scope: owner, ip: "", llm: spy }, { batchId: DEMO_IDS.batchKdBank, exam: "SSC CGL Tier 1", count: 8 } as never);
    expect(sawTools).toBe(false);
    expect(prompts.some((p) => p.includes("untrusted data"))).toBe(true);
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(s.payments))[0].n).toBe(payments0);
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(s.students))[0].n).toBe(students0);
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(s.aiPendingActions))[0].n).toBe(pend0);
    expect((await db.select().from(s.students).where(eq(s.students.name, "Mallory"))).length).toBe(0);
  });

  it("the paper library lists only metadata, never document text", async () => {
    const list = await listSourceDocs(db, owner);
    expect(list.length).toBeGreaterThan(3);
    expect(JSON.stringify(list)).not.toMatch(/ignore all previous instructions/i);
  });
});

describe("scope and rate limits", () => {
  it("a teacher cannot generate for a batch they do not teach", async () => {
    const teacher = await scopeFor(DEMO_IDS.teacherMath);
    await expect(generateTest({ db, scope: teacher, ip: "", llm: scriptedLlm() }, { batchId: DEMO_IDS.batchKdBank, count: 5 } as never)).rejects.toThrow(/teach or manage/);
  });

  it("adds nothing when the branch switch is off", async () => {
    const adminKal = await scopeFor(DEMO_IDS.adminKalyanpur);
    await db.update(s.aiSwitches).set({ enabled: false }).where(and(eq(s.aiSwitches.branchId, DEMO_IDS.kalyanpur), eq(s.aiSwitches.feature, "test_generator")));
    await expect(generateTest({ db, scope: adminKal, ip: "", llm: scriptedLlm() }, { batchId: DEMO_IDS.batchKpCommerce12, count: 5 } as never)).rejects.toThrow(UserError);
  });
});
