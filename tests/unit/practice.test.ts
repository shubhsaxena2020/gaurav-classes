import { eq } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { DEMO_TEST_IDS as tests } from "@/db/seed-phase67";
import * as s from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { studentContext, type StudentContext } from "@/server/access";
import { compareAttempts, practiceHistory, practicePaper, startPractice, writePractice } from "@/server/practice";
import { boundedTimes, studentResult, testResults } from "@/server/tests";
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
