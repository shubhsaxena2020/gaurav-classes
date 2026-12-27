import { describe, it, expect, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { DEMO_TEST_IDS } from "@/db/seed-phase67";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { parentChildren, studentContext, viewerContext, type StudentContext } from "@/server/access";
import { feeView, newContent, todaysClasses } from "@/server/family";
import { linkParent, listParents } from "@/server/parents";
import { createStudent } from "@/server/students";
import {
  attemptPaper,
  createQuestion,
  createTest,
  finalizeExpired,
  getTestForStaff,
  importQuestions,
  listBankSubjects,
  listQuestions,
  listTests,
  publishResults,
  removeTest,
  resultsList,
  saveAnswer,
  setTestPublished,
  startAttempt,
  studentResult,
  studentTests,
  submitAttempt,
  testResults,
} from "@/server/tests";
import { CSV_TEMPLATE, cleanResponse, fmtMarks, grade, marksFor, parseCsv, parseMarks, parseQuestionCsv, rankScores, scoreAttempt, topicAnalysis } from "@/server/tests-core";
import { canAccessPath } from "@/lib/permissions";
import { AuthzError, UserError } from "@/lib/errors";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;
let teacherMath: Scope;
let teacherPhysics: Scope;
let teacherCommerce: Scope;
let demo: StudentContext;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const tqId = (test: number, k: number) => `00000000-0000-4000-8000-${String(1800 + test * 10 + k).padStart(12, "0")}`;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}
/** A student context without a login, for the seeded students that have no user. */
const ctxFor = (studentId: string, branchId: string, batchIds: string[]): StudentContext => ({ studentId, branchId, name: "x", phone: "", batchIds });

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
  teacherMath = await scopeFor(DEMO_IDS.teacherMath);
  teacherPhysics = await scopeFor(DEMO_IDS.teacherPhysics);
  teacherCommerce = await scopeFor(DEMO_IDS.teacherCommerce);
  demo = (await studentContext(db, DEMO_IDS.student))!;
});

