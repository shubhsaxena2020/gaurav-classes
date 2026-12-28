import { choice, unused } from "./optional";
import { workableBatches } from "../../access";
import { z } from "zod";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { canAccessPath } from "@/lib/permissions";
import { SCHEDULE_REASONS } from "@/lib/schedule-reasons";
import { approveRequest, listRequests } from "../../admissions";
import { dayOps } from "../../dashboards";
import { duesSummary } from "../../fees";
import { createHomework } from "../../homework";
import { createRoom } from "../../live-classes";
import { remindFamily } from "../../notifications";
import { cancelOccurrence, changeRoom, listOccurrences, rescheduleOccurrence } from "../../occurrences";
import { orderPage } from "../../store-orders";
import { staffStudent } from "../../student-access";
import { formatHm } from "../../timetable";
import { resolveBatch, resolveStudent } from "./resolve";
import { calendarPreview } from "./calendar";
import { defineTool, registerTool, toDate, type ToolCtx } from "./tools";

const label = z.string().trim().min(2).max(120);
const day = z.union([z.iso.date(), z.enum(["today", "tomorrow", "yesterday"])]);
const when = (ctx: ToolCtx, value?: string) => value === "tomorrow" ? addDays(todayIST(ctx.now), 1) : toDate(value, ctx.now);
const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const time = (n: number) => String(Math.floor(n / 60)).padStart(2, "0") + ":" + String(n % 60).padStart(2, "0");

registerTool(defineTool({
  name: "timetable", kind: "read", perm: "timetable.view", untrustedText: true,
  description: "Dated classes and schedule changes for up to seven days. For regular classes by weekday use query_data with dataset timetable.",
  schema: z.strictObject({ date: unused(day), days: unused(z.number().int().min(1).max(7)), batch: unused(label) }),
  async prepare(ctx, a) {
    const from = when(ctx, a.date);
    const b = a.batch ? await resolveBatch(ctx.db, ctx.scope, a.batch) : null;
    if (b && "clarify" in b) return { kind: "clarify", ...b };
    if (b && !b.ok) throw new UserError(b.error);
    const visible = await calendarPreview(ctx.db, db => listOccurrences(db, ctx.scope, { from, to: addDays(from, (a.days ?? 1) - 1), batchId: b?.value.id }));
    const rows=visible.filter(r=>ctx.scope.role!=="teacher" || r.teacherId===ctx.scope.userId);
    const card = { type: "result" as const, title: "Classes from " + from, columns: ["Date", "Time", "Batch", "Subject", "Room", "Status"],
      rows: rows.map(r => [r.date, formatHm(r.startMin) + " – " + formatHm(r.endMin), r.batchName, r.subject, r.room, r.status]) };
    const assigned = ctx.scope.role === "teacher" && !a.date && !a.batch
      ? (await workableBatches(ctx.db, ctx.scope)).filter(b => b.active).map(b => b.name) : undefined;
    const scheduled=rows.filter(r=>r.status!=="cancelled" && r.status!=="rescheduled");
    return { kind: "answer", model: { ...card, scheduled_lessons:scheduled.length,
      regular_lessons:scheduled.filter(r=>r.slotId).length, assigned_batches:assigned, batch_count:assigned?.length }, card };
  },
}));

