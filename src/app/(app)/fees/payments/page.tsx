import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { addDays, formatDate, formatINR, todayIST, isRealDate } from "@/lib/money";
import { pagePayments, paymentsSummary, type PaymentMode } from "@/server/fees";
import { Pager } from "@/components/pager";
import { Badge, Button, Card, EmptyState, Field, Input, Select } from "@/components/ui";

export const metadata: Metadata = { title: "Payments" };
export const dynamic = "force-dynamic";

const DATE = { test: isRealDate };

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; mode?: string; after?: string }> }) {
  const user = await requirePath("/fees");
  const sp = await searchParams;
  const today = todayIST();
  const from = sp.from && DATE.test(sp.from) ? sp.from : addDays(today, -30);
  const to = sp.to && DATE.test(sp.to) ? sp.to : today;
  const mode = (["cash", "upi", "bank", "cheque"] as const).find((m) => m === sp.mode) as PaymentMode | undefined;
  const scope = scopeOf(user);
  const db = await getDb();
  // Receipt count and net total cover every page of the filter; the list below is one page.
  const [{ rows, next }, sum] = await Promise.all([pagePayments(db, scope, { from, to, mode, cursor: sp.after }), paymentsSummary(db, scope, { from, to, mode })]);
  const total = sum.netPaise;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h1 className="t-page">Payments</h1>
        <p className="tabular text-sm text-muted">
          {sum.count} receipts &middot; <strong className="font-display text-xl text-foreground">{formatINR(total)}</strong> net
        </p>
      </div>
      <form className="mb-4 grid grid-cols-2 items-end gap-2 rounded-2xl border border-line bg-surface p-3 sm:flex sm:flex-wrap sm:gap-3 sm:p-4">
        <Field label="From">
          <Input type="date" name="from" defaultValue={from} max={today} />
        </Field>
        <Field label="To">
          <Input type="date" name="to" defaultValue={to} max={today} />
        </Field>
        <Field label="Mode">
          <Select name="mode" defaultValue={mode ?? ""}>
            <option value="">All modes</option>
            <option value="cash">Cash</option>
            <option value="upi">UPI</option>
            <option value="bank">Bank</option>
            <option value="cheque">Cheque</option>
          </Select>
        </Field>
        <Button type="submit" variant="secondary">
          Apply
        </Button>
      </form>
      {!rows.length ? (
        <EmptyState title="No payments in this period" />
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {rows.map((p) => (
            <Link key={p.id} href={`/receipts/${p.id}`} prefetch={false} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-background/60 sm:px-5">
              <span className="tabular w-24 shrink-0 text-xs font-bold text-muted">{p.receiptLabel}</span>
              <div className="min-w-0 flex-1 basis-40">
                <p className="wrap-anywhere text-sm font-bold">{p.studentName}</p>
                <p className="wrap-anywhere text-xs text-muted">
                  {p.batchName} &middot; {formatDate(p.receivedOn)}
                </p>
              </div>
              {p.refundedPaise > 0 && <Badge tone="warn">Refunded {formatINR(p.refundedPaise)}</Badge>}
              <Badge className="uppercase">{p.mode}</Badge>
              <span className="tabular ml-auto text-right font-bold sm:w-28">{formatINR(p.amountPaise)}</span>
            </Link>
          ))}
        </Card>
      )}
      <Pager path="/fees/payments" params={{ from: sp.from && DATE.test(sp.from) ? sp.from : undefined, to: sp.to && DATE.test(sp.to) ? sp.to : undefined, mode }} after={sp.after} next={next} />
    </>
  );
}