// ---------------------------------------------------------------------------------------------
describe("marks arithmetic and grading", () => {
  it("parses and prints marks in hundredths", () => {
    expect(parseMarks("4")).toBe(400);
    expect(parseMarks("0.25")).toBe(25);
    expect(parseMarks("1,5")).toBe(150);
    expect(parseMarks("-1")).toBeNull();
    expect(parseMarks("1.234")).toBeNull();
    expect(fmtMarks(400)).toBe("4");
    expect(fmtMarks(25)).toBe("0.25");
    expect(fmtMarks(-150)).toBe("-1.5");
  });

  it("single choice: exactly the right option; multi: exactly the right set, no partial credit", () => {
    expect(grade("mcq_single", { options: [2] }, { options: [2] })).toBe("correct");
    expect(grade("mcq_single", { options: [2] }, { options: [1] })).toBe("wrong");
    expect(grade("mcq_multi", { options: [0, 2] }, { options: [0, 2] })).toBe("correct");
    expect(grade("mcq_multi", { options: [0, 2] }, { options: [0] })).toBe("wrong");
    expect(grade("mcq_multi", { options: [0, 2] }, { options: [0, 1, 2] })).toBe("wrong");
    expect(grade("mcq_single", { options: [2] }, null)).toBe("skipped");
  });

  it("numeric: within the tolerance counts, outside does not", () => {
    const a = { value: 3.5, tolerance: 0.01 };
    expect(grade("numeric", a, { value: "3.5" })).toBe("correct");
    expect(grade("numeric", a, { value: "3,51" })).toBe("correct");
    expect(grade("numeric", a, { value: "3.52" })).toBe("wrong");
    expect(grade("numeric", { value: 8, tolerance: 0 }, { value: "8" })).toBe("correct");
  });

  it("cleans client responses: junk, out-of-range and wrong-shape answers become skipped", () => {
    expect(cleanResponse("mcq_single", 4, { options: [1, 1] })).toEqual({ options: [1] });
    expect(cleanResponse("mcq_single", 4, { options: [1, 2] })).toBeNull();
    expect(cleanResponse("mcq_single", 4, { options: [9] })).toBeNull();
    expect(cleanResponse("mcq_multi", 4, { options: [2, 0, 2] })).toEqual({ options: [0, 2] });
    expect(cleanResponse("numeric", 0, { value: "abc" })).toBeNull();
    expect(cleanResponse("numeric", 0, { value: " 12 " })).toEqual({ value: "12" });
    expect(cleanResponse("numeric", 0, "x")).toBeNull();
  });

  it("matches a hand-computed fixture with negative marking", () => {
    // 6 questions. Marks / negative (hundredths): Q1 4/1, Q2 4/1, Q3 4/2 (multi), Q4 4/1 (numeric), Q5 2/0.5, Q6 2/0.5.
    const qs = [
      { id: "q1", type: "mcq_single" as const, options: ["a", "b", "c", "d"], answer: { options: [1] }, marks: 400, negative: 100 },
      { id: "q2", type: "mcq_single" as const, options: ["a", "b", "c", "d"], answer: { options: [0] }, marks: 400, negative: 100 },
      { id: "q3", type: "mcq_multi" as const, options: ["a", "b", "c", "d"], answer: { options: [0, 3] }, marks: 400, negative: 200 },
      { id: "q4", type: "numeric" as const, options: [], answer: { value: 3.5, tolerance: 0.01 }, marks: 400, negative: 100 },
      { id: "q5", type: "mcq_single" as const, options: ["a", "b"], answer: { options: [1] }, marks: 200, negative: 50 },
      { id: "q6", type: "mcq_single" as const, options: ["a", "b"], answer: { options: [0] }, marks: 200, negative: 50 },
    ];
    // Q1 right (+4), Q2 wrong (-1), Q3 partly right set {0} so wrong (-2), Q4 right (+4), Q5 wrong (-0.5), Q6 skipped (0).
    const r = scoreAttempt(qs, new Map<string, unknown>([["q1", { options: [1] }], ["q2", { options: [2] }], ["q3", { options: [0] }], ["q4", { value: "3.5" }], ["q5", { options: [0] }]]));
    expect(r.score).toBe(400 - 100 - 200 + 400 - 50); // 4.50 marks
    expect(fmtMarks(r.score)).toBe("4.5");
    expect([r.correct, r.wrong, r.skipped]).toEqual([2, 3, 1]);
    expect(marksFor("wrong", 400, 100)).toBe(-100);
  });

  it("ranks with ties sharing a rank and skipping the next (1, 2, 2, 4)", () => {
    const out = rankScores([{ score: 5 }, { score: 9 }, { score: 5 }, { score: 1 }]);
    expect(out.map((o) => o.rank)).toEqual([1, 2, 2, 4]);
    expect(rankScores([])).toEqual([]);
  });

  it("topic analysis sorts the weakest topic first and never shows a negative percent", () => {
    const t = topicAnalysis([
      { subject: "Maths", chapter: "Algebra", verdict: "correct", delta: 400, marks: 400 },
      { subject: "Maths", chapter: "Algebra", verdict: "wrong", delta: -100, marks: 400 },
      { subject: "Maths", chapter: "Geometry", verdict: "wrong", delta: -100, marks: 400 },
    ]);
    expect(t.map((x) => x.chapter)).toEqual(["Geometry", "Algebra"]);
    expect(t[0].percent).toBe(0);
    expect(t[1]).toMatchObject({ obtained: 300, max: 800, percent: 37.5, correct: 1, wrong: 1 });
  });
});

// ---------------------------------------------------------------------------------------------
describe("CSV import of questions", () => {
  it("parses quoted commas, doubled quotes and line breaks", () => {
    expect(parseCsv('a,"b,c","say ""hi"""\n1,2,3\r\n\r\n"x\ny",z,')).toEqual([["a", "b,c", 'say "hi"'], ["1", "2", "3"], ["x\ny", "z", ""]]);
  });

  it("accepts the shipped template", () => {
    const { rows, issues } = parseQuestionCsv(CSV_TEMPLATE);
    expect(issues).toEqual([]);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ type: "mcq_single", answer: { options: [2] }, difficulty: "easy" });
    expect(rows[1]).toMatchObject({ type: "mcq_multi", answer: { options: [0, 2] } });
    expect(rows[2]).toMatchObject({ type: "numeric", answer: { value: 180, tolerance: 0.5 } });
  });

  it("reports every bad row with its line number and imports nothing", () => {
    const csv = [
      "type,chapter,difficulty,question,option_a,option_b,option_c,option_d,answer,tolerance,explanation",
      "single,A,easy,Good question,1,2,3,4,B,,",
      "single,A,easy,Answer outside the options,1,2,,,D,,",
      "multi,A,easy,Gap in options,1,,3,,A,,",
      "weird,A,easy,Bad type,1,2,,,A,,",
      "numeric,A,easy,Needs a number,,,,,abc,,",
      "single,A,extreme,Bad difficulty,1,2,,,A,,",
    ].join("\n");
    const { rows, issues } = parseQuestionCsv(csv);
    expect(rows).toEqual([]);
    expect(issues.map((i) => i.line)).toEqual([3, 4, 5, 6, 7]);
  });

  it("imports into the branch bank all-or-nothing, only for staff of that branch", async () => {
    const [maths] = (await listBankSubjects(db)).filter((x) => x.name === "Maths");
    const before = (await listQuestions(db, adminGeeta)).length;
    const bad = await importQuestions(db, adminGeeta, { branchId: DEMO_IDS.geeta, subjectId: maths.id, csv: CSV_TEMPLATE + "single,A,easy,Broken,1,2,,,Z,,\n" });
    expect(bad.imported).toBe(0);
    expect(bad.issues.length).toBe(1);
    expect((await listQuestions(db, adminGeeta)).length).toBe(before);
    const ok = await importQuestions(db, adminGeeta, { branchId: DEMO_IDS.geeta, subjectId: maths.id, csv: CSV_TEMPLATE });
    expect(ok.imported).toBe(3);
    expect((await listQuestions(db, adminGeeta)).length).toBe(before + 3);
    await expect(importQuestions(db, adminKalyanpur, { branchId: DEMO_IDS.geeta, subjectId: maths.id, csv: CSV_TEMPLATE })).rejects.toThrow(AuthzError);
  });
});

