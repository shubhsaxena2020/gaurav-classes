import type { DB } from "@/db";
import { emitLive } from "./live-events";

export function emitStoreEvent(tx: DB, event: "order.placed" | "bill.paid", branchId: string) {
  return emitLive(tx, branchId, event === "order.placed" ? "order_placed" : "bill_paid");
}
