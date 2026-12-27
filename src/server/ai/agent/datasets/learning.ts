import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { attemptAnswers, batches, enrolments, homework, homeworkDone, students, testQuestions, tests, users } from "@/db/schema";
import { attendancePercent } from "@/lib/attendance-rules";
import { addDays, todayIST } from "@/lib/money";
import { workableBatches, type StudentContext } from "../../../access";
import { execRows } from "../../../attendance";
import { staffLibraries } from "../../../content";
import { syllabusBySubject } from "../../../dashboards";
import { listStaffHomework } from "../../../homework";
import { sheetMembers } from "../../../live-members";
import { occurrencesForBatches, MAX_WINDOW_DAYS } from "../../../occurrences";
import { branchCond, inScope } from "../../../scope";
import { listTests, reviewAnswers, studentResult, studentTests, testResults } from "../../../tests";
import { formatHm, listSlots, WEEKDAYS } from "../../../timetable";
import type { ToolCtx } from "../tools";
import { dataset, pages, type Range, type Row } from "./base";

const daily = { batch: "text", batch_id: "text", date: "date", classes: "number", present: "number", late: "number", absent: "number", leave: "number", medical: "number", percent: "percent" } as const;
export const personalAttendance = { student: "text", student_id: "text", ...daily, status: "text" } as const;
export async function attendance({ db, scope }: ToolCtx, range: Range, child?: StudentContext, batchOnly = false, studentId?: string) {
  const ids = child ? child.batchIds : (await workableBatches(db, scope)).map(b => b.id);
  if (!ids.length) return [];
  // The same roster as rebuildMonthly, including purchases saved with the sheet. Multiple lessons can fall on the same day.
  const rows = execRows<{ student: string; student_id: string; batch: string; batch_id: string; date: string; classes: number;
    present: number; late: number; absent: number; leave: number; medical: number }>(await db.execute(sql`
    select ${batchOnly ? sql`null` : sql`st.name`} as student, ${batchOnly ? sql`null` : sql`st.id`} as student_id,
      b.name as batch, b.id as batch_id, sh.sheet_date::text as date, count(*)::int as classes,
      count(*) filter(where x.code is null)::int as present, count(*) filter(where x.code='late')::int as late,
      count(*) filter(where x.code='absent')::int as absent, count(*) filter(where x.code='leave')::int as "leave",
      count(*) filter(where x.code='medical')::int as medical
    from attendance_sheets sh join batches b on b.id=sh.batch_id and b.branch_id=sh.branch_id
    join lateral ${sheetMembers(sql`sh.batch_id`, sql`sh.sheet_date`, sql`sh.occurrence_id`)} e on e.branch_id=sh.branch_id
    join students st on st.id=e.student_id and st.active and st.deleted_at is null and st.branch_id=sh.branch_id
    left join attendance_exceptions x on x.sheet_id=sh.id and x.student_id=st.id
    where sh.counts and sh.batch_id in (${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})
    ${child ? sql`and st.id=${child.studentId} and sh.branch_id=${child.branchId}` : sql``}
    ${studentId ? sql`and st.id=${studentId}` : sql``}
    ${range.from ? sql`and sh.sheet_date >= ${range.from}` : sql``} ${range.to ? sql`and sh.sheet_date <= ${range.to}` : sql``}
    group by 1,2,3,4,5 order by 5,3,1`));
  return rows.map(r => ({ ...r, percent: attendancePercent(r.present, r.late, r.absent, r.leave, r.medical),
    status: ["present", "late", "absent", "leave", "medical"].filter(k => Number(r[k as keyof typeof r]) > 0).join(", ") }));
}