// ---------------------------------------------------------------------------------------------
describe("scoring on the seeded test matches the hand computation", () => {
  it("Algebra Unit Test 1: 15, 10 and 7 marks out of 20, ranked 1, 2, 3", async () => {
    const res = await testResults(db, teacherMath, DEMO_TEST_IDS.algebra);
    expect(res.max).toBe(2000);
    expect(res.rows.map((r) => [r.name, r.score, r.rank])).toEqual([
      ["Demo Student", 1500, 1],
      ["Aarav Demo Sharma", 1000, 2],
      ["Diya Demo Verma", 700, 3],
    ]);
    expect(res.rows[0]).toMatchObject({ correct: 4, wrong: 1, skipped: 0 });
    expect(res.rows[1]).toMatchObject({ correct: 3, wrong: 2, skipped: 0 });
    expect(res.rows[2]).toMatchObject({ correct: 2, wrong: 1, skipped: 2 });
    expect(res.average).toBe(1067);
    expect(res.notAttempted).toBe(0);
    // Topic analysis: everything here is Algebra: 15+10+7 = 32 of 60 marks.
    expect(res.topics).toHaveLength(1);
    expect(res.topics[0]).toMatchObject({ chapter: "Algebra", obtained: 3200, max: 6000 });
  });

  it("a student's own result has their score, rank, per-question review and topic analysis", async () => {
    const r = (await studentResult(db, demo, DEMO_TEST_IDS.algebra))!;
    expect(r).toMatchObject({ score: 1500, max: 2000, rank: 1, participants: 3, correct: 4, wrong: 1 });
    expect(r.review).toHaveLength(5);
    expect(r.review[3]).toMatchObject({ verdict: "wrong", delta: -100, yourAnswer: "B. 10", correctAnswer: "C. 12" });
    expect(r.topics[0]).toMatchObject({ chapter: "Algebra", percent: 75 });
    const list = await resultsList(db, demo);
    expect(list.map((x) => [x.title, x.score, x.rank])).toEqual([["Algebra Unit Test 1", 1500, 1]]);
  });

  it("fractional negative marking stays exact (0.25 per wrong answer)", async () => {
    const [maths] = (await listBankSubjects(db)).filter((x) => x.name === "Maths");
    const mk = async (body: string, right: number) => (await createQuestion(db, teacherMath, { branchId: DEMO_IDS.geeta, subjectId: maths.id, chapter: "Fraction", type: "mcq_single", body, options: ["a", "b"], answer: { options: [right] }, explanation: "", difficulty: "easy" })).id;
    const qs = [await mk("Fraction one", 0), await mk("Fraction two", 0), await mk("Fraction three", 1)];
    const now = Date.now();
    const t = await createTest(db, teacherMath, { batchId: DEMO_IDS.batchGnMaths10, title: "Fraction test", startsAt: new Date(now - DAY), endsAt: new Date(now + DAY), durationMin: 30, marks: parseMarks("2")!, negative: parseMarks("0.25")!, picks: qs.map((questionId) => ({ questionId })) });
    await setTestPublished(db, teacherMath, t.id, true);
    const a = await startAttempt(db, demo, t.id, new Date(now));
    const sheet = await getTestForStaff(db, teacherMath, t.id);
    const ids = sheet.questions.map((q) => q.id);
    // Q1 right (+2), Q2 wrong (-0.25), Q3 wrong (-0.25): 1.50 marks.
    await submitAttempt(db, demo, a.id, { [ids[0]]: { options: [0] }, [ids[1]]: { options: [1] }, [ids[2]]: { options: [0] } }, new Date(now + 60_000));
    const res = await testResults(db, teacherMath, t.id, new Date(now + 2 * 60_000));
    expect(res.rows[0].score).toBe(150);
  });
});

