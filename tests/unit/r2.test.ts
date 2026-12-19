/** R2 dashboards: every read model is scoped in SQL (a teacher sees only their batches, a branch admin only their branch, a family login only its own student), and the small maths is right. */
import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { studentContext, viewerContext, workableBatches } from "@/server/access";
import { ensureOccurrences } from "@/server/occurrences";
import { addDays, todayIST } from "@/lib/money";
import { classBuffer, fillDays, lastMonths } from "@/lib/dashboard-math";
import { attendanceTrend, batchesWithAttendance, branchComparison, classesOn, collectionsTrend, dayOps, noticesPostedBy, studentAttendanceTrend, syllabusBySubject, testsNeedingWork, unmarkedClasses, upcomingClosures } from "@/server/dashboards";
import * as s from "@/db/schema";

let db: DB;
const today = todayIST();
const scopeFor = async (id: string): Promise<Scope> => makeScope((await loadAuthedUser(db, id))!);

beforeAll(async () => {
  db = await createTestDb("multi");
  await ensureOccurrences(db, { from: addDays(today, -7), to: today });
});

describe("dashboard maths", () => {
  it("says how many classes can be missed, or must be attended, at the 75% line", () => {
    expect(classBuffer(18, 20)).toEqual({ kind: "spare", n: 4 }); // 18/24 = 75%
    expect(classBuffer(15, 20)).toEqual({ kind: "spare", n: 0 });
    expect(classBuffer(10, 20)).toEqual({ kind: "need", n: 20 }); // 30 of 40 = 75%
    expect(classBuffer(0, 0)).toBeNull();
  });
  it("fills missing days and months", () => {
    expect(fillDays("2026-12-03", 3, new Map([["2026-12-02", 5]]))).toEqual([{ day: "2026-12-01", value: 0 }, { day: "2026-12-02", value: 5 }, { day: "2026-12-03", value: 0 }]);
    expect(lastMonths("2026-02-10", 4)).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
  });
});

describe("staff dashboards are scoped", () => {
  it("a teacher sees only the classes and batches they teach", async () => {
    const maths = await scopeFor(DEMO_IDS.teacherMath);
    const physics = await scopeFor(DEMO_IDS.teacherPhysics);
    const mine = await batchesWithAttendance(db, maths, today);
    const theirs = await batchesWithAttendance(db, physics, today);
    expect(mine.rows.length).toBeGreaterThan(0);
    const ids = (r: { batchId: string }[]) => r.map((b) => b.batchId).sort();
    expect(ids(mine.rows)).toEqual((await workableBatches(db, maths)).map((b) => b.id).sort());
    expect(ids(theirs.rows)).toEqual((await workableBatches(db, physics)).map((b) => b.id).sort());
    expect(ids(mine.rows)).not.toEqual(ids((await batchesWithAttendance(db, await scopeFor(DEMO_IDS.owner), today, 50)).rows));
    const week = [];
    for (let i = 0; i < 7; i++) week.push(...(await classesOn(db, maths, addDays(today, -i))));
    const myBatchIds = new Set(mine.rows.map((b) => b.batchId));
    for (const c of week) expect(myBatchIds.has(c.batchId)).toBe(true);
    const un = await unmarkedClasses(db, physics, { from: addDays(today, -7), to: today, today, nowMin: 24 * 60, limit: 50 });
    for (const c of un.rows) expect(theirs.rows.map((b) => b.batchId)).toContain(c.batchId);
  });

  it("a teacher with no batches sees nothing, and a student or parent scope sees nothing", async () => {
    const [u] = await db.insert(s.users).values({ role: "teacher", name: "R2 Empty", phone: "9611111111", passwordHash: "x" }).returning();
    await db.insert(s.userBranches).values({ userId: u.id, branchId: DEMO_IDS.geeta });
    const sc = await scopeFor(u.id);
    expect((await batchesWithAttendance(db, sc, today)).rows).toEqual([]);
    expect(await classesOn(db, sc, today)).toEqual([]);
    expect((await dayOps(db, sc, today)).classes).toBe(0);
    expect(await testsNeedingWork(db, sc)).toEqual([]);
    expect(await noticesPostedBy(db, u.id)).toEqual([]);
    const stu = makeScope({ id: DEMO_IDS.student, name: "x", role: "student", branchIds: [DEMO_IDS.geeta] });
    expect(await classesOn(db, stu, today)).toEqual([]);
    expect(await branchComparison(db, stu, today)).toEqual([]);
    expect(await attendanceTrend(db, stu, today)).toEqual([]);
  });

  it("a branch admin sees only their branch; the owner sees all", async () => {
    const kp = await scopeFor(DEMO_IDS.adminKalyanpur);
    const owner = await scopeFor(DEMO_IDS.owner);
    const rowsKp = await branchComparison(db, kp, today);
    expect(rowsKp.map((r) => r.branchId)).toEqual([DEMO_IDS.kalyanpur]);
    expect((await branchComparison(db, owner, today)).length).toBeGreaterThanOrEqual(3);
    for (const c of await classesOn(db, kp, today)) expect(c.branchName).toMatch(/Kalyanpur/);
    const trendKp = await collectionsTrend(db, kp, today, 30);
    const trendAll = await collectionsTrend(db, owner, today, 30);
    expect(trendKp.reduce((a, p) => a + p.value, 0)).toBeLessThan(trendAll.reduce((a, p) => a + p.value, 0));
    for (const c of await upcomingClosures(db, kp, today, 60)) expect(["Kalyanpur", "All branches"]).toContain(c.branchName);
  });

  it("notices posted by a user list only that user's notices", async () => {
    const [a] = await db.insert(s.announcements).values({ title: "R2 mine", body: "x", createdBy: DEMO_IDS.teacherMath, createdByName: "T" }).returning();
    await db.insert(s.announcements).values({ title: "R2 theirs", body: "x", createdBy: DEMO_IDS.teacherPhysics, createdByName: "P" });
    const rows = await noticesPostedBy(db, DEMO_IDS.teacherMath);
    expect(rows.map((r) => r.id)).toContain(a.id);
    expect(rows.map((r) => r.title)).not.toContain("R2 theirs");
  });
});

describe("family dashboard reads are bound to one student", () => {
  it("attendance trend and syllabus follow the context, not a caller-supplied id", async () => {
    const me = (await studentContext(db, DEMO_IDS.student))!;
    const other = (await studentContext(db, DEMO_IDS.student2))!;
    const mine = await studentAttendanceTrend(db, me, today, 6);
    const theirs = await studentAttendanceTrend(db, other, today, 6);
    expect(mine).toHaveLength(6);
    expect(mine.reduce((a, p) => a + p.classes, 0)).toBeGreaterThan(0);
    expect(mine).not.toEqual(theirs);
    expect(await syllabusBySubject(db, [])).toEqual([]);
    // a parent only reaches a linked child
    expect((await viewerContext(db, { id: DEMO_IDS.parent, role: "parent" }, DEMO_IDS.stuAarav))?.studentId).not.toBe(DEMO_IDS.stuAarav);
  });
});
