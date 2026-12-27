import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { DB } from "@/db";
import { storeBills as bills, storeOrders as orders } from "@/db/schema";
import { audit } from "@/lib/audit";
import { isRealDate, addDays } from "@/lib/money";
import { BillError, UserError } from "@/lib/errors";
import { amount, calculate, modeSchema, single, statuses, type Status } from "@/lib/store";
import { isUuid, type StudentContext } from "./access";
import { branchCond, type Scope } from "./scope";
import { centre, customer, holdMs, manage, releaseExpired, reserve, restock } from "./store-products";
import { billById, issueTx, reverseTx, type Order } from "./store-bills";
import { emitStoreEvent } from "./store-events";
import { likePattern } from "./paging";

export const checkoutSchema = z.object({
  token: z.uuid(), name: z.string().trim().min(2).max(80), phone: z.string().regex(/^[6-9]\d{9}$/),
  address: z.string().trim().max(300), mode: z.enum(["cash", "upi"]), utr: z.string().trim().max(35),
  items: z.array(z.object({ id: z.uuid(), qty: z.number().int().min(1).max(99), price: amount.positive() })).min(1).max(40),
});
const stamp = (status: Status, at: Date) => ({ status, at: at.toISOString() });

export async function placeOrder(db: DB, actor: { ctx: StudentContext; userId: string } | null, data: z.input<typeof checkoutSchema>, ip = "", now = new Date()) {
  const p = checkoutSchema.parse(data);
  const branch = await centre(db);
  if (actor && actor.ctx.branchId !== branch.id) throw new UserError("This catalogue is for another centre.");
  if (p.mode === "upi" && (!branch.vpa || (p.utr && !/^[a-zA-Z0-9]{6,35}$/.test(p.utr)))) throw new UserError("Enter the UPI reference from your payment app.");
  if (p.address && p.address.length < 8) throw new UserError("Enter the complete delivery address.");
  const branchId = branch.id;
  const checkoutHash = createHash("sha256").update(JSON.stringify([
    branchId, actor?.userId, actor?.ctx.studentId, actor?.ctx.name ?? p.name, actor?.ctx.phone ?? p.phone,
    p.address, p.mode, p.mode === "upi" ? p.utr.toUpperCase() : "", p.items,
  ])).digest("hex");
  return db.transaction(async (raw) => {
    const tx = raw as unknown as DB;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${p.token}))`);
    const [old] = await tx.select().from(orders).where(eq(orders.token, p.token));
    if (old) {
      const sameCart = old.lines.length === p.items.length && old.lines.every((line, i) =>
        line.productId === p.items[i].id && line.qty === p.items[i].qty && line.price === p.items[i].price);
      if (old.checkoutHash ? old.checkoutHash !== checkoutHash : !sameCart || old.branchId !== branchId || old.studentId !== (actor?.ctx.studentId ?? null)
        || old.name !== (actor?.ctx.name ?? p.name) || old.phone !== (actor?.ctx.phone ?? p.phone)
        || old.address !== p.address || old.mode !== p.mode || old.utr !== (p.mode === "upi" ? p.utr : ""))
        throw new UserError("This form was already used for another order.");
      return old;
    }
    const lines = await reserve(tx, branchId, p.items.map((i) => ({ ...single("", i.price), productId: i.id, qty: i.qty })));
    const number = "GC-" + randomBytes(6).toString("hex").toUpperCase();
    const [row] = await tx.insert(orders).values({
      number, branchId, lines, checkoutHash, token: p.token, studentId: actor?.ctx.studentId, name: actor?.ctx.name ?? p.name, phone: actor?.ctx.phone ?? p.phone,
      address: p.address, mode: p.mode, utr: p.mode === "upi" ? p.utr : "", status: "New", createdAt: now, timeline: [stamp("New", now)], total: calculate(lines, false).total,
    }).returning();
    await audit(tx, { userId: actor?.userId, branchId, action: "order.place", entity: "order", entityId: row.id, details: { total: row.total }, ip });
    await emitStoreEvent(tx, "order.placed", branchId);
    return row;
  });
}

// The original random checkout token is the buyer's capability, never the public order number alone.
export async function attachReference(db: DB, token: string, number: string, reference: string, now = new Date()) {
  const utr = reference.trim().toUpperCase();
  if (!/^[A-Z0-9]{6,35}$/.test(utr)) throw new UserError("Enter the UPI reference from your payment app.");
  const branch = await centre(db);
  return db.transaction(async tx => {
    const [o] = await tx.select().from(orders).where(and(eq(orders.branchId, branch.id), eq(orders.token, z.uuid().parse(token)),
      eq(orders.number, number), eq(orders.mode, "upi"))).for("update");
    if (!o || o.status === "Cancelled" || (o.utr && o.utr !== utr) || (!o.utr && (+now >= +o.createdAt + holdMs || o.status !== "New")))
      throw new UserError("Reservation unavailable. If you paid, contact the centre with your order number and reference.");
    if (!o.utr) await tx.update(orders).set({ utr }).where(eq(orders.id, o.id));
    return o.number;
  });
}

export async function trackOrder(db: DB, number: string, phone: string) {
  const branch = await centre(db);
  const [row] = await db.select({ number: orders.number, status: orders.status, total: orders.total }).from(orders)
    .where(and(eq(orders.branchId, branch.id), eq(orders.number, number.trim().toUpperCase()), eq(orders.phone, phone.trim())));
  return row ?? null;
}

export async function changeOrder(db: DB, scope: Scope, id: string, next: Status, opts: { studentId?: string; mode?: Order["mode"]; reason?: string; credit?: boolean; expectedStatus?: Status; expectedPaid?: number } = {}, ip = "", now = new Date()) {
  manage(scope);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as DB;
    const [o] = await tx.select().from(orders).where(and(eq(orders.id, z.uuid().parse(id)), branchCond(scope, orders.branchId))).for("update");
    if (!o || o.status === "Cancelled" || (next !== "Cancelled" && statuses.indexOf(next) !== statuses.indexOf(o.status) + 1))
      throw new UserError("Order changed or unavailable. Reload before continuing.");
    let studentId = o.studentId;
    let mode = o.mode;
    let issued;
    let reason = "";
    if (next === "Paid") {
      if (!studentId && opts.studentId) {
        studentId = z.uuid().parse(opts.studentId);
        await customer(tx, o.branchId, studentId);
      }
      mode = modeSchema.parse(opts.mode ?? mode);
      if (o.mode === "upi" && !o.utr && +now >= +o.createdAt + holdMs) throw new UserError("Reservation expired. Reload the orders.");
      if (mode === "upi" && !o.utr) throw new UserError("Wait for the buyer’s UPI reference before confirming.");
      if (mode === "upi" && o.utr.trim()) {
        const ref = o.utr.trim().toUpperCase();
        // Serialize the friendly lookup with competing confirmations, including legacy duplicates.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${o.branchId + ref}))`);
        const [other] = await tx.select({ id: bills.id, number: bills.number }).from(orders)
          .innerJoin(bills, eq(bills.orderId, orders.id)).where(and(eq(orders.branchId, o.branchId), eq(bills.branchId, o.branchId),
            eq(orders.mode, "upi"), sql`upper(trim(${orders.utr})) = ${ref} and ${orders.status} not in ('New', 'Cancelled')`)).limit(1);
        if (other) throw new BillError("This UPI reference already paid bill " + other.number + ".", other.id);
      }
      issued = await issueTx(tx, scope, { name: o.name, phone: o.phone, mode, lines: o.lines, paid: o.total, round: false, token: o.id, studentId }, o, ip, now);
    } else if (next === "Cancelled") {
      if (opts.expectedStatus !== o.status && opts.expectedPaid === undefined)
        throw new UserError("Order changed. Reload before cancelling.");
      reason = opts.reason?.trim() ?? "";
      if (reason.length < 3 || reason.length > 200) throw new UserError("Give a cancellation reason in 3–200 characters.");
      if (o.status === "New") await restock(tx, o.branchId, o.lines);
      else {
        const [b] = await tx.select({ id: bills.id }).from(bills).where(and(eq(bills.orderId, o.id), eq(bills.branchId, o.branchId)));
        await reverseTx(tx, scope, b.id, reason, !!opts.credit, opts.expectedPaid ?? o.total, ip);
      }
    }
    await tx.update(orders).set({ status: next, studentId, mode, reason, timeline: [...o.timeline, stamp(next, now)] }).where(eq(orders.id, id));
    await audit(tx, { ...scope, branchId: o.branchId, action: "order.status", entity: "order", entityId: id, details: { next, studentId }, ip });
    return issued;
  });
}

