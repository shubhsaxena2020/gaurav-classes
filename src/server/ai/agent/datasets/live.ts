import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { attendanceExceptions, attendanceSheets, batches, liveClasses as rooms, liveMessages, livePresence as presence, students } from "@/db/schema";
import { AuthzError } from "@/lib/errors";
import { indiaTime, choices } from "@/lib/live";
import { todayIST } from "@/lib/money";
import { can } from "@/lib/permissions";
import { liveBatchIds } from "@/server/live-events";
import { attended } from "@/server/live-classes";
import { members } from "@/server/live-members";
import { branchCond } from "@/server/scope";
import type { ToolCtx } from "../tools";
import { column, dataset, type Dataset, type Range } from "./base";
import { viewer } from "./family";
import { query, type Query } from "./query";

const common = { room: "text", batch: "text", subject: "text", date: "date", time: "text" } as const;
const lesson = (r: { id: string; batch: string; title: string; at: Date }) =>
  ({ room: r.id, batch: r.batch, subject: r.title, date: todayIST(r.at), time: indiaTime(r.at) });

async function accessible(ctx: ToolCtx, range: Range, history = false) {
  const { db, scope } = ctx;
  const family = scope.role === "parent" || scope.role === "student";
  if (!family && !can(scope.role, "live.host")) throw new AuthzError();
  const child = family ? await viewer(ctx) : null;
  const ids = child ? child.batchIds : await liveBatchIds(db, scope);
  const date = sql`(coalesce(${rooms.startedAt}, ${rooms.plannedAt}) at time zone 'Asia/Kolkata')::date`;
  const historical = child && history;
  const list = !historical && !ids.length ? [] : await db.select({
    id: rooms.id, title: rooms.title, batch: batches.name, batchId: rooms.batchId, branchId: rooms.branchId,
    start: rooms.startedAt, end: rooms.endedAt, planned: rooms.plannedAt, source: rooms.source,
    provider: sql<string>`case when ${rooms.source} <> 'meeting' then ${rooms.source} when ${rooms.link} ilike '%zoom.%' then 'zoom' else 'meet' end`,
    replay: sql<boolean>`${rooms.recording} <> ''`, occurrence: rooms.occurrenceId, confirmed: rooms.confirmedAt,
    poll: rooms.pollId, question: rooms.question, options: rooms.pollOptions, closed: rooms.pollClosed,
  }).from(rooms).innerJoin(batches, and(eq(batches.id, rooms.batchId), eq(batches.branchId, rooms.branchId)))
    .where(and(branchCond(scope, rooms.branchId), historical ? undefined : inArray(rooms.batchId, ids), isNull(batches.deletedAt),
      scope.role === "teacher" ? eq(rooms.hostId, scope.userId) : undefined,
      child ? and(eq(rooms.branchId, child.branchId),
        historical ? undefined : sql`(${child.studentId}::uuid, ${child.branchId}::uuid) in ${members(sql`${rooms.batchId}`, sql`${todayIST()}::date`)}`,
        sql`not exists (select from live_classes newer where newer.rehearsal_of = coalesce(${rooms.rehearsalOf}, ${rooms.id}) and newer.created_at > ${rooms.createdAt})`) : undefined,
      range.from ? sql`${date} >= ${range.from}::date` : undefined, range.to ? sql`${date} <= ${range.to}::date` : undefined))
    .orderBy(desc(rooms.plannedAt));
  return { child, list: list.map(r => ({ ...r, at: r.start ?? r.planned })) };
}

const classes = dataset("live_classes", "Live rooms only, not timetable lessons. Filter status by live, planned, ended or cancelled. Use room for do_action live_class.",
  "assistant.use", { ...common, provider: "text", status: "text", replay: "text" }, async (ctx, range) =>
    (await accessible(ctx, range)).list.filter(r => ctx.scope.role !== "student" || (r.start && !r.end)).map(r => ({ ...lesson(r), provider: r.provider,
      status: r.end ? r.start ? "ended" : "cancelled" : r.start ? "live" : "planned", replay: r.replay ? "published" : "none" })));

const attendance = dataset("live_attendance", "For a running class filter status by joined or not joined. After class filter by present, absent, late, medical or leave. Seconds in the school tab, not time in Meet. Estimates until the teacher confirms.",
  "assistant.use", { ...common, student: "text", student_id: "text", seconds: "number", status: "text", basis: "text" },
  async (ctx, range) => {
    const { list, child } = await accessible(ctx, range, true);
    const lessons = list.filter(r => r.start && (r.end || !child));
    if (!lessons.length) return [];
    const roster = await ctx.db.select({ room: rooms.id, id: students.id, name: students.name,
      ms: presence.elapsedMs, joined: presence.joinedMeeting, code: attendanceExceptions.code, sheet: attendanceSheets.id })
      .from(rooms).leftJoin(attendanceSheets, and(eq(attendanceSheets.occurrenceId, rooms.occurrenceId), eq(attendanceSheets.batchId, rooms.batchId)))
      .innerJoin(students, and(eq(students.branchId, rooms.branchId), isNull(students.deletedAt),
        sql`coalesce((${attendanceSheets.transferRoster}->>${students.id}::text)::boolean,
          (${students.id}, ${students.branchId}) in ${members(sql`${rooms.batchId}`, sql`(${rooms.startedAt} at time zone 'Asia/Kolkata')::date`, sql`${attendanceSheets.id} is null`)}
          or coalesce(${attendanceSheets.purchaseIds} ? ${students.id}::text, false))`))
      .leftJoin(presence, and(eq(presence.classId, rooms.id), eq(presence.userId, students.userId)))
      .leftJoin(attendanceExceptions, and(eq(attendanceExceptions.sheetId, attendanceSheets.id), eq(attendanceExceptions.studentId, students.id)))
      .where(and(inArray(rooms.id, lessons.map(r => r.id)), child ? eq(students.id, child.studentId) : undefined));
    const byId = new Map(lessons.map(r => [r.id, r]));
    return roster.map(p => {
      const r = byId.get(p.room)!;
      if (!r.end) {
        const joined = r.source === "meeting" ? p.joined : p.ms !== null;
        return { ...lesson(r), student: p.name, student_id: p.id, seconds: Math.floor((p.ms ?? 0) / 1000),
          status: joined ? "joined" : "not joined", basis: r.source === "meeting" ? "join tap" : "classroom entry" };
      }
      const present = r.source === "meeting" ? p.joined : attended(p.ms ?? 0, +r.end! - +r.start!);
      const confirmed = r.confirmed && p.sheet;
      return { ...lesson(r), student: p.name, student_id: p.id, seconds: Math.floor((p.ms ?? 0) / 1000),
        status: confirmed ? p.code ?? "present" : present ? "present" : "absent",
        basis: confirmed ? "confirmed" : r.source === "meeting" ? "join tap" : "time estimate" };
    });
  });