// ---------------------------------------------------------------------------------------------
describe("attempts: one chance, server-side time, no reopening", () => {
  const geometry = DEMO_TEST_IDS.geometry;

  it("hides drafts, other batches and other branches' tests from the student", async () => {
    const list = await studentTests(db, demo);
    const titles = list.map((t) => t.title);
    expect(titles).toEqual(expect.arrayContaining(["Algebra Unit Test 1", "Geometry Quick Test", "Mensuration Test"]));
    expect(titles).not.toContain("Linear Equations (draft)");
    expect(titles).not.toContain("Partnership Accounts Test");
    const states = Object.fromEntries(list.map((t) => [t.title, t.state]));
    expect(states).toMatchObject({ "Algebra Unit Test 1": "results", "Geometry Quick Test": "open", "Mensuration Test": "upcoming" });
    // Direct access to another batch's test, a draft or a test that has not started is refused.
    await expect(startAttempt(db, demo, DEMO_TEST_IDS.partnership)).rejects.toThrow(AuthzError);
    await expect(startAttempt(db, demo, DEMO_TEST_IDS.draft)).rejects.toThrow(AuthzError);
    await expect(startAttempt(db, demo, DEMO_TEST_IDS.mensuration)).rejects.toThrow(UserError);
    expect(await attemptPaper(db, demo, DEMO_TEST_IDS.partnership)).toBeNull();
    expect(await studentResult(db, demo, DEMO_TEST_IDS.partnership)).toBeNull();
    // The Kalyanpur student sees their own batch's test and none of Geeta Nagar's.
    const kp = (await studentContext(db, DEMO_IDS.student2))!;
    expect((await studentTests(db, kp)).map((t) => t.title)).toEqual(["Partnership Accounts Test"]);
  });

  it("the paper holds no answers or explanations", async () => {
    const a = await startAttempt(db, demo, geometry);
    expect(a.studentId).toBe(demo.studentId);
    const paper = (await attemptPaper(db, demo, geometry))!;
    expect(paper.questions).toHaveLength(4);
    const json = JSON.stringify(paper);
    expect(json).not.toContain("explanation");
    expect(json).not.toContain('"answer"');
    expect(json).not.toContain("Always 180");
    expect(paper.deadlineAt.getTime() - a.startedAt.getTime()).toBe(20 * 60_000);
  });

  it("autosaves answers, scores on submit, and a submitted attempt cannot be reopened or changed", async () => {
    const paper = (await attemptPaper(db, demo, geometry))!;
    const [q1, q2, q3, q4] = paper.questions.map((q) => q.id);
    await saveAnswer(db, demo, paper.attemptId, q1, { options: [1] }); // right (+4)
    await saveAnswer(db, demo, paper.attemptId, q2, { value: "6" }); // hypotenuse is 5: wrong (-1)
    await saveAnswer(db, demo, paper.attemptId, q2, { value: "5" }); // changed to right (+4)
    await saveAnswer(db, demo, paper.attemptId, q3, { options: [0] }); // multi: A only, so wrong (-1)
    await saveAnswer(db, demo, paper.attemptId, q4, { options: [2] }); // right (+4)
    await saveAnswer(db, demo, paper.attemptId, q4, null); // cleared again: skipped (0)
    expect((await attemptPaper(db, demo, geometry))!.saved[q2]).toEqual({ value: "5" });
    const first = await submitAttempt(db, demo, paper.attemptId, undefined);
    expect(first.already).toBe(false);
    expect(first.attempt).toMatchObject({ scoreHundredths: 400 + 400 - 100, correct: 2, wrong: 1, skipped: 1, autoSubmitted: false });
    // Closed for good.
    expect(await attemptPaper(db, demo, geometry)).toBeNull();
    await expect(saveAnswer(db, demo, paper.attemptId, q4, { options: [2] })).rejects.toThrow(UserError);
    const again = await submitAttempt(db, demo, paper.attemptId, { [q1]: { options: [0] } });
    expect(again.already).toBe(true);
    expect(again.attempt.scoreHundredths).toBe(700);
    const same = await startAttempt(db, demo, geometry);
    expect(same.id).toBe(paper.attemptId);
    expect(await db.select().from(s.attempts).where(eq(s.attempts.testId, geometry))).toHaveLength(1);
  });

  it("hides score, rank and answers until the teacher publishes results", async () => {
    expect((await studentTests(db, demo)).find((t) => t.id === geometry)!.state).toBe("submitted");
    expect(await studentResult(db, demo, geometry)).toBeNull();
    expect((await resultsList(db, demo)).map((r) => r.title)).not.toContain("Geometry Quick Test");
    // The window is still open (to +20 days), so results cannot be published yet.
    await expect(publishResults(db, teacherMath, geometry, true)).rejects.toThrow(/after the test window closes/);
    const later = new Date(Date.now() + 21 * DAY);
    await publishResults(db, teacherMath, geometry, true, later);
    expect(await studentResult(db, demo, geometry)).toBeNull();
    expect((await studentResult(db, demo, geometry, later))!.score).toBe(700);
  });

  it("enforces the window server-side: not before it opens, not after it closes, deadline never beyond the window end", async () => {
    const t = await createTest(db, adminGeeta, { batchId: DEMO_IDS.batchGnMaths10, title: "Window test", startsAt: new Date(Date.now() + HOUR), endsAt: new Date(Date.now() + 2 * HOUR), durationMin: 45, marks: 400, negative: 100, picks: [{ questionId: (await listQuestions(db, adminGeeta))[0].id }] });
    await setTestPublished(db, adminGeeta, t.id, true);
    const aarav = ctxFor(DEMO_IDS.stuAarav, DEMO_IDS.geeta, [DEMO_IDS.batchGnMaths10]);
    await expect(startAttempt(db, aarav, t.id, new Date(Date.now() + 30 * 60_000))).rejects.toThrow(/not started/);
    await expect(startAttempt(db, aarav, t.id, new Date(Date.now() + 3 * HOUR))).rejects.toThrow(/over/);
    // Starting 30 minutes before the end with a 45 minute duration: the deadline is clamped to the window end.
    const a = await startAttempt(db, aarav, t.id, new Date(Date.now() + 90 * 60_000));
    expect(a.deadlineAt.getTime()).toBe(t.endsAt.getTime());
  });

  it("rejects a late submit: only answers saved before the deadline count", async () => {
    const aarav = ctxFor(DEMO_IDS.stuAarav, DEMO_IDS.geeta, [DEMO_IDS.batchGnMaths10]);
    const t0 = new Date(Date.now() + 60_000);
    const a = await startAttempt(db, aarav, DEMO_TEST_IDS.geometry, t0);
    const [q1, q2] = (await getTestForStaff(db, teacherMath, DEMO_TEST_IDS.geometry)).questions.map((q) => q.id);
    await saveAnswer(db, aarav, a.id, q1, { options: [1] }, new Date(t0.getTime() + 5 * 60_000)); // right, on time
    // 20 minutes duration: this arrives 1 second after the deadline.
    const late = new Date(a.deadlineAt.getTime() + 1000);
    await expect(saveAnswer(db, aarav, a.id, q2, { value: "5" }, late)).rejects.toThrow(UserError);
    await expect(submitAttempt(db, aarav, a.id, { [q1]: { options: [0] }, [q2]: { value: "5" } }, late)).rejects.toThrow(/not accepted/);
    const [row] = await db.select().from(s.attempts).where(eq(s.attempts.id, a.id));
    expect(row.submittedAt).not.toBeNull();
    expect(row.autoSubmitted).toBe(true);
    expect(row.scoreHundredths).toBe(400); // only the autosaved right answer; the late payload was ignored
    const saved = await db.select().from(s.attemptAnswers).where(eq(s.attemptAnswers.attemptId, a.id));
    expect(saved).toHaveLength(1);
    // And it can never be started again.
    expect((await startAttempt(db, aarav, DEMO_TEST_IDS.geometry, late)).id).toBe(a.id);
    expect(await attemptPaper(db, aarav, DEMO_TEST_IDS.geometry, late)).toBeNull();
  });

  it("an attempt left open past its deadline is closed from its saved answers when anyone looks", async () => {
    const diya = ctxFor(DEMO_IDS.stuDiya, DEMO_IDS.geeta, [DEMO_IDS.batchGnMaths10]);
    const t0 = new Date(Date.now() + 120_000);
    const a = await startAttempt(db, diya, DEMO_TEST_IDS.geometry, t0);
    const q1 = (await getTestForStaff(db, teacherMath, DEMO_TEST_IDS.geometry)).questions[0].id;
    await saveAnswer(db, diya, a.id, q1, { options: [3] }, new Date(t0.getTime() + 60_000)); // wrong (-1)
    expect(await finalizeExpired(db, DEMO_TEST_IDS.geometry, new Date(t0.getTime() + 21 * 60_000))).toBe(1);
    const [row] = await db.select().from(s.attempts).where(eq(s.attempts.id, a.id));
    expect(row).toMatchObject({ autoSubmitted: true, scoreHundredths: -100, wrong: 1, skipped: 3 });
    expect(await finalizeExpired(db, DEMO_TEST_IDS.geometry, new Date(t0.getTime() + 22 * 60_000))).toBe(0);
  });

  it("another student's attempt id is rejected", async () => {
    const aaravAttempt = (await db.select().from(s.attempts).where(eq(s.attempts.studentId, DEMO_IDS.stuAarav)))[0];
    await expect(saveAnswer(db, demo, aaravAttempt.id, tqId(2, 0), { options: [1] })).rejects.toThrow(AuthzError);
    await expect(submitAttempt(db, demo, aaravAttempt.id, undefined)).rejects.toThrow(AuthzError);
  });
});

