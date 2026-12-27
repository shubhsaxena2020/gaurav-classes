import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { branchCounters, enrolments, payments, storeBills as bills, storeEntries as entries, storeOrders as orders } from "@/db/schema";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { states, validGstin } from "@/lib/gst";
import { todayIST } from "@/lib/money";
import { amount, calculate, financialYear, lineSchema, modeSchema, type Line } from "@/lib/store";
import { assertDayOpen, lockBranchLedger, recordPayment, refundPayment, type PaymentMode } from "./fees";
import { branchCond, narrow, type Scope } from "./scope";
import { centre, customer, feeLine, manage, reserve, restock } from "./store-products";
import { emitStoreEvent } from "./store-events";
import { isUuid, type StudentContext } from "./access";

export type Bill = typeof bills.$inferSelect;
export type Order = typeof orders.$inferSelect;
export const billSchema = z.object({
  token: z.uuid(), name: z.string().trim().max(80), phone: z.string().regex(/^([6-9]\d{9})?$/),
  studentId: z.uuid().nullable(), lines: z.array(lineSchema).min(1).max(40),
  mode: modeSchema, paid: amount, round: z.boolean(),
  supply: z.string().regex(/^\d{2}$/).refine((s) => !!states[s]).optional(),
  gstin: z.string().max(15).optional(),
});


async function nextNumber(tx: DB, branchId: string, day: string, prefix: "B" | "CN") {
  const fy = financialYear(day);
  const [counter] = await tx.insert(branchCounters).values({ branchId, kind: prefix + fy, value: 1 })
    .onConflictDoUpdate({ target: [branchCounters.branchId, branchCounters.kind], set: { value: sql`${branchCounters.value} + 1` } }).returning();
  return prefix + "/" + fy + "/" + String(counter.value).padStart(5, "0");
}

async function lockFees(tx: DB, scope: Scope, lines: Line[]) {
  const ids = lines.flatMap((l) => l.enrolmentId ? [l.enrolmentId] : []);
  if (ids.length !== new Set(ids).size) throw new UserError("Add each instalment only once.");
  if (ids.length) await tx.select({ id: enrolments.id }).from(enrolments).where(and(branchCond(scope, enrolments.branchId), inArray(enrolments.id, ids))).orderBy(enrolments.id).for("update");
}

// Apply receipts first. Only the remainder is store revenue in the drawer.
async function collectTx(tx: DB, scope: Scope, bill: Bill, received: number, mode: PaymentMode, day: string, ip: string, now = new Date()) {
  if (bill.reversedOn || received <= 0 || received > bill.total - bill.paid) throw new UserError("Check the remaining balance before recording payment.");
  const { branchId, id: billId } = bill;
  await lockFees(tx, scope, bill.lines);
  await lockBranchLedger(tx, branchId);
  await assertDayOpen(tx, branchId, day);
  let remaining = received, allocated = bill.paid;
  for (const l of bill.lines) {
    if (!l.enrolmentId || !remaining) continue;
    const applied = Math.min(allocated, l.price);
    allocated -= applied;
    const part = Math.min(remaining, l.price - applied);
    if (!part) continue;
    const current = await feeLine(tx, scope, bill.studentId!, l.enrolmentId);
    if (!current || current.instalmentId !== l.instalmentId || current.price !== l.price - applied) throw new UserError("The fee balance changed. Review the ledger before continuing.");
    const receipt = await recordPayment(tx, scope, { enrolmentId: l.enrolmentId, amountPaise: part, mode, receivedOn: day, note: bill.number }, ip, billId);
    await tx.insert(entries).values({ branchId, billId, paymentId: receipt.id, day, mode, amount: 0 });
    remaining -= part;
  }
  if (remaining) await tx.insert(entries).values({ branchId, billId, day, mode, amount: remaining, createdAt: now });
  const [updated] = await tx.update(bills).set({ paid: bill.paid + received }).where(eq(bills.id, billId)).returning();
  await audit(tx, { ...scope, branchId, action: "bill.collect", entity: "bill", entityId: billId, details: { received, mode }, ip });
  if (updated.paid === updated.total) await emitStoreEvent(tx, "bill.paid", branchId);
  return updated;
}

