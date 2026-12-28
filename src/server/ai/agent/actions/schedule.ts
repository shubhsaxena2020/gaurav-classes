import { choice } from "../optional";
import { addDays, todayIST, formatDate } from "@/lib/money";
import { and, eq } from "drizzle-orm";
import { branchCond } from "../../../scope";
import { attendanceSheets, timetableOccurrences } from "@/db/schema";
import { z } from "zod";
import { SCHEDULE_REASONS } from "@/lib/schedule-reasons";
import { addSlot, listSlots, removeSlot, WEEKDAYS } from "../../../timetable";
import { listClosures, previewClosure, publishClosure, revertClosure } from "../../../closures";
import {
  addExtraClass,
  cancelOccurrence,
  changeRoom,
  listExceptions,
  listOccurrences,
  rescheduleOccurrence,
  revertException,
  substituteTeacher,
} from "../../../occurrences";
import type { ToolCtx } from "../tools";
import { action, Ask, batch, branch, change, day, describe, need, pick, text } from "./base";
import { teacher } from "./academic";

const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .describe("HH:MM India, 24 hours");
const hm = (n: number) => String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");
const weekday = z.number().int().min(1).max(7).describe("Monday 1 to Sunday 7");
const slot = { weekday, start: time, end: time, room: text, teacher: text, subject: text };
const original = { batch: text, weekday, start: time };
async function weekly(c: ToolCtx, v: { batch: string; weekday: number; start: string }) {
  const b = await batch(c, v.batch);
  const rows = await listSlots(c.db, c.scope, { batchId: b.id });
  return need(
    rows.find((s) => s.weekday === v.weekday && hm(s.startMin) === v.start),
    "Which weekly class? Give its weekday and start time.",
  );
}
const label = (s: Awaited<ReturnType<typeof weekly>>) =>
  [WEEKDAYS[s.weekday - 1], hm(s.startMin), hm(s.endMin), s.subject, s.teacherName, s.room].join(" ");