// ---------------------------------------------------------------------------------------------
describe("staff side: the test builder and its branch scoping", () => {
  it("a test needs questions of its own branch, a sane window and a batch the teacher teaches", async () => {
    const gn = await listQuestions(db, adminGeeta);
    const kp = await listQuestions(db, adminKalyanpur);
    expect(gn.every((q) => q.branchId === DEMO_IDS.geeta)).toBe(true);
    expect(kp.every((q) => q.branchId === DEMO_IDS.kalyanpur)).toBe(true);
    const base = { title: "Bad", startsAt: new Date(Date.now() + HOUR), endsAt: new Date(Date.now() + 2 * HOUR), durationMin: 30, marks: 400, negative: 100 };
    await expect(createTest(db, adminGeeta, { ...base, batchId: DEMO_IDS.batchGnMaths10, picks: [{ questionId: kp[0].id }] })).rejects.toThrow(/not available/);
    await expect(createTest(db, adminGeeta, { ...base, batchId: DEMO_IDS.batchGnMaths10, picks: [] })).rejects.toThrow(/at least one/);
    await expect(createTest(db, adminGeeta, { ...base, batchId: DEMO_IDS.batchGnMaths10, endsAt: new Date(Date.now() + HOUR + 10 * 60_000), picks: [{ questionId: gn[0].id }] })).rejects.toThrow(/shorter than the duration/);
    await expect(createTest(db, adminKalyanpur, { ...base, batchId: DEMO_IDS.batchGnMaths10, picks: [{ questionId: kp[0].id }] })).rejects.toThrow(AuthzError);
    await expect(createTest(db, teacherPhysics, { ...base, batchId: DEMO_IDS.batchGnMaths10, picks: [{ questionId: gn[0].id }] })).rejects.toThrow(AuthzError);
  });

  it("teachers and admins only see tests of their own batches and branches", async () => {
    expect((await listTests(db, teacherCommerce)).map((t) => t.title)).toEqual(["Partnership Accounts Test"]);
    expect((await listTests(db, adminKalyanpur)).every((t) => t.branchName === "Kalyanpur")).toBe(true);
    expect((await listTests(db, teacherPhysics)).some((t) => t.title === "Algebra Unit Test 1")).toBe(false);
    expect((await listTests(db, owner)).map((t) => t.branchName)).toEqual(expect.arrayContaining(["Geeta Nagar", "Kalyanpur"]));
    await expect(getTestForStaff(db, teacherCommerce, DEMO_TEST_IDS.algebra)).rejects.toThrow(AuthzError);
    await expect(testResults(db, adminKalyanpur, DEMO_TEST_IDS.algebra)).rejects.toThrow(AuthzError);
    await expect(setTestPublished(db, teacherPhysics, DEMO_TEST_IDS.draft, true)).rejects.toThrow(AuthzError);
    await expect(publishResults(db, teacherCommerce, DEMO_TEST_IDS.algebra, false)).rejects.toThrow(AuthzError);
  });

  it("students cannot use any staff function; a test with attempts cannot be deleted or hidden", async () => {
    const asStudent = await scopeFor(DEMO_IDS.student);
    await expect(listQuestions(db, asStudent)).rejects.toThrow(AuthzError);
    await expect(listTests(db, asStudent)).rejects.toThrow(AuthzError);
    await expect(removeTest(db, teacherMath, DEMO_TEST_IDS.algebra)).rejects.toThrow(/cannot be deleted/);
    await expect(setTestPublished(db, teacherMath, DEMO_TEST_IDS.algebra, false)).rejects.toThrow(/cannot be hidden/);
    await removeTest(db, teacherMath, DEMO_TEST_IDS.draft);
    expect((await listTests(db, teacherMath)).map((t) => t.title)).not.toContain("Linear Equations (draft)");
  });

  it("a test keeps its own copy of each question, so editing or deleting the bank cannot change a result", async () => {
    const q = (await db.select().from(s.testQuestions).where(eq(s.testQuestions.testId, DEMO_TEST_IDS.algebra)))[0];
    expect(q.questionId).not.toBeNull();
    await db.update(s.questions).set({ deletedAt: new Date(), answer: { options: [0] } }).where(eq(s.questions.id, q.questionId!));
    expect((await studentResult(db, demo, DEMO_TEST_IDS.algebra))!.score).toBe(1500);
  });
});