registerTool(defineTool({
  hidden: true, name: "change_class", kind: "write", perm: "timetable.change",
  description: "Cancel, move or change the room of one class. Use 24-hour HH:MM in India. Date and start identify the original class.",
  schema: z.strictObject({
    batch: label, date: day, start: unused(hm), action: z.enum(["cancel", "move", "room"]),
    newDate: unused(day), newStart: unused(hm), newEnd: unused(hm), room: unused(label),
    reason: choice(Object.keys(SCHEDULE_REASONS) as [keyof typeof SCHEDULE_REASONS, ...(keyof typeof SCHEDULE_REASONS)[]]),
  }),
  async prepare(ctx, a) {
    const b = await resolveBatch(ctx.db, ctx.scope, a.batch, ctx.userText);
    if ("clarify" in b) return { kind: "clarify", ...b };
    if (!b.ok) throw new UserError(b.error);
    const date = when(ctx, a.date);
    const matches = (await listOccurrences(ctx.db, ctx.scope, { from: date, to: date, batchId: b.value.id }))
      .filter(o => o.live && (!a.start || time(o.startMin) === a.start) && (ctx.scope.role !== "teacher" || o.teacherId === ctx.scope.userId));
    if (!matches.length) throw new UserError("No matching class you can change. Check the timetable.");
    if (matches.length > 1) return { kind: "clarify", question: "Which class should change?", options: matches.map(o => time(o.startMin) + " " + o.subject).slice(0, 6) };
    const o = matches[0];
    if (a.action === "move" && (!a.newStart || !a.newEnd)) return { kind: "clarify", question: "What are the new start and end times?", options: [] };
    if (a.action === "room" && !a.room) return { kind: "clarify", question: "Which room should the class move to?", options: [] };
    const reasonCode = a.reason ?? "other";
    const newDate = a.newDate ? when(ctx, a.newDate) : date;
    const room = a.room ?? o.room;
    const change = a.action === "cancel" ? "Cancel this class" : a.action === "room" ? "Room " + room : [newDate, a.newStart + "–" + a.newEnd, room].join(" · ");
    return { kind: "preview", payload: { branchId: o.branchId, occurrenceId: o.id, version: o.version, action: a.action, reasonCode, date: newDate, start: a.newStart, end: a.newEnd, room },
      preview: { title: "Change one class", lines: [{ label: "Batch", value: o.batchName }, { label: "Class", value: [o.subject, date, formatHm(o.startMin), o.room].join(" · ") },
        { label: "Change", value: change }, { label: "Reason", value: SCHEDULE_REASONS[reasonCode] }], warnings: ["This change will notify the class."] } };
  },
  async execute(ctx, p) {
    const input = { occurrenceId: String(p.occurrenceId), reasonCode: String(p.reasonCode) };
    const result = p.action === "cancel" ? await cancelOccurrence(ctx.db, ctx.scope, input, ctx.ip)
      : p.action === "room" ? await changeRoom(ctx.db, ctx.scope, { ...input, room: String(p.room) }, ctx.ip)
      : await rescheduleOccurrence(ctx.db, ctx.scope, { ...input, date: String(p.date), start: String(p.start), end: String(p.end), room: String(p.room) }, ctx.ip);
    return { message: "The timetable has been updated.", link: { href: "/timetable", label: "Open timetable" }, kick: true,
      undo: [{ action: "undo_class", values: { change: result.exceptionId } }] };
  },
}));

registerTool(defineTool({
  name: "create_homework", kind: "write", perm: "homework.manage",
  description: "Create homework for one batch. Include the task, subject and due date.",
  schema: z.strictObject({ batch: label, title: label.min(3), subject: label.max(60), details: z.string().trim().max(1000).optional(), dueOn: day }),
  async prepare(ctx, a) {
    const b = await resolveBatch(ctx.db, ctx.scope, a.batch, ctx.userText);
    if ("clarify" in b) return { kind: "clarify", ...b };
    if (!b.ok) throw new UserError(b.error);
    const dueOn = when(ctx, a.dueOn);
    if (dueOn < todayIST(ctx.now)) throw new UserError("Please choose a due date from today onwards.");
    return { kind: "preview", payload: { branchId: b.value.branchId, batchId: b.value.id, title: a.title, subject: a.subject, details: a.details ?? "", dueOn },
      preview: { title: "Assign homework", lines: [{ label: "Status", value: "Not assigned → Assigned" }, { label: "Batch", value: b.value.name }, { label: "Subject", value: a.subject },
        { label: "Task", value: a.title }, { label: "Details", value: a.details ?? "—" }, { label: "Due", value: dueOn }] } };
  },
  async execute(ctx, p) {
    await createHomework(ctx.db, ctx.scope, { batchId: String(p.batchId), title: String(p.title), subject: String(p.subject), details: String(p.details), dueOn: String(p.dueOn), linkUrl: "" }, ctx.ip);
    return { message: "Homework assigned.", link: { href: "/homework", label: "Open homework" } };
  },
}));