export async function reverseBill(db: DB, scope: Scope, id: string, reason: string, credit: boolean, expectedPaid: number, ip = "") {
  const b = await billById(db, scope, id);
  if (!b) throw new UserError("Bill unavailable.");
  if (b.orderId) await changeOrder(db, scope, b.orderId, "Cancelled", { reason, credit, expectedPaid }, ip);
  else await db.transaction((raw) => reverseTx(raw as unknown as DB, scope, id, reason, credit, expectedPaid, ip));
}

export async function orderPage(db: DB, scope: Scope, params: { status?: string; q?: string; method?: string; mode?: string; page?: string; date?: string; view?: string }) {
  manage(scope);
  await releaseExpired(db, scope);
  const status = statuses.find((s) => s === params.status) ?? "New";
  const q = likePattern((params.q ?? "").trim().slice(0, 100));
  const board = params.view !== "table";
  const date = params.date && isRealDate(params.date) ? params.date : null;
  const where = and(branchCond(scope, orders.branchId),
    date ? sql`${orders.createdAt} >= ${date + "T00:00:00+05:30"}::timestamptz and ${orders.createdAt} < ${addDays(date,1) + "T00:00:00+05:30"}::timestamptz` : undefined,
    params.q ? or(ilike(orders.name, q), ilike(orders.phone, q), ilike(orders.number, q), ilike(orders.utr, q)) : undefined,
    params.method === "delivery" ? sql`${orders.address} <> ''` : params.method === "pickup" ? eq(orders.address, "") : undefined,
    modeSchema.safeParse(params.mode).success ? eq(orders.mode, modeSchema.parse(params.mode)) : undefined);
  const counts = await db.select({ status: orders.status, n: sql<number>`count(*)::int` }).from(orders).where(where).groupBy(orders.status);
  const pages = Math.ceil((counts.find((c) => c.status === status)?.n ?? 0) / 30);
  const page = Math.max(1, Math.min(pages, parseInt(params.page ?? "") || 1));
  const rows: Order[] = [];
  for (const s of board ? statuses : [status]) {
    if (!counts.some((c) => c.status === s)) continue;
    rows.push(...await db.select().from(orders).where(and(where, eq(orders.status, s)))
      .orderBy(desc(orders.createdAt), desc(orders.id)).limit(board ? 12 : 30).offset(board ? 0 : (page - 1) * 30));
  }
  return { rows, counts, status, page, board };
}

export async function selectedOrders(db: DB, scope: Scope, ids: string[]) {
  manage(scope);
  return db.select().from(orders).where(and(branchCond(scope, orders.branchId), inArray(orders.id, ids.filter(isUuid).slice(0, 60))));
}
