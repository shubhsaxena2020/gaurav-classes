import { inArray, like } from "drizzle-orm";
import type { DB } from "./index";
import { auditLog, branchCounters, storeBills, storeEntries, storeOrders, storeProducts } from "./schema";

// Only used on the freshly generated, isolated exam fixture. Both seeds have
// identical centre, batch and learner IDs. Replay live events on the target.
export async function preparedStore(local: DB) {
  const products = await local.select().from(storeProducts);
  const orders = await local.select().from(storeOrders);
  const bills = await local.select().from(storeBills);
  const entries = await local.select().from(storeEntries);
  const counters = await local.select().from(branchCounters).where(like(branchCounters.kind, "B%"));
  const history = await local.select().from(auditLog).where(inArray(auditLog.entity, ["order", "bill"]));
  return async (tx: DB) => {
    await tx.insert(storeProducts).values(products);
    await tx.insert(storeOrders).values(orders);
    await tx.insert(storeBills).values(bills);
    await tx.insert(storeEntries).values(entries);
    await tx.insert(branchCounters).values(counters);
    await tx.insert(auditLog).values(history);
  };
}
