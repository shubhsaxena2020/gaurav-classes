import { beforeAll, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import * as s from "@/db/schema";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { comparison, lateDates, trends } from "@/server/ai/agent/analysis";
import { refreshReport } from "@/server/ai/agent/reports";
import { balances, movements } from "@/server/ai/agent/datasets/records";
import { addDays, formatINR, todayIST } from "@/lib/money";
import "@/server/ai/agent/data";

let db: DB;
const now = new Date(),
  today = todayIST(now);
const context = async (id: string) => ({ db, scope: makeScope((await loadAuthedUser(db, id))!), ip: "", now });
beforeAll(async () => {
  db = await createTestDb("multi");
}, 150000);
async function report(topic: string, id = ids.owner, asOf = now) {
  const card = await refreshReport({ ...await context(id), now: asOf }, { tool: "insights", args: { topic } });
  if (card.type !== "report") throw Error("Missing report");
  return card.sections;
}
it("reconciles the monthly and batch charts with all scheduled amounts to the paisa", async () => {
  const ctx = await context(ids.owner);
  const items = (await balances(ctx)).flatMap((a) => a.instalments);
  const [months, batches, late, future] = await report("money");
  const due = items.filter((i) => i.date <= today);
  for (const section of [months, batches]) {
    expect(section.chart?.unit).toBe("rupees");
    for (const [i, key] of (["amount", "paid"] as const).entries()) {
      expect(section.chart!.series[i].values.reduce((v, x) => v + Math.round(x * 100), 0)).toBe(
        due.reduce((v, r) => v + Math.round(r[key] * 100), 0),
      );
    }
    expect(section.text).toContain(today);
  }
  expect(months.chart?.kind).toBe("line");
  expect(batches.chart?.kind).toBe("bar");
  const expected = items.filter((i) => i.date > today && i.date <= addDays(today, 30));
  if (expected.length) expect(future.heading).toContain(formatINR(expected.reduce((v, i) => v + Math.round(i.balance * 100), 0)));
  expect(late.text).toContain("fully settled");
});
it("counts distinct late settlements, not receipts, arrears or same-day payments", async () => {
  const ctx = await context(ids.owner);
  const [account] = await balances(ctx),
    [event] = await movements(ctx);
  const plan = [1, 2, 3, 4].map((i) => ({
    ...account.instalments[0],
    date: "2026-01-0" + i,
    instalment: i,
    amount: 10,
    paid: i === 4 ? 0 : 10,
    balance: i === 4 ? 10 : 0,
  }));
  const ledger = [2, 2, 2, 4].map((i, j) => ({
    ...event,
    enrolment_id: plan[0].enrolment_id,
    date: "2026-01-0" + i,
    net: [5, 5, 10, 10][j],
  }));
  expect(lateDates(plan, ledger, "2026-01-01", "2026-01-10")[0].dates).toEqual(new Set(["2026-01-01", "2026-01-03"]));
  expect(lateDates(plan, ledger, "2026-01-02", "2026-01-10")).toEqual([]);
});
it("uses weighted marks, minimum samples, separate batches and exact changes", () => {
  const rows = [1, 2, 3].flatMap((i) =>
    [1, 2, 3, 4].map((j) => ({
      student_id: i,
      student: "Child " + i,
      batch_id: "b",
      batch: "B",
      subject: "Maths",
      topic: "Area",
      test_id: j,
      date: j < 3 ? "2026-10-01" : "2026-11-01",
      maximum: j % 2 ? 10 : 90,
      score: j % 2 ? 10 : j < 3 ? 70 : i === 1 ? 89 : 30,
    })),
  );
  expect(trends(rows, "2026-11-01", "student").changes).toEqual([expect.objectContaining({ label: "Child 1", delta: 19 })]);
  for (const kind of ["batch", "topic"] as const) {
    expect(trends(rows, "2026-11-01", kind).changes[0]).toMatchObject({ before: 80, after: 59.7, oldCount: 6, newCount: 6 });
    expect(trends(rows.slice(4), "2026-11-01", kind).comparable).toBe(0);
  }
});
it("keeps twelve categories and then an exact remainder without cutting the full table", async () => {
  const rows = Array.from({ length: 12 }, (_, i): [string, number] => ["b" + i, 100001 + i]);
  expect(comparison(now.toISOString(),"Collections",["Paid"],rows,true)!.labels).toEqual(rows.map(r=>r[0]));
  rows.push(["b12",100013]);
  const chart = comparison(now.toISOString(), "Collections", ["Paid"], rows, true)!;
  expect(chart.labels).toHaveLength(12);
  expect(chart.labels.at(-1)).toBe("Others");
  expect(chart.series[0].values.at(-1)).toBe(2000.25);
  await db
    .update(s.registrationRequests)
    .set({ source: "Website form", status: "approved", studentId: ids.stuAarav })
    .where(eq(s.registrationRequests.branchId, ids.geeta));
  const [leads, seats] = await report("growth", ids.adminGeeta);
  expect(leads.rows).toContainEqual(["Website form", "1", "1"]);
  expect(seats.rows).toContainEqual(["Class 10 Morning · Geeta Nagar", "37", "3", "40"]);
  expect(JSON.stringify(seats)).not.toContain("Bank PO");
});
it("reports missing samples and respects staff and family scope on refresh", async () => {
  for (const topic of ["students", "teaching"]) {
    const sections = await report(topic, ids.teacherMath);
    expect(JSON.stringify(sections)).toMatch(/not enough data/i);
    expect(JSON.stringify(sections)).not.toMatch(/Commerce A|Bank PO|₹/);
    await expect(report(topic, ids.parent)).rejects.toThrow();
  }
  for (const topic of ["growth", "money"]) await expect(report(topic, ids.teacherMath)).rejects.toThrow();
});
it("counts wrong responses from the whole released paper, skips are not wrong", async () => {
  const batchId = ids.batchGnMaths10,
    branchId = ids.geeta;
  const [t] = await db
    .insert(s.tests)
    .values({
      batchId,
      branchId,
      title: "Review sample",
      createdBy: ids.teacherMath,
      status: "published",
      startsAt: new Date(+now - 7200000),
      endsAt: new Date(+now - 3600000),
      resultsPublishedAt: now,
      durationMin: 20,
    })
    .returning();
  await db.execute(sql`insert into test_questions (test_id,branch_id,ord,type,body,options,answer,marks,negative,subject_name)
    values (${t.id},${branchId},1,'mcq_single','Demo','["one","two"]','{"options":[0]}',100,0,'Maths')`);
  const [q] = await db.select().from(s.testQuestions).where(eq(s.testQuestions.testId, t.id));
  for (const studentId of [ids.stuDemo, ids.stuAarav, ids.stuDiya]) {
    const [a] = await db
      .insert(s.attempts)
      .values({
        studentId,
        batchId,
        branchId,
        testId: t.id,
        startedAt: new Date(+now - 7000000),
        deadlineAt: new Date(+now - 5800000),
        submittedAt: new Date(+now - 6500000),
        scoreHundredths: 0,
      })
      .returning();
    if (studentId !== ids.stuDiya)
      await db.insert(s.attemptAnswers).values({ branchId, attemptId: a.id, testQuestionId: q.id, response: { options: [1] } });
  }
  const sections = await report("teaching");
  expect(sections[2].chart?.asOf).toBe(now.toISOString());
  expect(sections[2].rows).toContainEqual(["Class 10 Morning", "Review sample", "1", "2", "3", "66.7%"]);
});
it("shows one reason per call and flags missed sheets and missing cover on the right dates", async () => {
  const asOf=new Date(+now+7*86400000), today=todayIST(asOf), batchId=ids.batchGnMaths10, branchId=ids.geeta;
  const sheets=await db.insert(s.attendanceSheets).values([-4,-3,-2].map(days=>({
    branchId,batchId,sheetDate:addDays(today,days),rosterSize:3,
  }))).returning();
  await db.insert(s.attendanceExceptions).values(sheets.map(sheet=>({sheetId:sheet.id,studentId:ids.stuAarav,code:"absent" as const})));
  const calls=(await report("students",ids.owner,asOf))[0].rows!.filter(r=>r[0]==="Aarav Demo Sharma");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toHaveLength(2);
  expect(calls[0][1]).toBe("3 consecutive absences");
  const dates=[today,addDays(today,-1)];
  await db.insert(s.timetableOccurrences).values(dates.map(date=>({
    branchId,batchId,date,teacherId:null,subject:"Extra review",status:"extra" as const,source:"exception" as const,
    startMin:1210,endMin:1250,countsForAttendance:true,
  })));
  // A legacy sheet covers the first lesson only. A second session still needs attendance.
  await db.insert(s.attendanceSheets).values({batchId,branchId,sheetDate:dates[1],rosterSize:3});
  await db.insert(s.timetableOccurrences).values({branchId,batchId,date:dates[1],startMin:300,endMin:350,subject:"First lesson",source:"exception",status:"extra"});
  const classes=(await report("teaching",ids.owner,asOf))[3].rows!;
  expect(classes).toContainEqual([today,"Class 10 Morning",expect.any(String),"No teacher assigned"]);
  expect(classes).toContainEqual([dates[1],"Class 10 Morning",expect.stringMatching(/8:10|20:10/),"Attendance not marked"]);
  expect(classes).not.toContainEqual([dates[1],"Class 10 Morning",expect.stringMatching(/5:00/),"Attendance not marked"]);
});
