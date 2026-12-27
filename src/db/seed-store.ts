import type { DB } from "./index";
import { DEMO_IDS as ids } from "./seed";
import { storeProducts } from "./schema";
import { single, type kinds } from "@/lib/store";
import { makeScope } from "@/server/scope";
import { changeOrder, placeOrder } from "@/server/store-orders";
import { issueBill } from "@/server/store-bills";

const samples: [string, typeof kinds[number], number, number, number, string?][] = [
  ["SSC Speed Maths Workbook", "Book", 249, 320, 26],
  ["Bank Reasoning Practice", "Test series", 399, 499, 0, ids.batchGnMaths10],
  ["Police Arithmetic Notes", "Printed notes", 120, 150, 14],
  ["Railway Number Systems", "Recorded course", 699, 850, 0, ids.batchKdBank],
  ["SSC Maths Workshop", "Live course", 499, 600, 0, ids.batchGnScience12],
  ["Bank Data Interpretation", "Book", 275, 330, 15],
  ["Centre ID Card", "Centre item", 50, 50, 20],
  ["Study Bag", "Centre item", 350, 400, 3],
];

export async function seedStore(db: DB) {
  const branchId = ids.geeta;
  const scope = makeScope({ id: ids.adminGeeta, name: "Demo Admin", role: "branch_admin", branchIds: [branchId] });
  const items = await db.insert(storeProducts).values(samples.map(([name, kind, price, mrp, stock, batchId], index) => ({
    id: "00000000-0000-4000-8000-00000002700" + index, branchId, name, kind, price: price * 100, mrp: mrp * 100, stock, batchId,
  }))).returning();
  for (const [i, status] of (["New", "Paid", "Ready", "Handed over", "Cancelled"] as const).entries()) {
    const item = items[[0, 5, 2, 6, 7][i]];
    const order = await placeOrder(db, null, {
      token: crypto.randomUUID(), name: "Demo Student", phone: "9000000021", address: "", mode: "upi", utr: "DEMO0000000" + i,
      items: [{ id: item.id, qty: 1, price: item.price }],
    });
    if (status === "New") continue;
    if (status === "Cancelled") {
      await changeOrder(db, scope, order.id, status, { expectedStatus: "New", reason: "Sample cancellation" });
      continue;
    }
    await changeOrder(db, scope, order.id, "Paid", { studentId: ids.stuDemo });
    if (status !== "Paid") await changeOrder(db, scope, order.id, "Ready");
    if (status === "Handed over") await changeOrder(db, scope, order.id, status);
  }
  if (process.env.NODE_ENV === "development" && process.env.STORE_TEST_40 === "1") await (await import("../../tests/fixtures/store-orders")).addOrderExamples(db, branchId);
  await issueBill(db, scope, {
    token: crypto.randomUUID(), name: "", phone: "", studentId: ids.stuDemo, mode: "upi", paid: 15000, round: true,
    lines: [ { ...single(items[0].name, items[0].price), productId: items[0].id, qty: 2, percent: true, discount: 1000 },
      { ...single(items[2].name, items[2].price), productId: items[2].id } ],
  });
}
