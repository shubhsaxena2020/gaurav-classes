import { eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { DEMO_TEST_IDS as tests } from "@/db/seed-phase67";
import * as s from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { studentContext, type StudentContext } from "@/server/access";
import { compareAttempts, mistakeSchedule, practiceHistory, practicePaper, startPractice, submittedPace, writePractice } from "@/server/practice";
import { attemptPaper, boundedTimes, saveProgress, startAttempt, studentResult, submitAttempt, testResults } from "@/server/tests";
import { keepDraft, readDraft } from "@/lib/device-drafts";
import { vi } from "vitest";
import { makeScope } from "@/server/scope";

let db: DB;
let me: StudentContext;
const teacher = makeScope({ id: DEMO_IDS.teacherMath, name: "Teacher", role: "teacher", branchIds: [DEMO_IDS.geeta] });
const test = tests.algebra;
beforeAll(async () => {
  db = await createTestDb("multi");
  me = (await studentContext(db, DEMO_IDS.student))!;
});

it("requires a released test, a completed official attempt and current access", async () => {
  for (const id of [tests.geometry, tests.draft, tests.partnership, "bad"]) {
    await expect(startPractice(db, me, id)).rejects.toThrow(AuthzError);
    await expect(practiceHistory(db, me, id)).rejects.toThrow(AuthzError);
  }
  for (const ctx of [{ ...me, studentId: DEMO_IDS.owner }, { ...me, batchIds: [] }, { ...me, branchId: DEMO_IDS.kalyanpur }]) {
    await expect(startPractice(db, ctx, test)).rejects.toThrow(AuthzError);
  }
});

it("bounds dwell time to server elapsed time and known questions", () => {
  expect(boundedTimes({ a: 100, b: 200, c: -5, d: 1.2, other: 300 }, ["a", "b", "c", "d"], 210)).toEqual({ a: 100, b: 110 });
});

it("shows only own timings while a result is sealed and enforces access again on save", async () => {
  const a = await startAttempt(db, me, tests.geometry);
  const paper = (await attemptPaper(db, me, tests.geometry))!;
  const q = paper.questions[0].id;
  const now = new Date(+a.startedAt + 30000);
  await expect(submitAttempt(db, { ...me, batchIds: [] }, a.id, {}, now)).rejects.toThrow(AuthzError);
  await submitAttempt(db, me, a.id, { [q]: { options: [1] } }, now, { [q]: 21000 });
  const rows = await submittedPace(db, me, tests.geometry, now);
  expect(rows[0]).toEqual({ ord: 1, ms: 21000 });
  expect(JSON.stringify(rows)).not.toMatch(/answer|verdict|score|average|explanation/);
  expect(await studentResult(db, me, tests.geometry, now)).toBeNull();
  await expect(startPractice(db, me, tests.geometry, now)).rejects.toThrow(AuthzError);
});

it("restores per-tab drafts, clears acknowledgements and reports unavailable storage", () => {
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => store.get(key), setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
  try {
    const packet = { answers: { a: null, b: { value: "7" } }, times: { a: 42 }, submit: true };
    expect(keepDraft("mine", packet)).toBe(true);
    expect(readDraft("other")).toBeNull();
    expect(readDraft("mine")).toEqual(packet);
    keepDraft("mine", null);
    expect(readDraft("mine")).toBeNull();
    vi.stubGlobal("sessionStorage", null);
    expect(keepDraft("mine", packet)).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it("applies reconnect batches atomically, never after the server deadline", async () => {
  const learner = { ...me, studentId: DEMO_IDS.stuDiya };
  const a = await startAttempt(db, learner, tests.geometry);
  const [q1, q2] = (await attemptPaper(db, learner, tests.geometry))!.questions;
  const answers = { [q1.id]: { options: [1] }, [q2.id]: { value: "5" } };
  const reconnect = new Date(+a.startedAt + 60000);
  await expect(saveProgress(db, learner, a.id, { ...answers, [test]: null }, reconnect)).rejects.toThrow(UserError);
  expect((await attemptPaper(db, learner, tests.geometry, reconnect))?.saved).toEqual({});
  await saveProgress(db, learner, a.id, answers, reconnect, { [q1.id]: 30000, [q2.id]: 25000 });
  expect((await attemptPaper(db, learner, tests.geometry, reconnect))?.saved).toEqual(answers);
  await expect(saveProgress(db, learner, a.id, { [q1.id]: null }, a.deadlineAt)).rejects.toThrow(UserError);
  await expect(submitAttempt(db, learner, a.id, { [q1.id]: null }, a.deadlineAt)).rejects.toThrow("Time was over");
  expect((await submitAttempt(db, learner, a.id, {}, a.deadlineAt)).attempt.correct).toBe(2);
});

it("keeps wrong and skipped questions due at 1, 3 and 7 day intervals, resetting the correct streak", () => {
  const day = (n: number) => new Date(n * 86400000);
  const run = (n: number, verdict: "correct" | "wrong" | "skipped") => ({
    submittedAt: day(n), targeted: n !== 0, questions: [{ id: "a", ord: 1, ms: 500, verdict }],
  });
  const rows = [run(0, "skipped"), run(1, "correct")];
  expect(mistakeSchedule(rows, day(1))).toMatchObject({ due: [], next: day(2), once: 1 });
  rows.push(run(2, "wrong"));
  expect(mistakeSchedule(rows, day(4))).toMatchObject({ due: [], next: day(5), once: 0 });
  expect(mistakeSchedule(rows, day(5)).due).toEqual(["a"]);
  rows.push(run(5, "skipped"), run(12, "correct"));
  expect(mistakeSchedule(rows, day(18))).toMatchObject({ next: day(19), once: 1 });
  rows.push(run(19, "correct"));
  expect(mistakeSchedule(rows, day(100)).remaining).toBe(0);
});

it("selects only this student's misses, rejects injected questions, and retires after two correct reviews", async () => {
  const learner = { ...me, studentId: DEMO_IDS.stuDiya };
  const at = (days: number) => new Date(Date.now() + days * 86400000);
  const data = await practiceHistory(db, learner, test);
  expect(data.history[0]).toMatchObject({ lost: 100, shouldSkip: [1], skipped: 2 });
  expect(data.history[0].weak.length).toBeGreaterThan(0);
  const first = await startPractice(db, learner, test, at(0), true);
  const paper = (await practicePaper(db, learner, test))!;
  expect(paper.questions.map(q => q.ord)).toEqual([1, 2, 4]);
  const excluded = data.history[0].questions[2].id;
  await expect(writePractice(db, learner, first, { [excluded]: { value: "8" } }, {}, false)).rejects.toThrow("Question not found");
  const [a, b, c] = paper.questions;
  const right = { [a.id]: { options: [2] }, [b.id]: { options: [0, 2] }, [c.id]: { options: [2] } };
  await writePractice(db, learner, first, right, {}, true);
  await expect(startPractice(db, learner, test, at(0), true)).rejects.toThrow("No mistakes");
  const next = await startPractice(db, learner, test, at(1), true);
  await writePractice(db, learner, next, right, {}, true, at(1));
  expect((await practiceHistory(db, learner, test, at(2))).schedule.remaining).toBe(0);
});

it("keeps the paper, section, penalty and timer, resumes, compares, and leaves all official results unchanged", async () => {
  const official = () => studentResult(db, me, test);
  const report = () => testResults(db, teacher, test);
  const original = await official();
  const staff = await report();
  const stats = await db.select().from(s.testStats);
  const start = new Date();
  const at = (n: number) => new Date(+start + n);
  const id = await startPractice(db, me, test, start);
  expect(await startPractice(db, me, test, at(300))).toBe(id);
  const paper = (await practicePaper(db, me, test, at(400)))!;
  expect(+paper.deadlineAt - +start).toBe(30 * 60000);
  expect(paper.questions).toHaveLength(5);
  expect(paper.questions[0]).toMatchObject({ marks: 400, negative: 100, section: expect.any(String) });
  expect(JSON.stringify(paper)).not.toMatch(/"answer"|"explanation"/);
  const [q1,,,q4] = paper.questions;
  await expect(writePractice(db, { ...me, studentId: DEMO_IDS.stuDiya }, id, {}, {}, true)).rejects.toThrow(AuthzError);
  await expect(writePractice(db, me, id, { [tests.geometry]: null }, {}, false)).rejects.toThrow(UserError);
  await writePractice(db, me, id, { [q1.id]: { options: [0] } }, { [q1.id]: 900 }, false, at(1000));
  expect((await practicePaper(db, me, test, at(2000)))?.saved[q1.id]).toEqual({ options: [0] });
  await writePractice(db, me, id, { [q4.id]: { options: [2] } }, { [q1.id]: 900, [q4.id]: 10200 }, true, at(15000));
  await writePractice(db, me, id, { [q4.id]: null }, {}, true, at(16000));
  await expect(writePractice(db, me, id, {}, {}, false)).rejects.toThrow(UserError);
  expect(await practicePaper(db, me, test)).toBeNull();
  const { history } = await practiceHistory(db, me, test, at(17000));
  expect(history[1]).toMatchObject({ score: 300, accuracy: 50, seconds: 3, wrong: 1, skipped: 3 });
  expect(history[1].questions[3].ms).toBe(10200);
  expect(compareAttempts(history[0], history[1])).toEqual({ repaired: [4], returned: [1, 2, 3, 5], repeated: [] });
  expect(await official()).toEqual(original);
  expect(await report()).toEqual(staff);
  expect(await db.select().from(s.testStats)).toEqual(stats);
  const next = await startPractice(db, me, test, at(20000));
  expect(next).not.toBe(id);
  await writePractice(db, me, next, { [q1.id]: { options: [2] } }, {}, false, at(21000));
  const deadline = at(20000 + 30 * 60000);
  await expect(writePractice(db, me, next, { [q1.id]: null }, {}, true, deadline)).rejects.toThrow("Time is up");
  expect((await practiceHistory(db, me, test, deadline)).history[2].score).toBe(400);
  const [row] = await db.select().from(s.practiceRuns).where(eq(s.practiceRuns.id, next));
  expect(row.submittedAt).toEqual(deadline);
});
