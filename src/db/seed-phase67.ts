import bcrypt from "bcryptjs";
import { and, eq } from "drizzle-orm";
import { studentContext } from "@/server/access";
import { makeScope } from "@/server/scope";
import { createQuestion, createTest, publishResults, saveAnswer, startAttempt, submitAttempt, type QuestionInput } from "@/server/tests";
import type { DB } from "./index";
import { DEMO_IDS, DEMO_PASSWORD } from "./seed";
import { parentLinks, subjects, tests, users } from "./schema";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const DEMO_TEST_IDS = { algebra: id(1701), geometry: id(1702), mensuration: id(1703), draft: id(1704), partnership: id(1705) } as const;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

/**
 * Phase 6-7 demo data: parent logins linked to students, a small question bank and five tests with different states
 * (finished with published results, open now, upcoming, draft, and one for another branch's batch).
 */
export async function seedTests(db: DB) {
  await db.insert(users).values({ id: DEMO_IDS.parent2, role: "parent", name: "Demo Parent Two", phone: "9000000032", email: "parent2@demo.gauravclasses.test", passwordHash: bcrypt.hashSync(DEMO_PASSWORD, 10), locale: "hi" });
  await db.insert(parentLinks).values([
    { parentUserId: DEMO_IDS.parent, studentId: DEMO_IDS.stuDemo, branchId: DEMO_IDS.geeta },
    { parentUserId: DEMO_IDS.parent2, studentId: DEMO_IDS.stuDemo2, branchId: DEMO_IDS.kalyanpur },
  ]);

  const subjectId = async (programmeId: string, name: string) => (await db.select({ id: subjects.id }).from(subjects).where(and(eq(subjects.programmeId, programmeId), eq(subjects.name, name))))[0].id;
  const maths = await subjectId(DEMO_IDS.progJunior, "Maths");
  const accountancy = await subjectId(DEMO_IDS.progCommerce, "Accountancy");
  const gn = makeScope({ id: DEMO_IDS.teacherMath, name: "Demo Teacher Maths", role: "teacher", branchIds: [DEMO_IDS.geeta] });
  const kp = makeScope({ id: DEMO_IDS.teacherCommerce, name: "Demo Teacher Commerce", role: "teacher", branchIds: [DEMO_IDS.kalyanpur] });

  const mcq = (branchId: string, subject: string, chapter: string, body: string, options: string[], right: number[], difficulty: QuestionInput["difficulty"], explanation = ""): QuestionInput => ({
    branchId, subjectId: subject, chapter, type: right.length > 1 ? "mcq_multi" : "mcq_single", body, options, answer: { options: right }, explanation, difficulty,
  });
  const num = (branchId: string, subject: string, chapter: string, body: string, value: number, tolerance: number, difficulty: QuestionInput["difficulty"], explanation = ""): QuestionInput => ({
    branchId, subjectId: subject, chapter, type: "numeric", body, options: [], answer: { value, tolerance }, explanation, difficulty,
  });
  const G = DEMO_IDS.geeta;
  const bank = [
    mcq(G, maths, "Algebra", "If 2x + 3 = 11, what is x?", ["2", "3", "4", "5"], [2], "easy", "2x = 8, so x = 4."),
    mcq(G, maths, "Algebra", "Which of these numbers are prime?", ["2", "4", "5", "9"], [0, 2], "medium", "2 and 5 have no divisors other than 1 and themselves."),
    num(G, maths, "Algebra", "Solve 5x - 7 = 3x + 9. What is x?", 8, 0, "medium", "2x = 16, so x = 8."),
    mcq(G, maths, "Algebra", "The sum of two numbers is 20 and their difference is 4. The larger number is", ["8", "10", "12", "16"], [2], "medium", "x + y = 20 and x - y = 4 give x = 12."),
    mcq(G, maths, "Algebra", "(a + b)^2 equals", ["a^2 + b^2", "a^2 + 2ab + b^2", "a^2 - 2ab + b^2", "2a + 2b"], [1], "easy", "Expand (a + b)(a + b)."),
    mcq(G, maths, "Geometry", "The sum of the angles of a triangle is", ["90 degrees", "180 degrees", "270 degrees", "360 degrees"], [1], "easy", "Always 180 degrees."),
    num(G, maths, "Geometry", "A right triangle has legs 3 cm and 4 cm. Its hypotenuse in cm is", 5, 0, "easy", "3^2 + 4^2 = 25."),
    mcq(G, maths, "Geometry", "Which of these are always true for a square?", ["All sides are equal", "All angles are 90 degrees", "Diagonals are unequal", "It has 3 sides"], [0, 1], "medium", "A square has equal sides and right angles."),
    mcq(G, maths, "Mensuration", "The area of a rectangle 6 cm by 5 cm is", ["11 sq cm", "22 sq cm", "30 sq cm", "60 sq cm"], [2], "easy", "Area = length x breadth."),
    mcq(DEMO_IDS.kalyanpur, accountancy, "Partnership", "Profit is shared in the ratio 3:2. If profit is Rs 50,000, the first partner gets", ["Rs 20,000", "Rs 25,000", "Rs 30,000", "Rs 35,000"], [2], "easy", "3/5 of 50,000 = 30,000."),
    mcq(DEMO_IDS.kalyanpur, accountancy, "Partnership", "Which of these are changed when a new partner is admitted?", ["Profit sharing ratio", "Goodwill treatment", "Name of the bank", "Capital accounts"], [0, 1, 3], "hard", "Ratio, goodwill and capital are all revalued."),
  ];
  const ids: string[] = [];
  for (const q of bank) ids.push((await createQuestion(db, q.branchId === G ? gn : kp, q)).id);
  const [qEq, qPrime, qSolve, qSum, qSquare, qAngle, qHyp, qSquareProps, qArea, qKp1, qKp2] = ids;

  const now = Date.now();
  const mk = (scope: typeof gn, batchId: string, n: number, title: string, startsAt: number, endsAt: number, durationMin: number, picks: string[], marks = 400, negative = 100) =>
    createTest(db, scope, { batchId, title, startsAt: new Date(startsAt), endsAt: new Date(endsAt), durationMin, marks, negative, picks: picks.map((questionId) => ({ questionId })), fixedIds: { test: id(1700 + n), questions: picks.map((_, k) => id(1800 + n * 10 + k)) } });

  // 1. Finished a few days ago, results published: Demo Student, Aarav and Diya attempted it.
  const t1Start = now - 6 * DAY;
  const t1 = await mk(gn, DEMO_IDS.batchGnMaths10, 1, "Algebra Unit Test 1", t1Start, t1Start + DAY, 30, [qEq, qPrime, qSolve, qSum, qSquare]);
  await db.update(tests).set({ status: "published" }).where(eq(tests.id, t1.id));
  const tq = (k: number) => id(1810 + k);
  const sit = async (studentUserId: string | null, studentId: string, offsetH: number, answers: Record<number, unknown>) => {
    const base = studentUserId ? await studentContext(db, studentUserId) : null;
    const ctx = base ?? { studentId, branchId: G, name: "", phone: "", batchIds: [DEMO_IDS.batchGnMaths10] };
    const at = new Date(t1Start + offsetH * HOUR);
    const a = await startAttempt(db, ctx, t1.id, at);
    for (const [k, v] of Object.entries(answers)) await saveAnswer(db, ctx, a.id, tq(Number(k)), v, new Date(at.getTime() + 60_000));
    await submitAttempt(db, ctx, a.id, undefined, new Date(at.getTime() + 20 * 60_000));
  };
  // Answers: Q0 (x = 4) option C, Q1 (primes) options A and C, Q2 (x = 8) numeric, Q3 (12) option C, Q4 (a+b)^2 option B.
  await sit(DEMO_IDS.student, DEMO_IDS.stuDemo, 2, { 0: { options: [2] }, 1: { options: [0, 2] }, 2: { value: "8" }, 3: { options: [1] }, 4: { options: [1] } }); // 4+4+4-1+4 = 15
  await sit(null, DEMO_IDS.stuAarav, 3, { 0: { options: [2] }, 1: { options: [0] }, 2: { value: "7" }, 3: { options: [2] }, 4: { options: [1] } }); // 4-1-1+4+4 = 10
  await sit(null, DEMO_IDS.stuDiya, 4, { 0: { options: [1] }, 2: { value: "8" }, 4: { options: [1] } }); // -1+4+4 = 7
  await publishResults(db, gn, t1.id, true, new Date(t1Start + DAY + HOUR));

  // 2. Open now (the attempt screens use this one).
  const t2 = await mk(gn, DEMO_IDS.batchGnMaths10, 2, "Geometry Quick Test", now - HOUR, now + 20 * DAY, 20, [qAngle, qHyp, qSquareProps, qArea], 400, 100);
  // 3. Upcoming.
  const t3 = await mk(gn, DEMO_IDS.batchGnMaths10, 3, "Mensuration Test", now + 3 * DAY, now + 3 * DAY + 2 * HOUR, 45, [qArea, qAngle], 200, 50);
  // 4. Draft (students cannot see it).
  await mk(gn, DEMO_IDS.batchGnMaths10, 4, "Linear Equations (draft)", now + 5 * DAY, now + 6 * DAY, 30, [qEq, qSolve]);
  // 5. Another branch's batch: the Geeta Nagar demo student must never see it.
  const t5 = await mk(kp, DEMO_IDS.batchKpCommerce12, 5, "Partnership Accounts Test", now - HOUR, now + 20 * DAY, 25, [qKp1, qKp2]);
  await db.update(tests).set({ status: "published" }).where(eq(tests.id, t2.id));
  await db.update(tests).set({ status: "published" }).where(eq(tests.id, t3.id));
  await db.update(tests).set({ status: "published" }).where(eq(tests.id, t5.id));
}
