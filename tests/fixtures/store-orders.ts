import type { DB } from "@/db";
import { storeOrders } from "@/db/schema";
import { single, statuses } from "@/lib/store";

/** Add seven examples per column to the five standard demo orders. */
export async function addOrderExamples(db: DB, branchId: string) {
  const names = ["Aarav", "Ishita", "Diya", "Kabir", "Meera", "Neha", "Rohan"];
  const titles = ["SSC Speed Maths Workbook", "Study Bag", "Bank Data Interpretation", "Police Arithmetic Notes", "Centre ID Card"];
  const prices = [24900,35000,27500,12000,5000];
  const now = Date.now();
  await db.insert(storeOrders).values(Array.from({ length: 35 }, (_, i) => {
    const n = i % 5, item = (n + Math.floor(i / 5)) % 5;
    const createdAt = new Date(now - (i + 1) * 180000);
    const qty = i % 4 === 0 ? 2 : 1;
    return {
      branchId, token: crypto.randomUUID(), number: "GC-SAMPLE" + (1001 + i), name: names[i % names.length] + " · Demo",
      phone: "90000000" + (30 + i), address: i % 3 ? "" : "Sample delivery, Kanpur", mode: i % 2 ? "upi" as const : "cash" as const,
      utr: i % 2 ? "DEMO" + (100000 + i) : "", status: statuses[n], createdAt,
      lines: [{ ...single(titles[item], prices[item]), qty }], total: prices[item] * qty,
      timeline: [{ status: statuses[n], at: createdAt.toISOString() }],
    };
  }));
}