registerTool(defineTool({
  name: "start_live_class", kind: "write", perm: "live.host",
  description: "Start a live class now on the teaching board. Confirmation notifies the batch.",
  schema: z.strictObject({ batch: label, title: label.max(100) }),
  async prepare(ctx, a) {
    const b = await resolveBatch(ctx.db, ctx.scope, a.batch, ctx.userText);
    if ("clarify" in b) return { kind: "clarify", ...b };
    if (!b.ok) throw new UserError(b.error);
    return { kind: "preview", payload: { branchId: b.value.branchId, batchId: b.value.id, title: a.title },
      preview: { title: "Start a live class now", lines: [{ label: "Notify batch", value: b.value.name }, { label: "Class", value: a.title }, { label: "Room", value: "Teaching board" }] } };
  },
  async execute(ctx, p) {
    const id = await createRoom(ctx.db, ctx.scope, { batchId: p.batchId, title: p.title, source: "board" });
    return { message: "The class is live.", link: { href: "/classes/" + id, label: "Join class" }, kick: true };
  },
}));

registerTool(defineTool({
  name: "work_list", kind: "read", perm: "admissions.manage", untrustedText: true,
  description: "Today's pending admissions, overdue fees, orders and attendance. No collections or cash. Use payments for those.",
  schema: z.strictObject({}),
  async prepare(ctx) {
    const today = todayIST(ctx.now);
    const [requests, dues, classes, orders] = await Promise.all([
      listRequests(ctx.db, ctx.scope, { status: "pending" }), duesSummary(ctx.db, ctx.scope, { today }),
      dayOps(ctx.db, ctx.scope, today), orderPage(ctx.db, ctx.scope, { view: "table" }),
    ]);
    const rows = [["Waiting for admission", String(requests.length), requests.slice(0, 5).map(r => r.name).join(", ")],
      ["Overdue fees", String(dues.overdueCount), formatINR(dues.overduePaise)],
      ["Attendance pending", String(classes.pending), "Check class sheets"],
      ["New orders", String(orders.counts.find(c => c.status === "New")?.n ?? 0), "Check orders"]];
    return { kind: "answer", model: rows, card: { type: "result", title: "Today's work · " + today, columns: ["Task", "Count", "Details"], rows } };
  },
}));

registerTool(defineTool({
  name: "approve_enquiry", kind: "write", perm: "admissions.manage",
  description: "Convert an existing pending registration enquiry into an admission. For a new walk-in with a phone use add_student.",
  schema: z.strictObject({ name: label }),
  async prepare(ctx, a) {
    const hits = (await listRequests(ctx.db, ctx.scope, { status: "pending", limit: 500 })).filter(r => r.name.toLowerCase().includes(a.name.toLowerCase()));
    if (!hits.length) throw new UserError("No matching pending enquiry. For a new student, provide their name and mobile.");
    if (hits.length > 1) return { kind: "clarify", question: "Which enquiry?", options: hits.slice(0, 6).map(r => r.name + " · " + r.batchName) };
    const r = hits[0];
    if (r.duplicates.length) throw new UserError("This mobile is already in use. Open Admissions to link the existing record.");
    return { kind: "preview", payload: { branchId: r.branchId, requestId: r.id }, preview: { title: "Approve admission", lines: [
      { label: "Name", value: r.name }, { label: "Mobile", value: "******" + r.phone.slice(-4) }, { label: "Branch", value: r.branchName },
      { label: "Batch", value: r.batchName ?? "No batch requested" }], warnings: ["This does not take a payment."] } };
  },
  async execute(ctx, p) {
    const r = await approveRequest(ctx.db, ctx.scope, String(p.requestId), { ip: ctx.ip });
    return { message: "Admission approved.", link: { href: "/students/" + r.studentId, label: "Open student" } };
  },
}));

registerTool(defineTool({
  name: "order_status", kind: "read", perm: "store.manage", untrustedText: true,
  description: "Look up store order status by order number or customer name.",
  schema: z.strictObject({ query: label }),
  async prepare(ctx, a) {
    const orders = await orderPage(ctx.db, ctx.scope, { q: a.query });
    const rows = orders.rows.map(o => [o.number, o.status, o.address ? "Delivery" : "Pickup"]);
    return { kind: "answer", model: rows, card: { type: "result", title: "Matching orders", columns: ["Order", "Status", "Method"], rows } };
  },
}));