// ---------------------------------------------------------------------------------------------
describe("parents see only their own child", () => {
  it("each parent is linked to one child and the gate refuses every other student", async () => {
    expect((await parentChildren(db, DEMO_IDS.parent)).map((c) => c.name)).toEqual(["Demo Student"]);
    expect((await parentChildren(db, DEMO_IDS.parent2)).map((c) => c.name)).toEqual(["Demo Student Two"]);
    expect((await viewerContext(db, { id: DEMO_IDS.parent, role: "parent" }))!.studentId).toBe(DEMO_IDS.stuDemo);
    expect(await viewerContext(db, { id: DEMO_IDS.parent, role: "parent" }, DEMO_IDS.stuDemo2)).toBeNull();
    expect(await viewerContext(db, { id: DEMO_IDS.parent2, role: "parent" }, DEMO_IDS.stuDemo)).toBeNull();
    expect(await viewerContext(db, { id: DEMO_IDS.parent, role: "parent" }, "not-a-uuid")).not.toBeNull(); // falls back to their own first child
    expect(await viewerContext(db, { id: DEMO_IDS.teacherMath, role: "teacher" })).toBeNull();
    // A student cannot pass a child id to look at someone else.
    expect((await viewerContext(db, { id: DEMO_IDS.student, role: "student" }, DEMO_IDS.stuDemo2))!.studentId).toBe(DEMO_IDS.stuDemo);
  });

  it("a parent's results, fees and classes are their child's, not another student's", async () => {
    const kid = (await viewerContext(db, { id: DEMO_IDS.parent, role: "parent" }))!;
    // Geometry results were published by an earlier test in this file; both belong to this child, nothing else does.
    expect((await resultsList(db, kid, new Date(Date.now() + 21 * DAY))).map((r) => r.title).sort()).toEqual(["Algebra Unit Test 1", "Geometry Quick Test"]);
    const fees = await feeView(db, kid, DEMO_IDS.parent);
    expect(fees.ledgers).toHaveLength(1);
    expect(fees.ledgers[0].studentId).toBe(DEMO_IDS.stuDemo);
    expect(fees.totalFeePaise).toBe(36_000_00);
    expect(fees.balancePaise).toBe(36_000_00 - 18_000_00);
    expect(fees.nextDue).not.toBeNull();
    const other = (await viewerContext(db, { id: DEMO_IDS.parent2, role: "parent" }))!;
    const otherFees = await feeView(db, other, DEMO_IDS.parent2);
    expect(otherFees.ledgers.every((l) => l.studentId === DEMO_IDS.stuDemo2)).toBe(true);
    expect(otherFees.ledgers.map((l) => l.batchName)).toEqual(["Class 12 Commerce A"]);
    expect((await newContent(db, kid)).every((c) => c.batchName === "Class 10 Morning")).toBe(true);
    expect((await todaysClasses(db, kid, new Date("2026-12-07T05:00:00Z"))).map((c) => c.batchName)).toEqual(["Class 10 Morning"]); // a Monday
    expect(await todaysClasses(db, kid, new Date("2026-12-06T05:00:00Z"))).toEqual([]); // Sunday
  });

  it("staff link a parent to a student of their own branch only; one parent can hold several children", async () => {
    const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: "Sibling Demo", phone: "9000001999", guardianName: "", guardianPhone: "", className: "7", school: "" });
    await expect(linkParent(db, adminKalyanpur, st.id, { name: "Nope", phone: "9000000777", password: "Demo@1234" })).rejects.toThrow(UserError);
    await expect(linkParent(db, teacherMath, st.id, { name: "Nope", phone: "9000000777", password: "Demo@1234" })).rejects.toThrow(AuthzError);
    await expect(linkParent(db, adminGeeta, st.id, { name: "X", phone: "9000000021", password: "Demo@1234" })).rejects.toThrow(/another kind of account/); // a student's number
    const r = await linkParent(db, adminGeeta, st.id, { name: "Demo Parent", phone: "9000000031", password: "" }); // the existing parent: no new account
    expect(r.created).toBe(false);
    await expect(linkParent(db, adminGeeta, st.id, { name: "Demo Parent", phone: "9000000031", password: "" })).rejects.toThrow(/already linked/);
    expect((await parentChildren(db, DEMO_IDS.parent)).map((c) => c.name).sort()).toEqual(["Demo Student", "Sibling Demo"]);
    expect((await listParents(db, adminGeeta, st.id)).map((p) => p.name)).toEqual(["Demo Parent"]);
    // Switching child works, and the other family's child is still refused.
    expect((await viewerContext(db, { id: DEMO_IDS.parent, role: "parent" }, st.id))!.studentId).toBe(st.id);
    expect(await viewerContext(db, { id: DEMO_IDS.parent, role: "parent" }, DEMO_IDS.stuDemo2)).toBeNull();
    // A brand new parent account needs a name and a real first password.
    await expect(linkParent(db, adminGeeta, st.id, { name: "New Parent", phone: "9000000888", password: "short" })).rejects.toThrow(/at least/);
    expect((await linkParent(db, adminGeeta, st.id, { name: "New Parent", phone: "9000000888", password: "Strong@123" })).created).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe("route access for the new screens", () => {
  it("only staff reach /tests, only parents reach /parent, students use /learn", () => {
    for (const role of ["super_admin", "branch_admin", "teacher"] as const) {
      expect(canAccessPath(role, "/tests")).toBe(true);
      expect(canAccessPath(role, "/tests/bank")).toBe(true);
      expect(canAccessPath(role, "/parent/fees")).toBe(false);
    }
    for (const role of ["student", "parent"] as const) expect(canAccessPath(role, "/tests/new")).toBe(false);
    expect(canAccessPath("parent", "/parent/results")).toBe(true);
    expect(canAccessPath("student", "/parent")).toBe(false);
    expect(canAccessPath("student", "/learn/tests/abc")).toBe(true);
    expect(canAccessPath("parent", "/learn/tests/abc")).toBe(false);
    expect(canAccessPath("parent", "/learn")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe("branch isolation for all phase 6-7 tables", () => {
  it("every row carries the branch of the thing it belongs to", async () => {
    const batchBranch = new Map((await db.select().from(s.batches)).map((b) => [b.id, b.branchId]));
    const studentBranch = new Map((await db.select().from(s.students)).map((x) => [x.id, x.branchId]));
    const ts = await db.select().from(s.tests);
    expect(ts.length).toBeGreaterThan(4);
    expect(ts.every((t) => batchBranch.get(t.batchId) === t.branchId)).toBe(true);
    const testBranch = new Map(ts.map((t) => [t.id, t.branchId]));
    const tqs = await db.select().from(s.testQuestions);
    expect(tqs.every((q) => testBranch.get(q.testId) === q.branchId)).toBe(true);
    const at = await db.select().from(s.attempts);
    expect(at.length).toBeGreaterThan(3);
    expect(at.every((a) => testBranch.get(a.testId) === a.branchId && studentBranch.get(a.studentId) === a.branchId && batchBranch.get(a.batchId) === a.branchId)).toBe(true);
    const attemptBranch = new Map(at.map((a) => [a.id, a.branchId]));
    const ans = await db.select().from(s.attemptAnswers);
    expect(ans.length).toBeGreaterThan(5);
    expect(ans.every((x) => attemptBranch.get(x.attemptId) === x.branchId)).toBe(true);
    const links = await db.select().from(s.parentLinks);
    expect(links.every((l) => studentBranch.get(l.studentId) === l.branchId)).toBe(true);
    // The questions behind every test belong to the same branch as the test.
    const qBranch = new Map((await db.select().from(s.questions)).map((q) => [q.id, q.branchId]));
    expect(tqs.every((q) => !q.questionId || qBranch.get(q.questionId) === q.branchId)).toBe(true);
  });

  it("scoped listings never cross branches for any staff role", async () => {
    for (const [scope, branch] of [[adminGeeta, DEMO_IDS.geeta], [adminKalyanpur, DEMO_IDS.kalyanpur], [teacherCommerce, DEMO_IDS.kalyanpur]] as const) {
      expect((await listQuestions(db, scope)).every((q) => q.branchId === branch)).toBe(true);
      expect((await listQuestions(db, scope, { branchId: branch === DEMO_IDS.geeta ? DEMO_IDS.kalyanpur : DEMO_IDS.geeta })).length).toBe(0);
    }
    expect((await listQuestions(db, owner)).some((q) => q.branchId === DEMO_IDS.kalyanpur)).toBe(true);
    await expect(createQuestion(db, adminKalyanpur, { branchId: DEMO_IDS.geeta, subjectId: (await listBankSubjects(db))[0].id, chapter: "x", type: "mcq_single", body: "Cross branch?", options: ["a", "b"], answer: { options: [0] }, explanation: "", difficulty: "easy" })).rejects.toThrow(AuthzError);
  });
});
