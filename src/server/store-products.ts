import { and, asc, eq, ilike, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { batches, branches, storeOrders as orders, storeProducts as products, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { amount, digital, kinds, single, type Line } from "@/lib/store";
import { branchCond, type Scope } from "./scope";
import { getLedger, listStudentFees } from "./fees";
import { likePattern } from "./paging";

export type Product = typeof products.$inferSelect;
export function manage(scope: Scope) {
  if (!can(scope.role, "store.manage")) throw new AuthzError();
}

// The public shop serves the single live centre. Never accept a branch id at checkout.
export async function centre(db: DB, scope?: Scope) {
  const [row] = await db.select({ id: branches.id, vpa: branches.upiVpa, payee: branches.upiName, gstin: branches.gstin })
    .from(branches).where(and(eq(branches.active, true), isNull(branches.deletedAt), scope && branchCond(scope, branches.id))).orderBy(asc(branches.id)).limit(1);
  if (!row) throw new UserError("No active centre found.");
  return row;
}

export const holdMs = 30 * 60_000;

// Only UPI checkouts waiting for a reference are temporary. Lock before returning stock.
export async function releaseExpired(db: DB, centre: string | Scope, now = new Date()) {
  const where = and(typeof centre === "string" ? eq(orders.branchId, centre) : branchCond(centre, orders.branchId),
    eq(orders.status, "New"), eq(orders.mode, "upi"), eq(orders.utr, ""), lte(orders.createdAt, new Date(+now - holdMs)));
  if (!(await db.select({ id: orders.id }).from(orders).where(where).limit(1)).length) return;
  await db.transaction(async tx => {
    const expired = await tx.select().from(orders).where(where).orderBy(orders.id).for("update");
    for (const o of expired) {
      await restock(tx as unknown as DB, o.branchId, o.lines);
      await tx.update(orders).set({ status: "Cancelled", reason: "UPI reservation expired",
        timeline: [...o.timeline, { status: "Cancelled", at: now.toISOString() }] }).where(eq(orders.id, o.id));
    }
  });
}

export async function catalogue(db: DB, scope?: Scope) {
  const branch = await centre(db, scope);
  await releaseExpired(db, branch.id);
  const items = await db.select().from(products).where(and(eq(products.branchId, branch.id),
    scope && can(scope.role, "store.manage") ? undefined : eq(products.active, true))).orderBy(asc(products.createdAt), asc(products.id));
  return { branch, items };
}

export const productSchema = z.object({
  id: z.uuid().optional(), name: z.string().trim().min(2).max(100), kind: z.enum(kinds),
  price: amount.positive(), mrp: amount.positive(), stock: z.number().int().min(0).max(1000000),
  active: z.boolean(), batchId: z.uuid().nullable(), photo: z.string().max(500000).optional(),
  originalStock: z.number().int().optional(),
});

export async function saveProduct(db: DB, scope: Scope, data: z.input<typeof productSchema>, ip = "") {
  manage(scope);
  const { id, originalStock, ...p } = productSchema.parse(data);
  const { id: branchId } = await centre(db, scope);
  if (p.mrp < p.price) throw new UserError("MRP cannot be below the selling price.");
  if (digital(p.kind)) {
    if (!p.batchId) throw new UserError("Select a batch for digital access.");
    const [b] = await db.select({ id: batches.id }).from(batches).where(and(eq(batches.id, p.batchId), eq(batches.branchId, branchId), eq(batches.active, true), isNull(batches.deletedAt)));
    if (!b) throw new UserError("Select an active batch at this centre.");
    p.stock = 0;
  } else p.batchId = null;
  return db.transaction(async (raw) => {
    const tx = raw as unknown as DB;
    const [row] = id ? await tx.update(products).set(p).where(and(eq(products.id, id), eq(products.branchId, branchId),
      eq(products.stock, originalStock ?? -1))).returning() : await tx.insert(products).values({ branchId, ...p }).returning();
    if (!row) throw new UserError("Stock has changed or the product is unavailable. Reload before editing.");
    await audit(tx, { ...scope, ip, action: id ? "product.edit" : "product.add", branchId, entity: "product", entityId: row.id, details: { price: row.price, stock: row.stock, active: row.active } });
    return row;
  });
}

export async function customers(db: DB, scope: Scope, query: string) {
  manage(scope);
  const q = likePattern(query.trim().slice(0, 80));
  return db.select({ id: students.id, name: students.name, phone: students.phone }).from(students)
    .where(and(branchCond(scope, students.branchId), eq(students.active, true), isNull(students.deletedAt),
      or(ilike(students.name, q), ilike(students.phone, q)))).orderBy(asc(students.name)).limit(12);
}

export async function customer(db: DB, branchId: string, id: string) {
  const [s] = await db.select({ name: students.name, phone: students.phone }).from(students)
    .where(and(eq(students.id, id), eq(students.branchId, branchId), eq(students.active, true), isNull(students.deletedAt)));
  if (!s) throw new UserError("Select an active student at this centre.");
  return s;
}

export async function feeLine(db: DB, scope: Scope, studentId: string, enrolmentId: string) {
  const l = await getLedger(db, scope, enrolmentId);
  if (!l || l.studentId !== studentId || l.status !== "active") return null;
  const i = l.instalments.find((i) => i.status !== "paid");
  return i ? { ...single(l.batchName + " · Instalment " + i.seq, i.amountPaise - i.paidPaise), enrolmentId, instalmentId: i.id } : null;
}

export async function feeChoices(db: DB, scope: Scope, studentId: string) {
  manage(scope);
  const fees = await listStudentFees(db, scope, studentId);
  const lines: Line[] = [];
  for (const f of fees) {
    const l = await feeLine(db, scope, studentId, f.enrolmentId);
    if (l) lines.push(l);
  }
  return lines;
}

// Lock in a stable order. Never accept a posted price, entitlement or stock count.
export async function reserve(tx: DB, branchId: string, lines: Line[]) {
  if (lines.some(l => l.productId)) await releaseExpired(tx, branchId);
  const result = lines.map((l) => ({ ...l }));
  for (const l of result.filter((l) => l.productId).sort((a, b) => a.productId!.localeCompare(b.productId!))) {
    const [p] = await tx.select().from(products).where(and(eq(products.id, l.productId!), eq(products.branchId, branchId), eq(products.active, true))).for("update");
    if (!p || p.price !== l.price) throw new UserError("The catalogue changed. Reload to check today’s price.");
    if (p.batchId) {
      if (l.qty !== 1 || result.filter((x) => x.productId === p.id).length > 1) throw new UserError("Choose one digital copy per student.");
      l.batchId = p.batchId;
      l.testsOnly = p.kind === "Test series";
    } else {
      if (l.qty > p.stock) throw new UserError("Insufficient stock for " + p.name + ".");
      await tx.update(products).set({ stock: p.stock - l.qty }).where(eq(products.id, p.id));
    }
    l.name = p.name;
    if (p.kind === "Book" && !l.hsn) l.hsn = "4901";
  }
  return result;
}

export async function restock(tx: DB, branchId: string, lines: Line[]) {
  for (const l of lines.filter((l) => l.productId && !l.batchId).sort((a, b) => a.productId!.localeCompare(b.productId!))) {
    await tx.update(products).set({ stock: sql`${products.stock} + ${l.qty}` }).where(and(eq(products.id, l.productId!), eq(products.branchId, branchId)));
  }
}
