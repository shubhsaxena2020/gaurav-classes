import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { attendanceExceptions, attendanceSheets, batches, homework, liveClasses, liveMessages, livePresence, students, tests, timetableOccurrences, timetableSlots, users } from "@/db/schema";
import { todayIST } from "@/lib/money";
import { listBatches } from "../../../academic";
import { workableBatches } from "../../../access";
import { MIN_RESPONSES, teacherFeedback } from "../../../feedback";
import { sessionFeedback } from "@/db/schema";
import { liveBatchIds } from "../../../live-events";
import { branchCond } from "../../../scope";
import { listStaff } from "../../../staff";
import { listSlots } from "../../../timetable";
import type { ToolCtx } from "../tools";
import { dataset, status, type Range } from "./base";

export async function staff({ db, scope }: ToolCtx) {
  const list = (await listStaff(db, scope)).filter(s => scope.role !== "teacher" || s.id === scope.userId);
  const slots = await listSlots(db, scope);
  const all = await listBatches(db, scope, { includeInactive: true });
  return list.map(u => {
    const weekly = slots.filter(s => s.teacherId === u.id);
    return { id: u.id, name: u.name, role: u.role === "teacher" ? "teacher" : "staff", status: status(u.active), branch: u.branches.map(b => b.name).join(", "),
      subjects: [...new Set(weekly.map(s => s.subject).filter(Boolean))].join(", ") || null, classes_per_week: weekly.length,
      batches: all.filter(b => b.teachers.some(t => t.id === u.id)).map(b => b.name).join(", ") || null };
  });
}

export async function live({ db, scope }: ToolCtx, range: Range = {}) {
  const ids = await liveBatchIds(db, scope);
  const l = liveClasses;
  const list = await db.select({ id: l.id, title: l.title, batch: batches.name, batch_id: l.batchId, teacher_id: l.hostId, teacher: users.name,
    planned: l.plannedAt, started: l.startedAt, ended: l.endedAt, source: l.source,
    answered: sql<number>`(select count(*)::int from ${liveMessages} m where m.class_id=live_classes.id and m.kind='doubt' and m.answered)` })
    .from(l).innerJoin(batches, eq(l.batchId, batches.id)).innerJoin(users, eq(users.id, l.hostId))
    .where(and(branchCond(scope, l.branchId), inArray(l.batchId, ids), range.teacherId ? eq(l.hostId, range.teacherId) : undefined));
  const members = await db.select({ id: livePresence.classId, student: students.name, student_id: students.id, joined: livePresence.joinedMeeting, elapsed: livePresence.elapsedMs })
    .from(livePresence).innerJoin(students, eq(students.userId, livePresence.userId))
    .where(and(inArray(livePresence.classId, list.map(r => r.id)), branchCond(scope, students.branchId), isNull(students.deletedAt),
      range.studentIds ? inArray(students.id, range.studentIds) : undefined));
  const grouped = Map.groupBy(members, m => m.id);
  return list.map(({ planned, started, ended, ...r }) => {
    const joins = (grouped.get(r.id) ?? []).filter(m => r.source !== "meeting" || m.joined);
    const room = { ...r, date: todayIST(started ?? planned), status: ended ? "ended" : started ? "live" : "planned", joined: joins.length };
    return { room, joins: joins.map(m => ({ ...room, student: m.student, student_id: m.student_id, minutes: Math.round(m.elapsed / 60000) })) };
  });
}

export async function classHistory({ db, scope }: ToolCtx, teacherId?: string) {
  const ids = (await workableBatches(db, scope)).map(b => b.id);
  const o = timetableOccurrences, sh = attendanceSheets;
  const rows = await db.select({ teacher_id: o.teacherId, batch: batches.name, subject: o.subject, date: o.date, status: o.status,
    regular: timetableSlots.teacherId, size: sh.rosterSize, counts: sh.counts, start: o.startMin,
    absent: sql<number>`(select count(*)::int from ${attendanceExceptions} x where x.sheet_id=attendance_sheets.id and x.code='absent')` })
    .from(o).innerJoin(batches, eq(batches.id, o.batchId)).leftJoin(timetableSlots, eq(timetableSlots.id, o.slotId))
    .leftJoin(sh, eq(sh.occurrenceId, o.id)).where(and(branchCond(scope, o.branchId), inArray(o.batchId, ids),
      scope.role === "teacher" ? eq(o.teacherId, scope.userId) : teacherId ? eq(o.teacherId, teacherId) : undefined));
  return rows.map(r => ({ teacher_id: r.teacher_id, batch: r.batch, subject: r.subject, date: r.date, status: r.status,
    covered: r.regular && r.regular !== r.teacher_id ? "yes" : "no", students: r.counts ? r.size : null,
    absent: r.counts ? r.absent : null, attendance: r.counts && r.size ? Math.round((r.size - r.absent) * 1000 / r.size) / 10 : null }));
}

