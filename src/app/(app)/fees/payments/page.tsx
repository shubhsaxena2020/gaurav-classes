import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { addDays, formatDate, formatINR, todayIST, isRealDate } from "@/lib/money";
import { pagePayments, paymentsSummary, type PaymentMode } from "@/server/fees";
import { narrow } from "@/server/scope";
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
  const scope = narrow(scopeOf(user), await selectedBranchId());
  const db = await getDb();
  // Receipt count and net total cover every page of the filter; the list below is one page.
  const [{ rows, next }, sum] = await Promise.all([pagePayments(db, scope, { from, to, mode, cursor: sp.after }), paymentsSummary(db, scope, { from, to, mode })]);
  const total = sum.netPaise;
  return (
    <>
      <form className="mb-4 flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface p-4">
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
        <p className="tabular ml-auto text-sm text-muted">
          {sum.count} receipts &middot; <span className="font-extrabold text-foreground">{formatINR(total)}</span> net
        </p>
      </form>
      {!rows.length ? (
        <EmptyState title="No payments in this period" />
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {rows.map((p) => (
            <Link key={p.id} href={`/receipts/${p.id}`} prefetch={false} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 hover:bg-background/60 sm:px-5">
              <span className="tabular w-24 shrink-0 text-xs font-bold text-muted">{p.receiptLabel}</span>
              <div className="min-w-0 flex-1 basis-40">
                <p className="truncate text-sm font-bold">{p.studentName}</p>
                <p className="truncate text-xs text-muted">
                  {p.batchName} &middot; {formatDate(p.receivedOn)} &middot; {p.branchName}
                </p>
              </div>
              {p.refundedPaise > 0 && <Badge tone="warn">Refunded {formatINR(p.refundedPaise)}</Badge>}
              <Badge className="uppercase">{p.mode}</Badge>
              <span className="tabular w-24 text-right text-sm font-extrabold">{formatINR(p.amountPaise)}</span>
            </Link>
          ))}
        </Card>
      )}
      <Pager path="/fees/payments" params={{ from: sp.from && DATE.test(sp.from) ? sp.from : undefined, to: sp.to && DATE.test(sp.to) ? sp.to : undefined, mode }} after={sp.after} next={next} />
    </>
  );
}