export async function issueTx(tx: DB, scope: Scope, input: z.infer<typeof billSchema>, order: Order | null, ip: string, now = new Date()) {
  manage(scope);
  const p = billSchema.parse(input);
  const { id: branchId, gstin } = await centre(tx, scope);
  if (p.gstin !== undefined && p.gstin !== gstin) throw new UserError("Centre settings changed. Reload the bill.");
  if (gstin && !validGstin(gstin)) throw new UserError("Check the GSTIN in Centre settings.");
  if (!gstin && (p.supply || p.lines.some((l) => l.rate))) throw new UserError("GST requires a saved GSTIN.");
  const supply = p.supply ?? gstin.slice(0, 2);
  if (order && order.branchId !== branchId) throw new UserError("Order unavailable.");
  const buyer = p.studentId ? await customer(tx, branchId, p.studentId) : { name: p.name || "Walk-in", phone: p.phone };
  const local = narrow(scope, branchId);
  await lockFees(tx, local, p.lines);
  for (const l of p.lines) {
    if (!l.enrolmentId) continue;
    const due = p.studentId && await feeLine(tx, local, p.studentId, l.enrolmentId);
    if (!due || l.productId || due.instalmentId !== l.instalmentId || l.price !== due.price || l.qty !== 1 || l.rate || l.discount)
      throw new UserError("Select the current fee instalment without extra tax or discount.");
    l.name = due.name;
    const [open] = await tx.select({ number: bills.number }).from(bills).where(and(eq(bills.studentId, p.studentId!), eq(bills.branchId, branchId),
      isNull(bills.reversedOn), sql`${bills.paid} < ${bills.total} and ${bills.lines} @> ${JSON.stringify([{ instalmentId: l.instalmentId }])}::jsonb`));
    if (open) throw new UserError("Collect the existing bill " + open.number + " first.");
  }
  const lines = order ? order.lines : await reserve(tx, branchId, p.lines);
  if (!p.studentId && lines.some((l) => l.batchId)) throw new UserError("Link a student for digital access.");
  if (lines.some((l) => l.rate && !/^\d{4,8}$/.test(l.hsn))) throw new UserError("Enter the HSN/SAC for each taxed item under More.");
  const { total } = calculate(lines, p.round, supply !== gstin.slice(0, 2));
  if (!total || p.paid > total || total < lines.reduce((n, l) => n + (l.enrolmentId ? l.price : 0), 0)) throw new UserError("Check payment and round-off. The total must cover the fee instalments.");
  const day = todayIST(now);
  const number = await nextNumber(tx, branchId, day, "B");
  const [bill] = await tx.insert(bills).values({ ...p, ...buyer, lines, number, total, paid: 0, branchId, orderId: order?.id, issuedOn: day, createdAt: now, gstin, supply }).returning();
  await audit(tx, { ...scope, branchId, action: "bill.issue", entity: "bill", entityId: bill.id, details: { total, orderId: order?.id }, ip });
  return p.paid ? collectTx(tx, local, bill, p.paid, p.mode, day, ip, now) : bill;
}

export async function issueBill(db: DB, scope: Scope, input: z.infer<typeof billSchema>, ip = "", now = new Date()) {
  return db.transaction((raw) => issueTx(raw as unknown as DB, scope, input, null, ip, now));
}

export async function collectBalance(db: DB, scope: Scope, id: string, expectedPaid: number, received: number, mode: PaymentMode, ip = "") {
  manage(scope);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as DB;
    const [b] = await tx.select().from(bills).where(and(branchCond(scope, bills.branchId), eq(bills.id, id))).for("update");
    if (!b || b.paid !== expectedPaid) throw new UserError("Balance changed. Reload this bill.");
    return collectTx(tx, scope, b, amount.parse(received), modeSchema.parse(mode), todayIST(), ip);
  });
}

