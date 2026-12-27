import { and, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { payments, storeBills as bills, storeEntries as entries, storeProducts as products } from "@/db/schema";
import { branchCond, type Scope } from "./scope";
import { likePattern } from "./paging";
import { manage, releaseExpired } from "./store-products";
import { addDays, isRealDate, todayIST } from "@/lib/money";
import { rupeesCsv } from "@/lib/csv";
import { calculate, type Line } from "@/lib/store";
import { UserError } from "@/lib/errors";

export async function forOrder(db: DB, scope: Scope, id: string) {
  manage(scope);
  const [b] = await db.select({ id: bills.id, number: bills.number }).from(bills).where(and(eq(bills.orderId, id), branchCond(scope, bills.branchId)));
  return b;
}

export async function billReceipts(db: DB, scope: Scope, id: string) {
  manage(scope);
  return db.select({ id: payments.id, label: payments.issuedLabel, mode: entries.mode, amount: entries.amount, fee: payments.amountPaise, day: entries.day })
    .from(entries).leftJoin(payments, eq(entries.paymentId, payments.id))
    .where(and(eq(entries.billId, id), branchCond(scope, entries.branchId))).orderBy(entries.createdAt);
}

export async function recentBills(db: DB, scope: Scope, q = "", page = 1) {
  manage(scope);
  const term = likePattern(q.slice(0, 80));
  return db.select().from(bills).where(and(branchCond(scope, bills.branchId), q ? or(ilike(bills.name, term), ilike(bills.number, term), ilike(bills.phone, term), ilike(bills.credit, term)) : undefined))
    .orderBy(desc(bills.createdAt), desc(bills.id)).limit(31).offset((page - 1) * 30);
}

export const reportNames = { day: "Daily sales", product: "Product sales", unpaid: "Unpaid bills", low: "Low stock" };
export async function storeReport(db: DB, scope: Scope, params: { kind?: string; from?: string; to?: string }) {
  manage(scope);
  const kind = Object.keys(reportNames).find((k) => k === params.kind) as keyof typeof reportNames | undefined ?? "day";
  const today = todayIST();
  const from = params.from && isRealDate(params.from) ? params.from : addDays(today,-29);
  const to = params.to && isRealDate(params.to) ? params.to : today;
  const rows: (string | number)[][] = [];
  const links: string[] = [];
  let headers: string[];
  const scoped = branchCond(scope, bills.branchId);
  if (kind === "low") {
    await releaseExpired(db, scope);
    headers = ["Product", "Type", "Available"];
    const items = await db.select({ name: products.name, kind: products.kind, stock: products.stock, id: products.id }).from(products)
      .where(and(branchCond(scope, products.branchId), eq(products.active, true), isNull(products.batchId), sql`${products.stock} <= 5`)).orderBy(products.stock);
    for (const p of items) { rows.push([p.name,p.kind,p.stock]); links.push("/products?edit=" + p.id); }
  } else if (kind === "unpaid") {
    headers = ["Bill", "Date", "Customer", "Total (₹)", "Received (₹)", "Balance (₹)"];
    const open = await db.select().from(bills).where(and(scoped, isNull(bills.reversedOn), sql`${bills.paid} < ${bills.total}`)).orderBy(bills.issuedOn).limit(10001);
    if (open.length > 10000) throw new UserError("Too many outstanding bills to display.");
    for (const b of open) {
      rows.push([b.number,b.issuedOn,b.name,rupeesCsv(b.total),rupeesCsv(b.paid),rupeesCsv(b.total-b.paid)]);
      links.push("/bills/" + b.id);
    }
  } else {
    if (to < from) throw new UserError("Choose an end date on or after the start date.");
    headers = kind === "day" ? ["Day", "Bills", "Sales (₹)", "Reversed (₹)", "Net (₹)"] : ["Product", "Net units", "Sales after discount and GST (₹)"];
    const sales = await db.select({ lines: bills.lines, issued: bills.issuedOn, reversed: bills.reversedOn, total: bills.total }).from(bills)
      .where(and(scoped, or(sql`${bills.issuedOn} between ${from} and ${to}`, sql`${bills.reversedOn} between ${from} and ${to}`))).limit(10001);
    if (sales.length > 10000) throw new UserError("Choose a shorter date range.");
    const sums = new Map<string, { name: string; qty: number; sales: number; returned: number }>();
    function add(key: string, name: string, qty: number, value: number, reverse: boolean) {
      const s = sums.get(key) ?? { name, qty: 0, sales: 0, returned: 0 };
      s.qty += qty;
      if (reverse) s.returned += value;
      else s.sales += value;
      sums.set(key, s);
    }
    for (const b of sales) {
      for (const [date, reverse] of [[b.issued,false],[b.reversed,true]] as const) {
        if (!date || date < from || date > to) continue;
        if (kind === "day") add(date, date, reverse ? 0 : 1, b.total, reverse);
        else for (const l of calculate(b.lines as Line[], false).items) {
          if (l.productId) add(l.productId, l.name, reverse ? -l.qty : l.qty, l.net, reverse);
        }
      }
    }
    for (const s of [...sums.values()].sort((a,b) => kind === "day" ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name))) {
      rows.push([s.name,s.qty,...(kind === "day" ? [rupeesCsv(s.sales),rupeesCsv(s.returned)] : []),rupeesCsv(s.sales-s.returned)]);
    }
  }
  return { kind, from, to, headers, rows, links };
}
