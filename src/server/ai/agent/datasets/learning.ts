import { and, eq, gte, inArray, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { timetableOccurrences as occurrence, closures, batches, enrolments, homework, homeworkDone, students, tests, users } from "@/db/schema";
import { attendancePercent } from "@/lib/attendance-rules";
import { addDays, todayIST } from "@/lib/money";
import { workableBatches, type StudentContext } from "../../../access";
import { execRows } from "../../../attendance";
import { staffLibraries } from "../../../content";
import { syllabusBySubject } from "../../../dashboards";
import { isHomeworkClosed, listStaffHomework } from "../../../homework";
import { examRows, topicAccuracy } from "./scores";
import { occurrencesForBatches, MAX_WINDOW_DAYS } from "../../../occurrences";
import { calendarPreview } from "../calendar";
import { branchCond, inScope } from "../../../scope";
import { listTests } from "../../../tests";
import { formatHm, listSlots, WEEKDAYS } from "../../../timetable";
import type { ToolCtx } from "../tools";
import { dataset, pages, type Range, type Row } from "./base";

const daily = { batch: "text", batch_id: "text", date: "date", classes: "number", present: "number", late: "number", absent: "number", leave: "number", medical: "number", percent: "percent" } as const;
export const personalAttendance = { student: "text", student_id: "text", ...daily, status: "text" } as const;
export async function attendance({ db, scope }: ToolCtx, range: Range, child?: StudentContext, batchOnly = false, studentId?: string) {
  const previous = child ? execRows<{id:string}>(await db.execute(sql`select distinct batch_id id from attendance_sheets
    where branch_id=${child.branchId} and transfer_roster->>${child.studentId}::text='true'`)) : [];
  const ids = child ? [...new Set([...child.batchIds,...previous.map(r=>r.id)])] : (await workableBatches(db, scope)).map(b => b.id).filter(id => !range.batchIds || range.batchIds.includes(id));
  if (!ids.length) return [];
  // The same roster as rebuildMonthly, including purchases saved with the sheet. Multiple lessons can fall on the same day.
  const rows = execRows<{ student: string; student_id: string; batch: string; batch_id: string; date: string; classes: number;
    present: number; late: number; absent: number; leave: number; medical: number; marked_absent_by_me?: number }>(await db.execute(sql`
    select ${batchOnly ? sql`null` : sql`st.name`} as student, ${batchOnly ? sql`null` : sql`st.id`} as student_id,
      b.name as batch, b.id as batch_id, ${range.summary ? sql`null::text` : sql`sh.sheet_date::text`} as date, count(*)::int as classes,
      count(*) filter(where x.code is null)::int as present, count(*) filter(where x.code='late')::int as late,
      count(*) filter(where x.code='absent')::int as absent, count(*) filter(where x.code='leave')::int as "leave",
      count(*) filter(where x.code='medical')::int as medical
    ${studentId && scope.role === "teacher" ? sql`, count(*) filter(where x.code='absent' and sh.marked_by=${scope.userId})::int as marked_absent_by_me` : sql``}
    from attendance_sheets sh join batches b on b.id=sh.batch_id and b.branch_id=sh.branch_id
    join students st on st.branch_id=sh.branch_id and st.active and st.deleted_at is null
    left join enrolments en on en.batch_id=sh.batch_id and en.student_id=st.id and en.status='active' and en.joined_on<=sh.sheet_date
    left join attendance_exceptions x on x.sheet_id=sh.id and x.student_id=st.id
    where sh.counts and (coalesce((sh.transfer_roster->>st.id::text)::boolean,en.id is not null)
      or (sh.occurrence_id is not null and sh.purchase_ids ? st.id::text)) and sh.batch_id in (${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})
    ${child ? sql`and st.id=${child.studentId} and sh.branch_id=${child.branchId}` : sql``}
    ${studentId ? sql`and st.id=${studentId}` : sql``}
    ${range.studentIds ? sql`and st.id in (select jsonb_array_elements_text(${JSON.stringify(range.studentIds)}::jsonb)::uuid)` : sql``}
    ${range.from ? sql`and sh.sheet_date >= ${range.from}` : sql``} ${range.to ? sql`and sh.sheet_date <= ${range.to}` : sql``}
    group by 1,2,3,4,5 order by 5,3,1`));
  return rows.map(r => ({ ...r, percent: attendancePercent(r.present, r.late, r.absent, r.leave, r.medical),
    status: ["present", "late", "absent", "leave", "medical"].filter(k => Number(r[k as keyof typeof r]) > 0).join(", ") }));
}

const exam = { test_id: "text", test: "text", batch: "text", date: "date" } as const;
const pupil = { student: "text", student_id: "text" } as const;
export const scores = { ...exam, duration_minutes: "number", questions: "number", correct:"number", wrong:"number", skipped:"number", score: "number", maximum: "number", rank: "number", batch_average: "number", participants: "number" } as const;
export const topics = { ...exam, subject: "text", topic: "text", score: "number", maximum: "number" } as const;
export const accuracy = { batch: "text", student: "text", subject: "text", topic: "text", accuracy: "percent", correct: "number", answered: "number", blank: "number", tests: "number", date: "date", note: "text" } as const;
export const weakTopics = "Weak and strong topics as they stand now: accuracy per topic (right of the answers given) from released tests, lowest first, with the number of answers behind each. Filter by batch or student. Use this for weak topics and study plans: give the lowest topics more days, say why with the figures, and say when the answers are few.";
export async function results(ctx: ToolCtx, byTopic: boolean, child?: StudentContext, range: Range = {}) {
  const data = await examRows(ctx, range, child, byTopic);
  return byTopic ? data.parts : data.marks;
}

const lesson = { batch: "text", batch_id: "text", teacher: "text", teacher_id: "text", subject: "text", room: "text", start: "text", end: "text", duration_minutes:"number" } as const;
export const slot = (s: Awaited<ReturnType<typeof listSlots>>[number] | Awaited<ReturnType<typeof occurrencesForBatches>>[number]) =>
  ({ batch: s.batchName, batch_id: s.batchId, teacher: s.teacherName || null, teacher_id: s.teacherId, subject: s.subject || null, room: s.room || null, start: formatHm(s.startMin), end: formatHm(s.endMin), duration_minutes:s.endMin-s.startMin });
export const weekly = { ...lesson, weekday:"text" } as const;
export const classTypes = { ...lesson, date: "date", status: "text", cover: "text" } as const;
export async function classes(ctx: ToolCtx, range: Range, child?: StudentContext) {
  const ids = child ? child.batchIds : (await workableBatches(ctx.db, ctx.scope)).map(b => b.id);
  const today = todayIST(ctx.now);
  const from = range.from ?? addDays(range.to ?? today, -30);
  const to = range.to ?? addDays(range.from ?? today, 30);
  const rows: Row[] = [];
  for (let day = from; day <= to; day = addDays(day, MAX_WINDOW_DAYS + 1)) {
    const end = addDays(day, MAX_WINDOW_DAYS);
    const list = await calendarPreview(ctx.db, db => occurrencesForBatches(db, ids, day, end > to ? to : end));
    for (const s of list) if (inScope(ctx.scope, s.branchId) && (ctx.scope.role!=="teacher" || s.teacherId===ctx.scope.userId)) rows.push({ ...slot(s), date: s.date, status: s.status, cover: s.badges.some(b => b.kind === "substitute") ? "yes" : "no" });
  }
  return rows;
}

// As in resolveTarget, a legacy sheet belongs to the first live class of its batch that day.
export const missingSheet = sql`not exists (select from attendance_sheets sh where sh.occurrence_id=${occurrence.id}
        or (sh.occurrence_id is null and sh.batch_id=${occurrence.batchId} and sh.sheet_date=${occurrence.date}
          and ${occurrence.id}=(select first_class.id from timetable_occurrences first_class
            where first_class.batch_id=sh.batch_id and first_class.date=sh.sheet_date
              and first_class.status not in ('cancelled','rescheduled')
            order by first_class.start_min,first_class.id limit 1)))`;

export async function registerNote(ctx:ToolCtx,range:Range,empty:boolean,staff:boolean) {
  const {from,to}=range;
  if(!from || !to) return;
  const {db,scope}=ctx;
  const ids=staff ? (await workableBatches(db,scope)).filter(b=>!range.batchIds || range.batchIds.includes(b.id)).map(b=>b.id) : [];
  if(empty) {
    const [holiday]=await db.select({id:closures.id}).from(closures).where(and(
      eq(closures.status,"published"),eq(closures.kind,"holiday"),lte(closures.dateFrom,from),gte(closures.dateTo,to),
      or(isNull(closures.branchId),ids.length ? inArray(closures.branchId,db.select({id:batches.branchId}).from(batches).where(inArray(batches.id,ids))) :
        scope.all ? undefined : branchCond(scope,closures.branchId))
    )).limit(1);
    if(holiday) return "A recorded holiday covers this period. Check the next teaching day.";
  }
  if(!ids.length || range.studentIds || from>todayIST(ctx.now)) return;
  const [r]=await db.select({total:sql<number>`count(*)::int`,missing:sql<number>`count(*) filter(where ${missingSheet})::int`})
    .from(occurrence).where(and(inArray(occurrence.batchId,ids),gte(occurrence.date,from),lte(occurrence.date,to),
      lte(occurrence.date,todayIST(ctx.now)),eq(occurrence.countsForAttendance,true),notInArray(occurrence.status,["cancelled","rescheduled"]),
      scope.role==="teacher" ? eq(occurrence.teacherId,scope.userId) : undefined));
  if(r.missing) return (r.total-r.missing)+" of "+r.total+" class registers marked. Rates use recorded lessons only. Mark the remaining classes.";
}

export async function classAlerts(ctx: ToolCtx, today: string, includeMarked = false): Promise<Row[]> {
  const ids = (await workableBatches(ctx.db, ctx.scope)).map(b => b.id);
  if (!ids.length) return [];
  const yesterday = addDays(today, -1);
  return calendarPreview(ctx.db, async db => {
    const classes = await occurrencesForBatches(db, ids, yesterday, today);
    const missing = await db.select({ id: occurrence.id }).from(occurrence).where(and(
      inArray(occurrence.batchId, ids), eq(occurrence.date, yesterday), eq(occurrence.countsForAttendance, true),
      missingSheet
    ));
    const unmarked = new Set(missing.map(r => r.id));
    return classes.filter(s => inScope(ctx.scope, s.branchId) && (includeMarked || s.date === today || unmarked.has(s.id)))
      .map(s => ({ ...slot(s), date: s.date, status: s.status, reason: s.reasonCode, unmarked: Number(unmarked.has(s.id)) }));
  });
}

const assignedTime = sql<string>`to_char(${homework.createdAt} at time zone 'Asia/Kolkata','YYYY-MM-DD HH24:MI')`;
export const task = { instructions:"text", assigned_at_ist:"text", batch: "text", subject: "text", homework: "text", date: "date", status: "text", submitted: "date" } as const;
export async function submissions(ctx: ToolCtx, child?: StudentContext, range: Range = {}) {
  const ids = child ? child.batchIds : (await workableBatches(ctx.db, ctx.scope)).map(b => b.id).filter(id => !range.batchIds || range.batchIds.includes(id));
  const today = todayIST(ctx.now);
  const rows = await ctx.db.select({ batch: batches.name, student: students.name, student_id: students.id, subject: homework.subject,
    homework: homework.title, date: homework.dueOn, done: homeworkDone.doneAt,lockedAt:homework.lockedAt,lockAfterDue:homework.lockAfterDue,
    instructions: homework.details, assigned_at_ist: assignedTime }).from(homework)
    .innerJoin(batches, eq(batches.id, homework.batchId))
    .innerJoin(students, child ? eq(students.id, child.studentId) : sql`exists (select from ${enrolments} e where e.batch_id=homework.batch_id and e.student_id=students.id and e.status='active')`)
    .leftJoin(homeworkDone, and(eq(homeworkDone.homeworkId, homework.id), eq(homeworkDone.studentId, students.id)))
    .where(and(branchCond(ctx.scope, homework.branchId), eq(students.branchId, homework.branchId), isNull(homework.deletedAt),
      range.studentIds ? inArray(students.id, range.studentIds) : undefined,
      isNull(students.deletedAt), eq(students.active, true), inArray(homework.batchId, ids)));
  return rows.map(({ done, lockedAt, lockAfterDue, ...r }) => ({ ...r, accepting:isHomeworkClosed({lockedAt,lockAfterDue,dueOn:r.date},today)?"closed":"open", submitted: done ? todayIST(done) : null, status: done ? "done" : r.date < today ? "overdue" : "pending" }));
}

export const learning = [
  dataset("attendance", "Counted lessons. Defaults to this month. Over 31 days, totals per student and batch. Only absence lowers attendance.", "attendance.mark", personalAttendance, attendance),
  dataset("batch_attendance", "Student lesson counts by batch. Defaults to this month. Leave and late count as attended.", "attendance.mark", daily, (ctx, range) => attendance(ctx, range, undefined, true)),
  dataset("tests", "All tests by end date, including drafts.", "tests.manage", { ...exam, starts: "date", batch_id: "text", teacher_id: "text", teacher: "text", status: "text", questions: "number", submitted: "number", duration_minutes:"number", in_progress:"number", results_status:"text" }, async ({ db, scope, now }) => {
    const rows = await listTests(db, scope, now);
    const authors = await db.select({ id: tests.id, teacher_id: tests.createdBy, teacher: users.name }).from(tests).leftJoin(users, eq(users.id, tests.createdBy)).where(inArray(tests.id, rows.map(t => t.id)));
    const byId = new Map(authors.map(t => [t.id, t]));
    return rows.map(t => ({ test_id: t.id, test: t.title, batch: t.batchName, batch_id: t.batchId, date: todayIST(t.endsAt), starts: todayIST(t.startsAt), teacher: byId.get(t.id)?.teacher ?? null,
      teacher_id: byId.get(t.id)?.teacher_id ?? null, status: t.phase, questions: t.questions, submitted: t.submitted, duration_minutes:t.durationMin, in_progress:t.inProgress, results_status:t.resultsPublished?"published":"held" }));
  }),
  dataset("test_results", "Submitted tests with rank and average. Correct, wrong and skipped counts only for released results.", "tests.manage", { ...pupil, ...scores }, (ctx, range) => results(ctx, false, undefined, range)),
  dataset("topic_accuracy", weakTopics, "tests.manage", accuracy, (ctx, range) => topicAccuracy(ctx, range)),
  dataset("topics", "Marks by topic, student and test.", "tests.manage", { ...pupil, ...topics }, (ctx, range) => results(ctx, true, undefined, range)),
  dataset("timetable", "Regular weekly classes. Filter by weekday and use row_count for that day.", "timetable.view", weekly, async ({ db, scope }) =>
    (await listSlots(db, scope)).filter(s=>scope.role!=="teacher" || s.teacherId===scope.userId).map(s => ({ ...slot(s), weekday: WEEKDAYS[s.weekday - 1] }))),
  dataset("classes", "Dated classes with changes. Defaults to 30 days either side of today.", "timetable.view", classTypes, classes),
  dataset("homework", "Assignments by due date. Read instructions for time limits, never infer a duration. Teacher checks are not recorded.", "homework.manage",
    { batch: "text", subject: "text", homework: "text", instructions:"text", assigned_at_ist:"text", date: "date", teacher: "text", teacher_id: "text", done: "number", total: "number", accepting:"text", checked: "number" },
    async ({ db, scope, now }) => {
      const list = await pages(cursor => listStaffHomework(db, scope, { cursor, size: 250, today: todayIST(now) }));
      const authors = new Map((await db.select({ id: homework.id, teacher: homework.createdBy, at:assignedTime }).from(homework).where(inArray(homework.id, list.map(h => h.id)))).map(h => [h.id, h]));
      return list.map(h => ({ batch: h.batchName, subject: h.subject, homework: h.title, instructions:h.details.trim() || "No instructions were written.", assigned_at_ist:authors.get(h.id)?.at ?? null, date: h.dueOn, teacher: h.createdByName, teacher_id: authors.get(h.id)?.teacher ?? null, done: h.done, total: h.total, accepting:h.closed?"closed":"open", checked: null }));
    }),
  dataset("submissions", "Homework by currently active student and due date, including pending work.", "homework.manage", { ...pupil, ...task }, (ctx, range) => submissions(ctx, undefined, range)),
  dataset("study_material", "Batch library items and views.", "content.manage",
    { batch: "text", subject: "text", chapter: "text", title: "text", type: "text", status: "text", views: "number", viewers: "number" },
    async ({ db, scope, now }) => (await staffLibraries(db, await workableBatches(db, scope), now)).flatMap(l => l.chapters.flatMap(c =>
      c.items.map(i => ({ batch: l.batch.name, subject: c.subject, chapter: c.title, title: i.title, type: i.type, status: i.visibility, views: i.views, viewers: i.viewers }))))),
  dataset("syllabus", "Completed (covered) and pending syllabus units per batch and subject.", "syllabus.manage",
    { batch: "text", subject: "text", covered: "number", pending: "number", total: "number" },
    async ({ db, scope }) => (await syllabusBySubject(db, (await workableBatches(db, scope)).map(b => b.id))).map(s => ({ batch: s.batchName, subject: s.subject, covered: s.covered, pending:s.total-s.covered, total: s.total }))),
];
