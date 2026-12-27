import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { batches, branches, closures, notificationEvents, notificationRecipients, parentLinks, registrationRequests, serviceRequests, storeProducts, students, users } from "@/db/schema";
import { todayIST } from "@/lib/money";
import { statuses } from "@/lib/store";
import { workableBatches, type StudentContext } from "../../../access";
import { listStaffAnnouncements } from "../../../announcements";
import { listRemarks } from "../../../remarks";
import { listApprovalQueue, listMyRequests } from "../../../requests";
import { branchCond } from "../../../scope";
import { orderPage } from "../../../store-orders";
import { recentBills } from "../../../store-reports";
import type { ToolCtx } from "../tools";
import { dataset, pages, status, type Range } from "./base";
import { roster } from "./records";

export const requestFields = { date: "date", kind: "text", subtype: "text", status: "text", start: "date", end: "date", reason: "text", decision: "text" } as const;
export async function requests({ db, scope }: ToolCtx, child?: StudentContext) {
  const list = await pages(cursor => child ? listMyRequests(db, scope.userId, { cursor }) : listApprovalQueue(db, scope, { cursor, status: "all" }));
  const ids = await db.select({ id: serviceRequests.id, student: serviceRequests.studentId }).from(serviceRequests)
    .where(and(inArray(serviceRequests.id, list.map(r => r.id)), branchCond(scope, serviceRequests.branchId), child ? eq(serviceRequests.studentId, child.studentId) : undefined));
  const byId = new Map(ids.map(r => [r.id, r.student]));
  return list.filter(r => byId.has(r.id)).map(r => ({ student_id: byId.get(r.id)!, student: r.studentName, date: todayIST(r.createdAt),
    kind: r.kind, subtype: r.subtype, status: r.status, start: r.fromDate, end: r.toDate, reason: r.reason, decision: r.decisionNote || null }));
}

// The admissions and closure screens cap unpaged reads at 500 and 200 respectively.
export async function enquiries({ db, scope }: ToolCtx) {
  const q = registrationRequests;
  const list = await db.select({ id: q.id, name: q.name, source: q.source, joined: q.studentId, branch: branches.name, batch: batches.name, status: q.status, class: q.className,
    school: q.school, message: q.message, created: q.createdAt, reviewed: q.reviewedAt, reason: q.rejectReason }).from(q)
    .innerJoin(branches, eq(q.branchId, branches.id)).leftJoin(batches, eq(q.batchId, batches.id)).where(branchCond(scope, q.branchId));
  return list.map(({ created, reviewed, joined, ...r }) => ({ ...r, joined: Number(r.status === 'approved' && !!joined), date: todayIST(created), reviewed: reviewed ? todayIST(reviewed) : null }));
}

export async function parents({ db, scope }: ToolCtx) {
  return db.select({ id: users.id, name: users.name, student_id: students.id, student: students.name, branch: branches.name })
    .from(parentLinks).innerJoin(users, eq(users.id, parentLinks.parentUserId)).innerJoin(students, eq(students.id, parentLinks.studentId))
    .innerJoin(branches, eq(branches.id, students.branchId)).where(and(branchCond(scope, students.branchId), eq(parentLinks.branchId, students.branchId),
      isNull(students.deletedAt), isNull(users.deletedAt), eq(users.role, "parent")));
}

export async function contacts({ db, scope }: ToolCtx, range: Range) {
  const n = notificationRecipients, e = notificationEvents;
  const assigned = scope.role === "teacher" ? (await workableBatches(db, scope)).map(b => b.id) : null;
  const rows = await db.select({ student_id: n.studentId, title: e.title, at: n.waSentAt, staff_id: n.waSentBy, staff: n.waSentByName })
    .from(n).innerJoin(e, eq(e.id, n.eventId)).where(and(branchCond(scope, n.branchId), eq(n.role, "student"),
      range.studentIds ? inArray(n.studentId, range.studentIds) : undefined, assigned ? inArray(e.batchId, assigned) : undefined));
  return rows.flatMap(r => r.at ? [{ student_id: r.student_id, title: r.title, date: todayIST(r.at), staff: r.staff, staff_id: r.staff_id }] : []);
}

const productFields = { product: "text", branch: "text", kind: "text", price: "rupees", mrp: "rupees", stock: "number", status: "text" } as const;
async function products({ db, scope }: ToolCtx) {
  const p = storeProducts;
  const ids = scope.role === "teacher" ? (await workableBatches(db, scope)).map(b => b.id) : null;
  const list = await db.select({ product: p.name, branch: branches.name, kind: p.kind, price: p.price, mrp: p.mrp, stock: p.stock, active: p.active })
    .from(p).innerJoin(branches, eq(branches.id, p.branchId)).where(and(branchCond(scope, p.branchId), isNull(branches.deletedAt), eq(branches.active, true),
      ids ? and(eq(p.active, true), or(isNull(p.batchId), inArray(p.batchId, ids))) : undefined));
  return list.map(({ active, ...p }) => ({ ...p, price: p.price / 100, mrp: p.mrp / 100, status: status(active) }));
}