const exam = { test_id: "text", test: "text", batch: "text", date: "date" } as const;
const pupil = { student: "text", student_id: "text" } as const;
export const scores = { ...exam, score: "number", maximum: "number", rank: "number", batch_average: "number", participants: "number" } as const;
export const topics = { ...exam, subject: "text", topic: "text", score: "number", maximum: "number" } as const;
export async function results(ctx: ToolCtx, byTopic: boolean, child?: StudentContext, studentId?: string) {
  const { db, scope, now } = ctx;
  const rows: Row[] = [];
  const exams = child ? (await studentTests(db, child, now)).filter(t => t.state === "results")
    : (await listTests(db, scope, now)).filter(t => t.submitted);
  for (const t of exams) {
    const info = { test_id: t.id, test: t.title, batch: t.batchName, date: todayIST(t.endsAt) };
    const marks = (r: { score: number; rank: number }, max: number, avg: number, n: number) =>
      ({ ...info, score: r.score / 100, maximum: max / 100, rank: r.rank, batch_average: avg / 100, participants: n });
    const parts = (list: ReturnType<typeof reviewAnswers>["topics"]) => list.map(p => ({ ...info, subject: p.subject, topic: p.chapter, score: p.obtained / 100, maximum: p.max / 100 }));
    if (child) {
      const r = await studentResult(db, child, t.id, now);
      if (r) rows.push(...(byTopic ? parts(r.topics) : [marks(r, r.max, r.average, r.participants)]));
    } else {
      const r = await testResults(db, scope, t.id, now);
      const relevant = r.rows.filter(a => !studentId || a.studentId === studentId);
      if (!relevant.length) continue;
      const qs = byTopic ? await db.select().from(testQuestions).where(eq(testQuestions.testId, t.id)) : [];
      const answers = byTopic ? await db.select().from(attemptAnswers).where(inArray(attemptAnswers.attemptId, relevant.map(a => a.attemptId))) : [];
      const responses = Map.groupBy(answers, a => a.attemptId);
      for (const a of relevant) {
        const person = { student_id: a.studentId, student: a.name };
        if (!byTopic) rows.push({ ...person, ...marks(a, r.max, r.average, r.rows.length) });
        else {
          const response = new Map((responses.get(a.attemptId) ?? []).map(v => [v.testQuestionId, v.response]));
          for (const p of parts(reviewAnswers(qs, response).topics)) rows.push({ ...person, ...p });
        }
      }
    }
  }
  return rows;
}

const lesson = { batch: "text", batch_id: "text", teacher: "text", teacher_id: "text", subject: "text", room: "text", start: "text", end: "text" } as const;
const slot = (s: Awaited<ReturnType<typeof listSlots>>[number] | Awaited<ReturnType<typeof occurrencesForBatches>>[number]) =>
  ({ batch: s.batchName, batch_id: s.batchId, teacher: s.teacherName || null, teacher_id: s.teacherId, subject: s.subject || null, room: s.room || null, start: formatHm(s.startMin), end: formatHm(s.endMin) });
export const classTypes = { ...lesson, date: "date", status: "text", cover: "text" } as const;
export async function classes(ctx: ToolCtx, range: Range, child?: StudentContext) {
  const ids = child ? child.batchIds : (await workableBatches(ctx.db, ctx.scope)).map(b => b.id);
  const today = todayIST(ctx.now);
  const from = range.from ?? addDays(range.to ?? today, -30);
  const to = range.to ?? addDays(range.from ?? today, 30);
  const rows: Row[] = [];
  for (let day = from; day <= to; day = addDays(day, MAX_WINDOW_DAYS + 1)) {
    const end = addDays(day, MAX_WINDOW_DAYS);
    const list = await occurrencesForBatches(ctx.db, ids, day, end > to ? to : end);
    for (const s of list) if (inScope(ctx.scope, s.branchId)) rows.push({ ...slot(s), date: s.date, status: s.status, cover: s.badges.some(b => b.kind === "substitute") ? "yes" : "no" });
  }
  return rows;
}

export const task = { batch: "text", subject: "text", homework: "text", date: "date", status: "text", submitted: "date" } as const;
export async function submissions(ctx: ToolCtx, child?: StudentContext) {
  const ids = child ? child.batchIds : (await workableBatches(ctx.db, ctx.scope)).map(b => b.id);
  const today = todayIST(ctx.now);
  const rows = await ctx.db.select({ batch: batches.name, student: students.name, student_id: students.id, subject: homework.subject,
    homework: homework.title, date: homework.dueOn, done: homeworkDone.doneAt }).from(homework)
    .innerJoin(batches, eq(batches.id, homework.batchId))
    .innerJoin(students, child ? eq(students.id, child.studentId) : sql`exists (select from ${enrolments} e where e.batch_id=homework.batch_id and e.student_id=students.id and e.status='active')`)
    .leftJoin(homeworkDone, and(eq(homeworkDone.homeworkId, homework.id), eq(homeworkDone.studentId, students.id)))
    .where(and(branchCond(ctx.scope, homework.branchId), eq(students.branchId, homework.branchId), isNull(homework.deletedAt),
      isNull(students.deletedAt), eq(students.active, true), inArray(homework.batchId, ids)));
  return rows.map(({ done, ...r }) => ({ ...r, submitted: done ? todayIST(done) : null, status: done ? "done" : r.date < today ? "overdue" : "pending" }));
}