const doubts = dataset("live_doubts", "Unanswered doubts from live classes. Families see only their own questions.",
  "assistant.use", { ...common, student: "text", doubt: "text" }, async (ctx, range) => {
    const { list, child } = await accessible(ctx, range);
    if (!list.length) return [];
    const byId = new Map(list.map(r => [r.id, r]));
    const rows = await ctx.db.select({ id: liveMessages.classId, name: students.name, text: sql<string>`${liveMessages.body}->>'text'` })
      .from(liveMessages).innerJoin(students, and(eq(students.userId, liveMessages.userId), eq(students.branchId, liveMessages.branchId)))
      .where(and(inArray(liveMessages.classId, list.map(r => r.id)), eq(liveMessages.kind, "doubt"), eq(liveMessages.answered, false),
        child ? eq(students.id, child.studentId) : undefined));
    return rows.map(r => ({ ...lesson(byId.get(r.id)!), student: r.name, doubt: r.text }));
  });

const polls = dataset("live_polls", "Latest poll results per class. Totals per option, no individual answers.",
  "assistant.use", { ...common, question: "text", status: "text", option: "text", votes: "number" }, async (ctx, range) => {
    const { child, list: visible } = await accessible(ctx, range);
    const list = visible.filter(r => r.poll);
    if (!list.length) return [];
    const rows = await ctx.db.select({ id: presence.classId, vote: presence.vote, n: sql<number>`count(*)::int` }).from(presence)
      .innerJoin(rooms, and(eq(rooms.id, presence.classId), eq(rooms.pollId, presence.pollId)))
      .where(inArray(presence.classId, list.map(r => r.id))).groupBy(presence.classId, presence.vote);
    const counts = new Map(rows.map(r => [r.id + r.vote, r.n]));
    return list.flatMap(r => r.options.map((option, i) => ({ ...lesson(r), question: r.question, status: r.closed || r.end ? "closed" : "open",
      option: choices[i] + " · " + option, votes: child && !r.closed && !r.end ? null : counts.get(r.id + choices[i]) ?? 0 })));
  });

export const liveDatasets = [classes, attendance, doubts, polls,
  dataset("live_replays", "Published live recordings in Study material per batch.", "assistant.use", common, async (ctx, range) =>
    (await accessible(ctx, range)).list.filter(r => r.replay && r.end).map(lesson))];

// Preserve the columns used by teacher reports and limit both older staff reads to the teacher's own rooms.
export function liveTeaching(teaching: Dataset[]): Dataset[] {
  const registered = teaching.map((ds): Dataset => {
    if (ds.name !== "live_classes" && ds.name !== "live_joins") return ds;
    const roomsList = ds.name === "live_classes";
    return { ...ds, columns: roomsList ? [...ds.columns, column("room"), column("subject"), column("time"), column("provider"), column("replay")] : ds.columns,
      async load(ctx, range) {
        const rows = await ds.load(ctx, ctx.scope.role === "teacher" ? { ...range, teacherId: ctx.scope.userId } : range);
        if (!roomsList) return rows;
        const details = new Map((await classes.load(ctx, range)).map(r => [r.room, r]));
        return rows.filter(r => details.has(r.id)).map(r => ({ ...r, ...details.get(r.id) }));
      } };
  });
  return [...registered, ...liveDatasets.filter(d => d !== classes)];
}

export async function liveQuery(ctx: ToolCtx, ds: Dataset, q: Query) {
  // Keep the join target even when the model requests only the status column.
  const studentStatus = ctx.scope.role === "student" && ds.name === "live_classes";
  const result = await query(ctx, ds, studentStatus ? { dataset: q.dataset, filters: q.filters, columns: ["room", "subject", "batch", "status"] } : q);
  const first = result.model.sample[0];
  if (first?.room && can(ctx.scope.role, "live.join") && (ds.name === "live_classes" || ds.name === "live_replays")) {
    ctx.emit?.({ type: "card", card: { type: "link", href: "/classes/" + first.room, title: String(first.subject ?? "Live class"),
      label: first.status === "live" && ctx.scope.role === "student" ? "Join now" : "Open the class" } });
  }
  return result;
}