export async function reverseTx(tx: DB, scope: Scope, id: string, reason: string, credit: boolean, expectedPaid: number, ip: string) {
  manage(scope);
  const [b] = await tx.select().from(bills).where(and(branchCond(scope, bills.branchId), eq(bills.id, id))).for("update");
  if (!b || b.reversedOn) throw new UserError("No open bill found.");
  if (b.paid !== expectedPaid) throw new UserError("Payment changed. Reload this bill and confirm the refund again.");
  if (reason.trim().length < 3 || reason.length > 200) throw new UserError("Give a reason in 3–200 characters.");
  const { branchId } = b;
  const day = todayIST();
  await lockFees(tx, scope, b.lines);
  await restock(tx, branchId, b.lines);
  const movements = await tx.select({ entry: entries, fee: payments.amountPaise }).from(entries)
    .leftJoin(payments, eq(entries.paymentId, payments.id)).where(and(eq(entries.billId, id), eq(entries.branchId, branchId)));
  if (b.paid) {
    await lockBranchLedger(tx, branchId);
    await assertDayOpen(tx, branchId, day);
  }
  for (const { entry, fee } of movements) {
    if (entry.paymentId && fee) await refundPayment(tx, scope, { paymentId: entry.paymentId, amountPaise: fee, reason, refundedOn: day }, ip, b.id);
    else await tx.insert(entries).values({ billId: id, branchId, day, mode: entry.mode, amount: -entry.amount });
  }
  const note = credit ? await nextNumber(tx, branchId, day, "CN") : null;
  await tx.update(bills).set({ reversedOn: day, credit: note, reason }).where(eq(bills.id, id));
  await audit(tx, { ...scope, branchId, action: credit ? "bill.credit" : "bill.cancel", entity: "bill", entityId: id, details: { refunded: b.paid }, ip });
}

export async function billById(db: DB, viewer: Scope | StudentContext, id: string) {
  if (!isUuid(id)) return null;
  if ("role" in viewer) manage(viewer);
  const [row] = await db.select().from(bills).where(and(eq(bills.id, id), "role" in viewer ? branchCond(viewer, bills.branchId)
    : and(eq(bills.branchId, viewer.branchId), eq(bills.studentId, viewer.studentId))));
  if (!row) return null;
  const modes = await db.selectDistinct({ mode: entries.mode }).from(entries).where(and(eq(entries.branchId, row.branchId), eq(entries.billId, row.id)));
  return { ...row, receivedModes: modes.map((m) => m.mode).sort().join(" + ") };
}

// The independent random token is the only public capability. Project on the server,
// including each JSON line, so the client payload contains no private record IDs.
export async function sharedBill(db: DB, token: string) {
  if (!isUuid(token)) return null;
  const [b] = await db.select({
    number: bills.number, issuedOn: bills.issuedOn, paid: bills.paid, lines: bills.lines, mode: bills.mode,
    gstin: bills.gstin, supply: bills.supply, round: bills.round, reversedOn: bills.reversedOn, credit: bills.credit,
    initial: sql<string>`left(trim(${bills.name}), 1)`, id: bills.id, branchId: bills.branchId,
  }).from(bills).where(eq(bills.shareToken, token));
  if (!b) return null;
  const { initial, id, branchId, lines, ...sheet } = b;
  const modes = await db.selectDistinct({ mode: entries.mode }).from(entries).where(and(eq(entries.branchId, branchId), eq(entries.billId, id)));
  return {
    ...sheet, name: initial + "•••", phone: "", receivedModes: modes.map((m) => m.mode).sort().join(" + "),
    lines: lines.map(({ name, qty, price, discount, percent, rate, hsn }) => ({
      name: name.replace(/(?:\d[\s-]*){10,}/g, "•••"), qty, price, discount, percent, rate, hsn,
    })),
  };
}

export async function purchases(db: DB, ctx: StudentContext) {
  const mine = await db.select().from(orders).where(and(eq(orders.branchId, ctx.branchId), eq(orders.studentId, ctx.studentId))).orderBy(desc(orders.createdAt)).limit(50);
  const issued = await db.select().from(bills).where(and(eq(bills.branchId, ctx.branchId), eq(bills.studentId, ctx.studentId))).orderBy(desc(bills.createdAt)).limit(50);
  return { mine, issued };
}