export async function feedback(ctx: ToolCtx, id: string) {
  const assigned = new Set((await workableBatches(ctx.db, ctx.scope)).map(b => b.id));
  return (await teacherFeedback(ctx.db, id, 100000)).filter(f => assigned.has(f.batchId))
    .map(f => ({ batch: f.batchName, subject: f.subject, responses: f.count, rating: f.average, status: f.held ? "withheld for privacy" : "released" }));
}

async function work(ctx: ToolCtx, range: Range) {
  const { db, scope } = ctx;
  const ids = (await workableBatches(db, scope)).map(b => b.id);
  const lessons = await classHistory(ctx);
  const rooms = await live(ctx);
  const assignments = await db.select({ id: homework.createdBy, date: homework.createdAt }).from(homework)
    .where(and(inArray(homework.batchId, ids), isNull(homework.deletedAt)));
  const exams = await db.select({ id: tests.createdBy, date: tests.createdAt }).from(tests)
    .where(and(inArray(tests.batchId, ids), isNull(tests.deletedAt)));
  const inside = (day: string) => (!range.from || day >= range.from) && (!range.to || day <= range.to);
  const f = sessionFeedback;
  const released = await db.select({ teacher: f.teacherId, responses: sql<number>`count(*)::int`, rating: sql<number>`sum(${f.rating})::int` })
    .from(f).where(and(inArray(f.batchId, ids), scope.role === "teacher" ? eq(f.teacherId, scope.userId) : undefined))
    .groupBy(f.teacherId, f.batchId, f.subject).having(sql`count(*) >= ${MIN_RESPONSES}`);
  const out = [];
  for (const u of (await staff(ctx)).filter(s => s.role === "teacher")) {
    const mine = lessons.filter(l => l.teacher_id === u.id && inside(l.date));
    const rated = released.filter(r => r.teacher === u.id);
    const responses = rated.reduce((n, r) => n + r.responses, 0);
    out.push({ teacher: u.name, teacher_id: u.id, taken: mine.filter(l => l.status === "completed").length,
      cancelled: mine.filter(l => l.status === "cancelled").length, covered: mine.filter(l => l.status === "completed" && l.covered === "yes").length,
      homework: assignments.filter(h => h.id === u.id && inside(todayIST(h.date))).length, checked: null,
      tests: exams.filter(t => t.id === u.id && inside(todayIST(t.date))).length,
      answered: rooms.filter(l => l.room.teacher_id === u.id && inside(l.room.date)).reduce((n, l) => n + l.room.answered, 0),
      rating: responses ? Math.round(rated.reduce((n, r) => n + r.rating, 0) * 10 / responses) / 10 : null });
  }
  return out;
}

const profile = { id: "text", name: "text", role: "text", branch: "text", status: "text", subjects: "text", batches: "text", classes_per_week: "number" } as const;
const room = { title: "text", batch: "text", teacher: "text", teacher_id: "text", date: "date", source: "text", status: "text" } as const;
export const teaching = [
  dataset("staff", "Centre staff and teaching assignments.", "staff.view", profile, staff),
  dataset("teachers", "Teachers and their weekly timetable. Teachers see themselves.", "attendance.mark", profile, async ctx => (await staff(ctx)).filter(s => s.role === "teacher")),
  dataset("teacher_work", "Recorded classes, work created and answered doubts in hosted rooms. Rating is lifetime released feedback. Checking is not recorded.", "feedback.view",
    { teacher: "text", teacher_id: "text", taken: "number", cancelled: "number", covered: "number", homework: "number", checked: "number", tests: "number", answered: "number", rating: "number" }, work),
  dataset("live_classes", "Live rooms by start or planned date. Answered counts marked doubts in the room.", "live.host",
    { ...room, joined: "number", answered: "number" }, async (ctx, range) => (await live(ctx, range)).map(r => r.room)),
  dataset("live_joins", "Student room presence or external join clicks. Minutes are recorded app time.", "live.host",
    { ...room, student_id: "text", student: "text", minutes: "number" }, async (ctx, range) => (await live(ctx, range)).flatMap(r => r.joins)),
];