function weeklyImpact(today: string, weekday: number, marked = false) {
  const first = addDays(today, (weekday - new Date(today).getUTCDay() + 7) % 7);
  return (marked ? ". Already marked today. " : ". ") + "From " + formatDate(first) + ", then " + formatDate(addDays(first,7)) +
    ". Manual changes and attendance stay. Families are not notified.";
}
const reason = z.enum(Object.keys(SCHEDULE_REASONS) as [keyof typeof SCHEDULE_REASONS, ...(keyof typeof SCHEDULE_REASONS)[]]);
const undoClass = (r: unknown) => ({ undo: { action: "undo_class", values: { change: (r as { exceptionId: string }).exceptionId } } });
export async function restoreCancellation(c:ToolCtx, id:string, label:string) {
  const [o]=await c.db.select().from(timetableOccurrences).where(and(
    branchCond(c.scope,timetableOccurrences.branchId),eq(timetableOccurrences.exceptionId,id),eq(timetableOccurrences.status,"cancelled")));
  if(!o) throw new Ask(label+" changed after cancellation. Check the timetable.");
  return change(label,"Cancelled","Reinstate and notify class",o,db=>revertException(db,c.scope,id,c.ip));
}
export const schedule = [
  action("cancel_classes","Cancel classes and notify each batch","timetable.change",
    z.strictObject({date:day,batch:text.optional(),reason:choice(reason.options).default("other")}),async(c,v)=>{
      if (v.date<todayIST(c.now)) throw new Ask("Choose today or a future class date.");
      const batchId=v.batch ? (await batch(c,v.batch)).id : undefined;
      const week=await listOccurrences(c.db,c.scope,{batchId,from:v.date,to:addDays(v.date,6),fullWeek:true});
      const rows=week.filter(o=>o.date===v.date && o.live && o.status!=="completed" && (c.scope.role!=="teacher" || o.teacherId===c.scope.userId));
      if (!rows.length) throw new Ask("No scheduled classes remain on "+v.date+". Check the timetable.");
      return rows.map(o=>{
        const label=[o.batchName,o.date,hm(o.startMin),o.subject].join(" · ");
        return change(label,"Scheduled","Cancel and notify class. "+SCHEDULE_REASONS[v.reason],o,
          db=>cancelOccurrence(db,c.scope,{occurrenceId:o.id,reasonCode:v.reason},c.ip),
          r=>({undo:{action:"cancel_classes",values:{id:(r as {exceptionId:string}).exceptionId,label}}}));
      });
    }),
  action("add_slot", "Add a weekly class", "timetable.manage", z.strictObject({ batch: text, ...slot }), async (c, v) => {
    const b = await batch(c, v.batch),
      t = await teacher(c, b.branchId, v.teacher);
    const slots = await listSlots(c.db, c.scope, { batchId: b.id });
    return change(b.name, "No slot", describe({ ...v, teacher: t.name, weekday: WEEKDAYS[v.weekday - 1] }), [b, t, slots], (db) =>
      addSlot(db, c.scope, { ...v, batchId: b.id, teacherId: t.id }, c.ip),
    );
  }),
  action(
    "change_slot",
    "Replace a weekly class",
    "timetable.manage",
    z.strictObject({ ...original, changes: z.strictObject(slot).partial() }),
    async (c, v) => {
      const s = await weekly(c, v),
        a = v.changes;
      const t = a.teacher ? await teacher(c, s.branchId, a.teacher) : null;
      const input = {
        batchId: s.batchId,
        weekday: a.weekday ?? s.weekday,
        start: a.start ?? hm(s.startMin),
        end: a.end ?? hm(s.endMin),
        room: a.room ?? s.room,
        subject: a.subject ?? s.subject,
        teacherId: t?.id ?? s.teacherId,
      };
      const today = todayIST(c.now);
      const marked = await c.db.select({id:attendanceSheets.id,slot:timetableOccurrences.slotId})
        .from(attendanceSheets).leftJoin(timetableOccurrences,eq(timetableOccurrences.id,attendanceSheets.occurrenceId))
        .where(and(eq(attendanceSheets.batchId,s.batchId),eq(attendanceSheets.sheetDate,today)));
      const skip = input.weekday === (new Date(today).getUTCDay() || 7) &&
        marked.some(r => r.slot === s.id || (!r.slot && s.weekday === input.weekday));
      const effective = skip ? addDays(today,1) : today;
      return change(
        s.batchName,
        label(s),
        [WEEKDAYS[input.weekday - 1], input.start, input.end, input.subject, t?.name ?? s.teacherName, input.room].join(" ") + weeklyImpact(effective, input.weekday, skip),
        [s, t],
        async (db) => {
          await removeSlot(db, c.scope, s.id, c.ip);
          await addSlot(db, c.scope, input, c.ip, effective);
        },
      );
    },
  ),
  action("remove_slot", "Remove a weekly class", "timetable.manage", z.strictObject(original), async (c, v) => {
    const s = await weekly(c, v);
    return change(s.batchName, label(s), "Removed" + weeklyImpact(todayIST(c.now), s.weekday), s, (db) => removeSlot(db, c.scope, s.id, c.ip));
  }),
  action(
    "closure",
    "Publish a closure or holiday",
    "schedule.bulk",
    z.strictObject({
      branch: text.optional(),
      dateFrom: day,
      dateTo: day,
      title: text,
      kind: z.enum(["holiday", "exam", "weather", "event"]),
      note: text.optional(),
    }),
    async (c, v) => {
      const b = await branch(c, v.branch),
        input = { ...v, branchId: b.id };
      const p = await previewClosure(c.db, c.scope, input);
      return change(
        b.name,
        p.total + " classes",
        describe(v) + ". Cancel these classes and notify " + p.families + " families and " + p.teachers + " teachers.",
        [b, p],
        (db) => publishClosure(db, c.scope, input, c.ip),
        (r) => ({ undo: { action: "undo_closure", values: { closure: (r as { closureId: string }).closureId } } }),
      );
    },
  ),
  action(
    "undo_closure",
    "Revert a published closure",
    "schedule.bulk",
    z.strictObject({ closure: text }),
    async (c, v) => {
      const r = pick(
        (await listClosures(c.db, c.scope)).filter((x) => x.canUndo),
        v.closure,
        (x) => x.title,
        "closure",
      );
      return change(r.branchName, r.title + " " + r.dateFrom + " to " + r.dateTo, "Reinstate " + r.cancelled + " classes", r, (db) =>
        revertClosure(db, c.scope, r.id, c.ip),
      );
    },
  ),
  action(
    "extra_class",
    "Schedule an extra class",
    "timetable.change",
    z.strictObject({ batch: text, date: day, start: time, end: time, subject: text, room: text, teacher: text.optional(), reason }),
    async (c, v) => {
      const b = await batch(c, v.batch);
      const t =
        c.scope.role === "teacher" ? { id: c.scope.userId, name: c.scope.userName } : await teacher(c, b.branchId, need(v.teacher, "Which teacher?"));
      const rows = await listOccurrences(c.db, c.scope, { batchId: b.id, from: v.date, to: v.date });
      return change(
        b.name,
        "No extra class",
        describe({ ...v, teacher: t.name }) + ". Notify class.",
        [b, t, rows],
        (db) => addExtraClass(db, c.scope, { ...v, batchId: b.id, teacherId: t.id, reasonCode: v.reason }, c.ip),
        undoClass,
      );
    },
  ),
  action(
    "change_class",
    "Move, cancel or change the room of one class",
    "timetable.change",
    z.strictObject({
      batch: text,
      date: day,
      start: time,
      reason,
      action: z.enum(["cancel", "room", "move"]),
      room: text.optional(),
      newDate: day.optional(),
      newStart: time.optional(),
      newEnd: time.optional(),
    }),
    async (c, v) => {
      const o = await lesson(c, v);
      const input = { occurrenceId: o.id, reasonCode: v.reason };
      const before = [o.subject, o.date, v.start, hm(o.endMin), o.room].join(" ");
      const suffix = ". " + SCHEDULE_REASONS[v.reason] + ". Notify class.";
      if (v.action === "cancel")
        return change(o.batchName, before, "Cancelled" + suffix, o, (db) => cancelOccurrence(db, c.scope, input, c.ip), undoClass);
      if (v.action === "room") {
        const room = need(v.room, "Which room?");
        return change(o.batchName, before, "Room " + room + suffix, o, (db) => changeRoom(db, c.scope, { ...input, room }, c.ip), undoClass);
      }
      const to = {
        date: v.newDate ?? v.date,
        start: need(v.newStart, "What start time?"),
        end: need(v.newEnd, "What end time?"),
        room: v.room ?? o.room,
      };
      return change(o.batchName, before, describe(to) + suffix, o, (db) => rescheduleOccurrence(db, c.scope, { ...input, ...to }, c.ip), undoClass);
    },
  ),
  action(
    "substitute",
    "Substitute a teacher for one class",
    "timetable.change",
    z.strictObject({ batch: text, date: day, start: time, teacher: text, reason }),
    async (c, v) => {
      const o = await lesson(c, v),
        t = await teacher(c, o.branchId, v.teacher);
      return change(
        o.batchName + " " + v.date + " " + v.start,
        o.teacherName,
        t.name + ". " + SCHEDULE_REASONS[v.reason] + ". Notify class.",
        [o, t],
        (db) => substituteTeacher(db, c.scope, { occurrenceId: o.id, teacherId: t.id, reasonCode: v.reason }, c.ip),
        undoClass,
      );
    },
    ["super_admin", "branch_admin"],
  ),
  action("undo_class", "Revert a class change", "timetable.change", z.strictObject({ change: text }), async (c, v) => {
    const r = pick(
      (await listExceptions(c.db, c.scope, { limit: 100 })).filter((e) => e.revertable),
      v.change,
      (e) => e.batchName + " " + e.date + " " + hm(e.startMin),
      "class change",
    );
    return change(r.batchName + " " + r.date + " " + hm(r.startMin), r.kind, "Revert change and notify class", r, (db) =>
      revertException(db, c.scope, r.id, c.ip),
    );
  }),
];
async function lesson(c: ToolCtx, v: { batch: string; date: string; start: string }) {
  const b = await batch(c, v.batch);
  const rows = (await listOccurrences(c.db, c.scope, { batchId: b.id, from: v.date, to: v.date })).filter(
    (o) => o.live && hm(o.startMin) === v.start && (c.scope.role !== "teacher" || o.teacherId === c.scope.userId),
  );
  if (rows.length !== 1) throw new Ask("Which scheduled class? Give its batch, date and start time.");
  return rows[0];
}
