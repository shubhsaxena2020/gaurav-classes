import { and, eq } from "drizzle-orm";
import { addDays, todayIST } from "@/lib/money";
import { single, type Status } from "@/lib/store";
import { makeScope, type Scope } from "@/server/scope";
import { issueBill } from "@/server/store-bills";
import { changeOrder, placeOrder } from "@/server/store-orders";
import { studentContextById } from "@/server/access";
import type { DB } from "./index";
import { branchId, courses, desk, examId, groups, pilotAccounts, studentId } from "./exam-config";
import { storeOrders, storeProducts } from "./schema";

const scope = makeScope({ ...desk, branchIds: [branchId] });
const workbook = examId(8000);

export async function seedExamStore(db: DB, students: { name: string; phone: string; id: string; createdAt: Date }[], now: Date) {
  const catalogue = courses.flatMap(({ name, subjects }, i) => [
    { kind: "Book", name: name + " " + subjects[0] + " Workbook", price: 24900, stock: 32 },
    { kind: "Printed notes", name: name + " " + subjects[1] + " Revision Notes", price: 12000, stock: 18 },
    { kind: "Test series", name: name + " Timed Practice", price: 39900, stock: 0, batchId: groups[i].id },
  ] as const);
  const products = await db.insert(storeProducts).values([
    ...catalogue, { kind: "Centre item" as const, name: "Centre ID Card", price: 5000, stock: 20 },
    { kind: "Centre item" as const, name: "Study Bag", price: 35000, stock: 5 },
  ].map((p, i) => ({ ...p, mrp: p.price, branchId, id: examId(8000 + i) }))).returning();
  // Nearly sold out, so the daily brief has a reorder to suggest. Not part of the generated orders below.
  await db.insert(storeProducts).values({ id: examId(8900), branchId, name: "Sample · SSC arithmetic workbook", kind: "Book", stock: 2, price: 15000, mrp: 15000 });
  const recent: Status[] = ["Ready", "Handed over", "Paid", "Ready", "New", "Paid", "Ready", "New", "Paid", "New", "New"];
  for (let i = 0; i < 40; i++) {
    const age = i < 29 ? 59 - i * 2 : Math.floor((39 - i) / 3);
    const at = age ? new Date(addDays(todayIST(now), -age) + "T" + (10 + i % 9) + ":15:00+05:30")
      : new Date(+now - (5 + (39 - i) * 19) * 60000);
    const status = recent[i - 29] ?? (i % 7 === 2 ? "Cancelled" : "Handed over");
    const enrolled = students.filter(s => s.createdAt <= at);
    const buyer = enrolled[i === 37 ? 0 : i * 17 % enrolled.length];
    const p = products[(i * 7) % products.length];
    const order = await placeOrder(db, null, {
      token: crypto.randomUUID(), name: buyer.name, phone: buyer.phone, address: i % 5 || p.batchId ? "" : "Sample delivery, Kanpur",
      mode: i % 2 ? "upi" : "cash", utr: "SAMPLE" + i, items: [{ id: p.id, qty: 1, price: p.price }],
    }, "", at);
    const after = (minutes: number) => new Date(+at + minutes * 60000);
    if (status === "Cancelled") {
      await changeOrder(db, scope, order.id, status, { expectedStatus: "New", reason: "Ordered the wrong edition" }, "", after(6));
    } else if (status !== "New") {
      await changeOrder(db, scope, order.id, "Paid", { studentId: buyer.id, mode: i % 6 === 0 ? "bank" : order.mode }, "", after(3));
      if (status !== "Paid") await changeOrder(db, scope, order.id, "Ready", {}, "", after(8));
      if (status === "Handed over") await changeOrder(db, scope, order.id, status, {}, "", after(35));
    }
    if (i % 8 === 0) await issueBill(db, scope, {
      token: crypto.randomUUID(), studentId: buyer.id, name: "", phone: "", mode: "cash", paid: i % 16 ? 10000 : 0,
      round: false, lines: [{ ...single(products[0].name, products[0].price), productId: workbook }],
    }, "", after(40));
  }
}

export async function sampleOrder(db: DB, run: string, ip: string) {
  const ctx = await studentContextById(db, studentId(0));
  const [p] = await db.select().from(storeProducts).where(and(eq(storeProducts.id, workbook), eq(storeProducts.branchId, branchId)));
  if (!ctx || ctx.branchId !== branchId || p?.branchId !== branchId) throw new Error("Missing sample data");
  return placeOrder(db, { ctx, userId: pilotAccounts[3].id }, {
    token: run, name: ctx.name, phone: ctx.phone, mode: "cash", utr: "", address: "", items: [{ id: p.id, qty: 1, price: p.price }],
  }, ip);
}

export async function sampleBill(db: DB, scope: Scope, run: string, ip: string) {
  const [order] = await db.select().from(storeOrders).where(and(eq(storeOrders.branchId, branchId),
    eq(storeOrders.token, run), eq(storeOrders.studentId, studentId(0))));
  if (!order) throw new Error("Missing sample order");
  return changeOrder(db, scope, order.id, "Paid", {}, ip);
}
