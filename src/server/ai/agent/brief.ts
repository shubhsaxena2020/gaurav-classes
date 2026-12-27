import { and, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { DB } from "@/db";
import { agentWork, attendanceMonthly as month, batches, batchTeachers, userBranches, enrolments, liveClasses, liveMessages, registrationRequests, storeProducts, students, users } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { releaseExpired } from "../../store-products";
import { pageDues } from "../../fees";
import { notifyRequestNew, remindFamily } from "../../notifications";
import { listOccurrences } from "../../occurrences";
import { assertBranch, makeScope, type Scope } from "../../scope";
import { formatHm } from "../../timetable";
import { assertAiSwitches, enabledBranchIds, type AgentCtx } from "./call";
import { propose } from "./guided";
import { createPending, stable } from "./pending";
import type { ToolCtx } from "./tools";

const categories = ["Cover", "Fees", "Attendance", "Stock", "Doubt", "Admission"] as const;
type Category = typeof categories[number];
type Item = { category: Category; key: string; title: string; body: string; student?: string; teacher?: string };
type Brief = { items: Item[]; offline: boolean };

async function scan(db: DB, scope: Scope, branchId: string, today: string) {
  assertBranch(scope, branchId);
  if (scope.role !== "super_admin") throw new AuthzError();
  const items: Item[] = [];
  const dues = await pageDues(db, scope, { branchId, onlyOverdue: true, sort: "overdue", today, size: 3 });
  for (const d of dues.rows) items.push({ category: "Fees", key: d.enrolmentId, student: d.studentId,
    title: d.studentName + " · " + d.batchName,
    body: `Hello ${d.studentName}, ${formatINR(d.overduePaise)} is overdue for ${d.batchName}. Please visit the front desk or bring your receipt if already paid.` });
  const previous = alias(month, "previous");
  const pct = (m: typeof month | typeof previous) => sql<number>`round(100.0 * (${m.classes} - ${m.absent}) / nullif(${m.classes},0))::int`;
  const falling = await db.select({ id: students.id, name: students.name, before: pct(previous), after: pct(month) }).from(month)
    .innerJoin(previous, and(eq(previous.studentId, month.studentId), eq(previous.batchId, month.batchId), eq(previous.branchId, branchId),
      eq(previous.month, addDays(today.slice(0, 7) + "-01", -1).slice(0, 7))))
    .innerJoin(students, and(eq(students.id, month.studentId), eq(students.branchId, branchId), eq(students.active, true), isNull(students.deletedAt)))
    .innerJoin(enrolments, and(eq(enrolments.studentId, students.id), eq(enrolments.batchId, month.batchId), eq(enrolments.status, "active")))
    .where(and(eq(month.branchId, branchId), eq(month.month, today.slice(0, 7)), sql`${month.classes} >= 3 and ${previous.classes} >= 3 and ${pct(previous)} - ${pct(month)} >= 10`))
    .orderBy(sql`${pct(month)} - ${pct(previous)}`, students.id).limit(3);
  for (const r of falling) items.push({ category: "Attendance", key: r.id, student: r.id, title: r.name,
    body: `Attendance fell from ${r.before}% last month to ${r.after}% this month. Can we help with getting to class? Please speak to the front desk.` });
  const classes = await listOccurrences(db, { ...scope, all: false, branchIds: [branchId] }, { from: today, to: addDays(today, 1), branchId });
  for (const r of classes.filter(x => x.live && !x.teacherId && x.status !== "completed").slice(0, 3))
    items.push({ category: "Cover", key: r.id, title: r.batchName, body: `Arrange cover for ${r.subject} on ${r.date} at ${formatHm(r.startMin)} in ${r.room}. No teacher assigned.` });
  await releaseExpired(db, branchId);
  const stock = await db.select().from(storeProducts).where(and(eq(storeProducts.branchId, branchId), eq(storeProducts.active, true),
    inArray(storeProducts.kind, ["Book", "Printed notes", "Centre item"]), lte(storeProducts.stock, 3))).orderBy(storeProducts.stock, storeProducts.id).limit(3);
  for (const p of stock) items.push({ category: "Stock", key: p.id, title: p.name, body: `Check the shelf and arrange a reorder for ${p.name}. Stock remaining · ${p.stock}.` });
  const doubts = await db.select({ id: liveMessages.id, teacher: liveClasses.hostId, title: liveClasses.title, body: liveMessages.body })
    .from(liveMessages).innerJoin(liveClasses, eq(liveClasses.id, liveMessages.classId))
    .innerJoin(batches, and(eq(batches.id, liveClasses.batchId), eq(batches.branchId, branchId), isNull(batches.deletedAt)))
    .innerJoin(users, and(eq(users.id, liveClasses.hostId), eq(users.role, "teacher"), eq(users.active, true), isNull(users.deletedAt)))
    .innerJoin(userBranches, and(eq(userBranches.userId, users.id), eq(userBranches.branchId, branchId)))
    .innerJoin(batchTeachers, and(eq(batchTeachers.teacherId, users.id), eq(batchTeachers.batchId, liveClasses.batchId)))
    .where(and(eq(liveClasses.branchId, branchId), eq(liveMessages.branchId, branchId), eq(liveMessages.kind, "doubt"), isNull(liveMessages.recipient), eq(liveMessages.answered, false)))
    .orderBy(liveMessages.id).limit(3).for("share");
  for (const d of doubts) items.push({ category: "Doubt", key: String(d.id), title: d.title, teacher: d.teacher,
    body: `Please answer the outstanding question in ${d.title}. Student wrote “${String((d.body as { text: string }).text).slice(0, 300)}”` });
  const requests = await db.select({ id: registrationRequests.id, name: registrationRequests.name, created: registrationRequests.createdAt })
    .from(registrationRequests).where(and(eq(registrationRequests.branchId, branchId), eq(registrationRequests.status, "pending")))
    .orderBy(registrationRequests.createdAt, registrationRequests.id).limit(3);
  for (const r of requests) items.push({ category: "Admission", key: r.id, title: r.name, body: `Review the admission request from ${r.name}, waiting since ${todayIST(r.created)}. Check the batch before approval.` });
  return items;
}

export async function prepareBrief(ctx: AgentCtx, branchId: string): Promise<Brief> {
  const { db, scope } = ctx;
  if (scope.role !== "super_admin") throw new AuthzError();
  assertBranch(scope, branchId);
  await assertAiSwitches(db, scope, "assistant", { branchId });
  const today = todayIST();
  const where = and(eq(agentWork.branchId, branchId), eq(agentWork.kind, "brief"), eq(agentWork.ref, today));
  const [stored] = await db.select().from(agentWork).where(where);
  if (stored) return stored.data as Brief;
  const items = await scan(db, scope, branchId, today);
  let offline = false;
  if (items.length) {
    try {
      const { first } = await propose({ ...ctx, branchId }, "TASK:BRIEF\nChoose the most time-sensitive category from today's queue, prioritising classes without teachers. Return {\"first\":\"category\"}.",
        JSON.stringify(items.map(i => i.category)), z.object({ first: z.enum(categories) }));
      items.sort((a,b) => Number(b.category === first) - Number(a.category === first));
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      offline = true;
    }
  }
  await db.insert(agentWork).values({ branchId, userId: scope.userId, kind: "brief", ref: today, data: { items, offline } }).onConflictDoNothing();
  return (await db.select().from(agentWork).where(where))[0].data as Brief;
}

export async function dailyBriefs(db: DB) {
  const [owner] = await db.select().from(users).where(and(eq(users.role, "super_admin"), eq(users.active, true), isNull(users.deletedAt))).limit(1);
  if (!owner || process.env.AI_AGENT_DISABLED === "1" || process.env.AI_AGENT_DISABLED === "true") return;
  const scope = makeScope({ ...owner, branchIds: [] });
  for (const id of await enabledBranchIds(db, scope, "assistant")) await prepareBrief({ db, scope, ip: "" }, id);
}

export async function ownerQueue(ctx: AgentCtx, branchId: string) {
  const { db, scope } = ctx;
  const daily = await prepareBrief(ctx, branchId);
  const today = todayIST();
  const live = await scan(db, scope, branchId, today);
  const done = await db.select({ ref: agentWork.ref }).from(agentWork).where(and(eq(agentWork.branchId, branchId), eq(agentWork.kind, "sent"), sql`${agentWork.ref} like ${today + ":%"}`));
  const cards = [];
  for (const item of daily.items) {
    const ref = `${today}:${item.category}:${item.key}`;
    if (done.some(d => d.ref === ref) || !live.some(i => stable(i) === stable(item))) continue;
    const audience = item.student ? "Student and linked parents" : item.teacher ? "Centre admins and class teacher" : "Centre admins";
    const preview = { title: item.title, lines: [{ label: item.category, value: item.body }, { label: "Send to", value: audience }] };
    cards.push(await createPending(db, scope, "dispatch_brief", { branchId, ref, item }, preview));
  }
  // Student questions are private to the owner and can arrive after today's snapshot.
  const doubts = await db.select().from(agentWork).where(and(eq(agentWork.branchId, branchId),
    eq(agentWork.kind, "study_doubt"))).orderBy(agentWork.createdAt).limit(30);
  for (const d of doubts) {
    const data = d.data as { name: string; question: string; explanation: string };
    cards.push(await createPending(db, scope, "answer_doubt", { branchId, id: d.id }, {
      title: data.name, lines: [{ label: "Doubt", value: data.question + "\n\n" + data.explanation }],
    }));
  }
  return { cards, offline: daily.offline };
}

export async function answerDoubt({ db, scope }: ToolCtx, p: Record<string, unknown>) {
  if (scope.role !== "super_admin") throw new AuthzError();
  const branchId = String(p.branchId);
  assertBranch(scope, branchId);
  await db.delete(agentWork).where(and(eq(agentWork.branchId, branchId), eq(agentWork.id, String(p.id)), eq(agentWork.kind, "study_doubt")));
  return { message: "Marked answered." };
}

export async function dispatchBrief({ db, scope }: ToolCtx, p: Record<string, unknown>) {
  const branchId = String(p.branchId);
  const item = p.item as Item;
  const today = todayIST();
  if (scope.role !== "super_admin") throw new AuthzError();
  assertBranch(scope, branchId);
  if (item.category === "Fees") await db.select({ id: enrolments.id }).from(enrolments).where(and(eq(enrolments.branchId, branchId), eq(enrolments.id, item.key))).for("update");
  if (p.ref !== `${today}:${item.category}:${item.key}` || !(await scan(db, scope, branchId, today)).some(i => stable(i) === stable(item)))
    throw new UserError("The record changed. Refresh the brief before sending.");
  const sent = await db.insert(agentWork).values({ branchId, userId: scope.userId, kind: "sent", ref: p.ref, data: {} }).onConflictDoNothing().returning();
  if (!sent.length) throw new UserError("Already sent today.");
  if (item.student) await remindFamily(db, scope, branchId, item.student, item.category + " reminder", item.body);
  else await notifyRequestNew(db, scope, { branchId, title: item.category + " · " + item.title, body: item.body, teacherIds: item.teacher ? [item.teacher] : [] });
  return { message: "Sent to the selected inboxes.", kick: !item.student };
}
