import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { AlertTriangle, CalendarDays, IndianRupee, Search, Wallet } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { feeSummary, listPayments, totalDues } from "@/server/fees";
import { narrow } from "@/server/scope";
import { Badge, Button, Card, Input, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Fees" };
export const dynamic = "force-dynamic";

function Stat({ icon: Icon, label, value, hint, tone, href }: { icon: typeof Wallet; label: string; value: string; hint: string; tone: string; href?: string }) {
  const body = (
    <Card className="h-full p-5 transition-shadow hover:shadow-md">
      <div className="flex items-start justify-between">
        <p className="text-sm font-semibold text-muted">{label}</p>
        <span className={`grid size-9 place-items-center rounded-xl ${tone}`}>
          <Icon className="size-[18px]" aria-hidden />
        </span>
      </div>
      <p className="tabular mt-3 text-3xl font-extrabold tracking-tight">{value}</p>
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
  const scope = narrow(scopeOf(user), await selectedBranchId());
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
      <PageHeader title="Fees" subtitle="Record what comes in, chase what is due, close the day." />
      <form action="/fees/collect" className="mb-6 flex gap-2" role="search">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted" aria-hidden />
          <Input name="q" placeholder="Find a student by name or phone to collect a fee" aria-label="Find a student to collect a fee" className="h-14 pl-12 text-base" autoComplete="off" />
        </div>
        <Button type="submit" size="lg" className="h-14 px-6">
          Collect
        </Button>
      </form>
      <section aria-label="Key numbers" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat icon={IndianRupee} label="Collected today" value={formatINR(day.collectedPaise)} hint={`${day.paymentCount} receipt${day.paymentCount === 1 ? "" : "s"}`} tone="bg-ok-tint text-ok" href="/fees/payments" />
        <Stat icon={CalendarDays} label="This month" value={formatINR(month.collectedPaise)} hint={`${month.paymentCount} receipts, ${formatINR(month.refundedPaise)} refunded`} tone="bg-brand-tint text-brand" href="/fees/payments" />
        <Stat icon={Wallet} label="Outstanding" value={formatINR(dues.balancePaise)} hint={`${dues.count} students with a balance`} tone="bg-accent-tint text-warn" href="/fees/dues" />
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
              <Link href={`/receipts/${p.id}`} prefetch={false} className="flex items-center gap-3 px-5 py-3 hover:bg-background/60">
                <span className="tabular w-24 shrink-0 text-xs font-bold text-muted">{p.receiptLabel}</span>
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">{p.studentName}</span>
                <Badge className="uppercase">{p.mode}</Badge>
                <span className="tabular w-24 text-right text-sm font-extrabold">{formatINR(p.amountPaise)}</span>
              </Link>
            </li>
          ))}
          {!recent.length && <li className="px-5 py-8 text-center text-sm text-muted">No payments in the last 7 days.</li>}
        </ul>
      </Card>
    </>
  );
}