export const centre = [
  dataset("enquiries", "Admission requests, including approved and rejected applications.", "admissions.manage",
    { id: "text", name: "text", source: "text", joined: "number", branch: "text", batch: "text", class: "text", school: "text", date: "date", reviewed: "date", status: "text", message: "text", reason: "text" }, enquiries),
  dataset("parents", "Parent logins and linked students in scope.", "students.view", { id: "text", name: "text", student_id: "text", student: "text", branch: "text" }, parents),
  dataset("requests", "Requests including leave by date submitted.", "requests.decide", { student_id: "text", student: "text", ...requestFields }, ctx => requests(ctx)),
  dataset("remarks", "Teacher remarks by date written.", "remarks.view", { student_id: "text", student: "text", teacher: "text", date: "date", remark: "text" },
    async (ctx, range) => {
      const assigned = ctx.scope.role === "teacher" ? new Set((await roster(ctx)).map(e => e.studentId)) : null;
      return (await pages(cursor => listRemarks(ctx.db, ctx.scope, { cursor, size: 250, studentId: range.studentIds?.[0] }))).filter(r => !assigned || assigned.has(r.studentId))
        .map(r => ({ student_id: r.studentId, student: r.studentName, teacher: r.teacherName, date: todayIST(r.createdAt), remark: r.body }));
    }),
  dataset("closures", "Calendar closures by start date.", "calendar.view",
    { branch: "text", title: "text", kind: "text", status: "text", date: "date", end: "date" }, async ({ db, scope }) =>
      db.select({ branch: branches.name, title: closures.title, kind: closures.kind, status: closures.status, date: closures.dateFrom, end: closures.dateTo })
        .from(closures).leftJoin(branches, eq(closures.branchId, branches.id))
        .where(scope.all ? undefined : or(isNull(closures.branchId), branchCond(scope, closures.branchId)))),
  dataset("announcements", "All visible announcements including expired notices.", "announcements.manage",
    { date: "date", title: "text", category: "text", target: "text", batch: "text", branch: "text", author: "text", body: "text" },
    async ({ db, scope }) => (await listStaffAnnouncements(db, scope, { includeExpired: true, limit: 2147483647 })).map(n => ({
      date: todayIST(n.createdAt), title: n.title, category: n.category, target: n.target, batch: n.batchName, branch: n.branchName, author: n.createdByName, body: n.body,
    }))),
  dataset("unseen", "Families with no recorded app open for an announcement, including WhatsApp contacts.", "notifications.view",
    { date: "date", title: "text", student: "text", student_id: "text", whatsapp: "date" }, async ({ db, scope }) => {
      const n = notificationRecipients, e = notificationEvents;
      const mine = scope.role === "teacher" ? (await workableBatches(db, scope)).map(b => b.id) : null;
      const rows = await db.select({ title: e.title, created: e.createdAt, student: students.name, student_id: students.id, sent: n.waSentAt })
        .from(n).innerJoin(e, eq(e.id, n.eventId)).innerJoin(students, eq(students.id, n.studentId))
        .where(and(eq(e.kind, "announcement"), eq(n.role, "student"), isNull(n.familySeenAt), branchCond(scope, n.branchId),
          scope.all ? undefined : or(isNull(e.branchId), branchCond(scope, e.branchId)), mine ? inArray(e.batchId, mine) : undefined));
      return rows.map(({ created, sent, ...r }) => ({ ...r, date: todayIST(created), whatsapp: sent ? todayIST(sent) : null }));
    }),
  dataset("contacts", "WhatsApp links marked sent. Delivery is not recorded.", "notifications.view",
    { date: "date", student_id: "text", staff_id: "text", staff: "text", title: "text" }, contacts),
  dataset("products", "Store products with catalogue prices and recorded stock.", "store.read", productFields, products),
  dataset("stock", "Recorded stock by product.", "store.read", productFields, products),
  dataset("orders", "All store orders by placement date, including cancelled orders.", "store.manage",
    { order: "text", date: "date", name: "text", total: "rupees", mode: "text", status: "text" }, async ({ db, scope }) => {
      const rows = [];
      for (const status of statuses) {
        const first = await orderPage(db, scope, { status, view: "table" });
        rows.push(...first.rows);
        const n = first.counts.find(r => r.status === status)?.n ?? 0;
        for (let i = 2; i <= Math.ceil(n / 30); i++) rows.push(...(await orderPage(db, scope, { status, view: "table", page: String(i) })).rows);
      }
      return rows.map(o => ({ order: o.number, date: todayIST(o.createdAt), name: o.name, total: o.total / 100, mode: o.mode, status: o.status }));
    }),
  dataset("bills", "Store bills by issue date. Reversed bills are flagged separately.", "store.manage",
    { bill: "text", date: "date", name: "text", total: "rupees", paid: "rupees", balance: "rupees", status: "text", mode: "text" }, async ({ db, scope }) => {
      const list = await pages(async cursor => {
        const page = Number(cursor ?? 1);
        const rows = await recentBills(db, scope, "", page);
        return { rows: rows.slice(0, 30), next: rows.length > 30 ? String(page + 1) : null, size: 30 };
      });
      return list.map(b => ({ bill: b.number, date: b.issuedOn, name: b.name, total: b.total / 100, paid: b.paid / 100,
        balance: (b.total - b.paid) / 100, status: b.reversedOn ? "reversed" : "issued", mode: b.mode }));
    }),
];