export const learning = [
  dataset("attendance", "Counted lessons per student, batch and day. Only absence lowers attendance.", "attendance.mark", personalAttendance, attendance),
  dataset("batch_attendance", "Student lesson counts per batch and day. Leave and late count as attended.", "attendance.mark", daily, (ctx, range) => attendance(ctx, range, undefined, true)),
  dataset("tests", "All tests by end date, including drafts.", "tests.manage", { ...exam, batch_id: "text", teacher_id: "text", teacher: "text", status: "text", questions: "number", submitted: "number" }, async ({ db, scope, now }) => {
    const rows = await listTests(db, scope, now);
    const authors = await db.select({ id: tests.id, teacher_id: tests.createdBy, teacher: users.name }).from(tests).leftJoin(users, eq(users.id, tests.createdBy)).where(inArray(tests.id, rows.map(t => t.id)));
    const byId = new Map(authors.map(t => [t.id, t]));
    return rows.map(t => ({ test_id: t.id, test: t.title, batch: t.batchName, batch_id: t.batchId, date: todayIST(t.endsAt), teacher: byId.get(t.id)?.teacher ?? null,
      teacher_id: byId.get(t.id)?.teacher_id ?? null, status: t.phase, questions: t.questions, submitted: t.submitted }));
  }),
  dataset("test_results", "Submitted tests per student with rank and batch average, by test end date.", "tests.manage", { ...pupil, ...scores }, ctx => results(ctx, false)),
  dataset("topics", "Marks by topic, student and test.", "tests.manage", { ...pupil, ...topics }, ctx => results(ctx, true)),
  dataset("timetable", "Recurring weekly slots.", "timetable.view", { ...lesson, weekday: "text" }, async ({ db, scope }) =>
    (await listSlots(db, scope)).map(s => ({ ...slot(s), weekday: WEEKDAYS[s.weekday - 1] }))),
  dataset("classes", "Dated classes with changes. Defaults to 30 days either side of today.", "timetable.view", classTypes, classes),
  dataset("homework", "Assignments by due date and students marking done. Teacher checks are not recorded.", "homework.manage",
    { batch: "text", subject: "text", homework: "text", date: "date", teacher: "text", teacher_id: "text", done: "number", total: "number", checked: "number" },
    async ({ db, scope, now }) => {
      const list = await pages(cursor => listStaffHomework(db, scope, { cursor, size: 250, today: todayIST(now) }));
      const authors = new Map((await db.select({ id: homework.id, teacher: homework.createdBy }).from(homework).where(inArray(homework.id, list.map(h => h.id)))).map(h => [h.id, h.teacher]));
      return list.map(h => ({ batch: h.batchName, subject: h.subject, homework: h.title, date: h.dueOn, teacher: h.createdByName, teacher_id: authors.get(h.id) ?? null, done: h.done, total: h.total, checked: null }));
    }),
  dataset("submissions", "Homework by currently active student and due date, including pending work.", "homework.manage", { ...pupil, ...task }, ctx => submissions(ctx)),
  dataset("study_material", "Batch library items and views.", "content.manage",
    { batch: "text", subject: "text", chapter: "text", title: "text", type: "text", status: "text", views: "number", viewers: "number" },
    async ({ db, scope, now }) => (await staffLibraries(db, await workableBatches(db, scope), now)).flatMap(l => l.chapters.flatMap(c =>
      c.items.map(i => ({ batch: l.batch.name, subject: c.subject, chapter: c.title, title: i.title, type: i.type, status: i.visibility, views: i.views, viewers: i.viewers }))))),
  dataset("syllabus", "Units covered per batch and subject.", "syllabus.manage",
    { batch: "text", subject: "text", covered: "number", total: "number" },
    async ({ db, scope }) => (await syllabusBySubject(db, (await workableBatches(db, scope)).map(b => b.id))).map(s => ({ batch: s.batchName, subject: s.subject, covered: s.covered, total: s.total }))),
];
