import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { AlertTriangle, CalendarDays, IndianRupee, Search, Wallet } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { addDays, formatDate, formatINR, todayIST } from "@/lib/money";
import { duesLabel, feeSummary, listPayments, totalDues } from "@/server/fees";
import { Badge, Button, Card, Input, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Fees" };
export const dynamic = "force-dynamic";

function Stat({ icon: Icon, label, value, hint, tone, href }: { icon: typeof Wallet; label: string; value: string; hint: string; tone: string; href?: string }) {
  const body = (
    <Card className="h-full p-3.5 sm:p-5 hover:border-brand/40">
      <div className="flex items-start justify-between">
        <p className="text-sm font-semibold text-muted">{label}</p>
        <span className={`hidden size-9 place-items-center sm:grid rounded-xl ${tone}`}>
          <Icon className="size-[18px]" aria-hidden />
        </span>
      </div>
      <p className="tabular mt-2 font-display text-[clamp(1.25rem,6vw,1.55rem)] font-bold tracking-tight sm:text-3xl">{value}</p>
      <p className="mt-1 text-xs text-muted">{hint}</p>
    </Card>
  );
  return href ? (
    <Link href={href} prefetch={false}>
      {body}
    </Link>
  ) : (
    body
  );
}

export default async function FeesHome() {
  const user = await requirePath("/fees");
  const scope = scopeOf(user);
  const db = await getDb();
  const today = todayIST();
  const monthStart = `${today.slice(0, 8)}01`;
  const [day, month, dues, recent] = await Promise.all([
    feeSummary(db, scope, { from: today, to: today }),
    feeSummary(db, scope, { from: monthStart, to: today }),
    totalDues(db, scope),
    listPayments(db, scope, { from: addDays(today, -7), limit: 6 }),
  ]);
  return (
    <>
      <PageHeader title="Fees" subtitle={formatDate(today)} />
      <form action="/fees/collect" className="mb-6 flex gap-2" role="search">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted" aria-hidden />
          <Input name="q" placeholder="Student name or phone" aria-label="Find a student to collect a fee" className="h-12 pl-11 text-sm sm:h-14 sm:text-base" autoComplete="off" />
        </div>
        <Button type="submit" size="lg" className="h-12 px-4 sm:h-14 sm:px-6">
          Collect
        </Button>
      </form>
      <section aria-label="Key numbers" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat icon={IndianRupee} label="Collected today" value={formatINR(day.collectedPaise)} hint={`${day.paymentCount} receipt${day.paymentCount === 1 ? "" : "s"}`} tone="bg-ok-tint text-ok" href="/fees/payments" />
        <Stat icon={CalendarDays} label="This month" value={formatINR(month.collectedPaise)} hint={`${month.paymentCount} receipts, ${formatINR(month.refundedPaise)} refunded`} tone="bg-brand-tint text-brand" href="/fees/payments" />
        <Stat icon={Wallet} label="Outstanding" value={formatINR(dues.balancePaise)} hint={duesLabel(dues.studentCount, dues.count)} tone="bg-warn-tint text-warn" href="/fees/dues" />
        <Stat icon={AlertTriangle} label="Overdue" value={formatINR(dues.overduePaise)} hint="Past the instalment due date" tone="bg-bad-tint text-bad" href="/fees/dues?overdue=1" />
      </section>

      <Card className="mt-6">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-base font-bold">Latest receipts</h2>
          <Link href="/fees/payments" className="text-sm font-semibold text-brand hover:underline">
            All payments
          </Link>
        </div>
        <ul className="divide-y divide-line">
          {recent.map((p) => (
            <li key={p.id}>
              <Link href={`/receipts/${p.id}`} prefetch={false} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-background/60 sm:flex sm:px-5">
                <span className="tabular row-start-2 text-xs text-muted sm:w-24">{p.receiptLabel}</span>
                <span className="min-w-0 flex-1 wrap-anywhere text-sm font-semibold">{p.studentName}</span>
                <Badge className="col-start-2 row-start-2 justify-self-end uppercase">{p.mode}</Badge>
                <span className="tabular text-right font-bold sm:w-28">{formatINR(p.amountPaise)}</span>
              </Link>
            </li>
          ))}
          {!recent.length && <li className="px-5 py-8 text-center text-sm text-muted">No payments in the last 7 days.</li>}
        </ul>
      </Card>
    </>
  );
}