registerTool(defineTool({
  name: "send_reminder", kind: "write", perm: "brief.manage",
  description: "Send an individual inbox reminder to a student and linked parents. For class reminders use post_notice.",
  schema: z.strictObject({ student: label, title: label, message: label.max(1000) }),
  async prepare(ctx, a) {
    const match = await resolveStudent(ctx.db, ctx.scope, a.student, { userText: ctx.userText });
    if ("clarify" in match) return { kind: "clarify", ...match };
    if (!match.ok) throw new UserError(match.error);
    const s = match.value;
    return { kind: "preview", payload: { studentId: s.id, branchId: s.branchId, title: a.title, message: a.message },
      preview: { title: "Send an inbox reminder", lines: [{ label: "To", value: s.name + " and linked parents" }, { label: "Title", value: a.title }, { label: "Message", value: a.message }] } };
  },
  async execute(ctx, p) {
    const s = await staffStudent(ctx.db, ctx.scope, String(p.studentId));
    if (!s || s.branchId !== p.branchId) throw new AuthzError();
    await remindFamily(ctx.db, ctx.scope, s.branchId, s.id, String(p.title), String(p.message));
    return { message: "Reminder sent to the family inbox." };
  },
}));

export const destinations = ["assistant", "account", "staff", "staff/new", "fees/close", "ai", "system", "imports", "backup", "centre", "students", "admissions", "fees", "fees/dues", "fees/reminders", "fees/collect", "attendance", "timetable", "classes", "content", "homework", "tests", "tests/generator", "announcements", "reports", "orders", "dashboard", "batches", "calendar", "inbox", "study", "progress", "learn", "learn/tests", "learn/notes", "learn/attendance", "learn/fees", "statement", "notices", "shop",
  "announcements/whatsapp", "approvals", "audit", "batches/new", "bills", "bills/history", "brief", "calendar/week",
  "contacts", "documents", "feedback", "fees/payments", "fees/plans", "fees/plans/new", "inbox/alerts", "live", "notes",
  "notifications", "orders/reports", "orders/slips", "parent/attendance", "parent/fees", "parent/results", "portal",
  "products", "programmes", "remarks", "requests", "shop/orders", "students/new", "syllabus", "system/live", "tests/ai",
  "tests/bank", "tests/new", "timetable/bulk", "timetable/closures", "wins", "plan"] as const;
const onScreen: Record<string,string> = {
  assistant: "Choose Past chats to find, rename or delete a conversation. New chat keeps earlier messages.",
  account: "Change your password on the Account page. Keep passwords out of chat.",
  staff: "Manage staff logins on the Staff page. Keep passwords out of chat.",
  "staff/new": "Set up the new login privately on the Staff page.",
  "fees/close": "Review the cash totals and close or reopen the day on this page.",
  "fees/payments": "Find the receipt, open its ledger and review the refund there.",
  ai: "Review branch access and change AI switches on the AI page.",
  backup: "The owner can download a ZIP with JSON and CSV copies of each table. It excludes password hashes, sessions and uploaded files. Keep it private.",
  "system/live": "Open Live setup to check Google, your channel, streaming, Meet and WhatsApp. Running a test requires your action there.",
  system: "Review system settings on the System page.",
  imports: "Check the column mapping and review the rows on the Imports page.",
};
export function pageFor(ctx: Pick<ToolCtx, "scope">, page: string) {
  const href = "/" + page;
  if (page === "system/live" && ctx.scope.role !== "super_admin") throw new AuthzError();
  if (!destinations.some(p => p === page) || !canAccessPath(ctx.scope.role, href)) throw new AuthzError();
  const title = page === "staff/new" ? "New staff member" : page === "fees/close" ? "Cash closing" : page.split("/").pop()!.replace(/^./, c => c.toUpperCase());
  return { type: "link" as const, title, href, label: "Open " + title };
}

registerTool(defineTool({
  name: "open_page", kind: "read", perm: "assistant.use",
  description: "Open a permitted screen. Passwords use account or staff, new staff use staff/new, clearing history uses assistant, cash closing and reopening use fees/close, AI switches use ai, settings use system, imports use imports. Refunds use fees/payments, connecting Google uses classes, sign-in details use account. Never request passwords in chat.",
  schema: z.strictObject({ page: z.enum(destinations), only: z.boolean().optional().describe("True only if this link fully answers the request.") }),
  async prepare(ctx, a) {
    const card = pageFor(ctx, a.page);
    if (a.page === "learn/notes" && ctx.scope.role === "student") {
      const { studyTurn } = await import("./study");
      const notes = await studyTurn(ctx, ctx.userText || card.title, ctx.child, true, "", { intent: "notes" });
      return { kind: "answer", model: { title: card.title, notes: notes.text }, card: { ...card, text: notes.text }, summary: notes.text };
    }
    return { kind: "answer", model: { title: card.title }, card, summary: onScreen[a.page] };
  },
}));
