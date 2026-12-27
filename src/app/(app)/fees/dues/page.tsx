import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { MessageCircle, Search } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDate, formatINR, todayIST } from "@/lib/money";
import { duesLabel, duesSummary, pageDues } from "@/server/fees";
import { Pager } from "@/components/pager";
import { Badge, Button, Card, EmptyState, Input, LinkButton } from "@/components/ui";

export const metadata: Metadata = { title: "Dues" };
export const dynamic = "force-dynamic";

function reminder(name: string, batch: string, amountPaise: number) {
  return `Namaste, this is a gentle reminder from Gaurav Classes. The fee of ${formatINR(amountPaise)} for ${name} (${batch}) is pending. Please pay at the centre or by UPI. Thank you.`;
}

export default async function DuesPage({ searchParams }: { searchParams: Promise<{ q?: string; overdue?: string; after?: string }> }) {
  const user = await requirePath("/fees");
  const { q = "", overdue, after } = await searchParams;
  const scope = scopeOf(user);
  const db = await getDb();
  const filter = { q, onlyOverdue: overdue === "1", today: todayIST() };
  // The totals cover every page of the filter; the list below is one page.
  const [{ rows, next }, sum] = await Promise.all([pageDues(db, scope, { ...filter, cursor: after }), duesSummary(db, scope, filter)]);
  const total = sum.balancePaise;
  const over = sum.overduePaise;
  return (
    <>
      <h1 className="t-page mb-4">Fee dues <span className="ml-2 text-sm font-normal text-muted">{formatDate(filter.today)}</span></h1>
      <div className="mb-4 grid grid-cols-2 gap-3 sm:max-w-xl">
        <Card className="p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">Outstanding</p>
          <p className="tabular mt-1 text-2xl font-extrabold" data-testid="dues-total">
            {formatINR(total)}
          </p>
          <p className="text-xs text-muted">{duesLabel(sum.studentCount, sum.count)}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">Overdue</p>
          <p className="tabular mt-1 text-2xl font-extrabold text-bad">{formatINR(over)}</p>
          <p className="text-xs text-muted">{duesLabel(sum.overdueStudentCount, sum.overdueCount)}</p>
        </Card>
      </div>
      <form className="mb-4 flex flex-wrap gap-2" role="search">
        <div className="relative min-w-44 flex-1 sm:max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input name="q" defaultValue={q} placeholder="Search name or phone" aria-label="Search dues" className="h-11 pl-9" />
        </div>
        {overdue === "1" && <input type="hidden" name="overdue" value="1" />}
        <Button type="submit" variant="secondary" className="h-11">
          Search
        </Button>
        <LinkButton href={overdue === "1" ? "/fees/dues" : "/fees/dues?overdue=1"} variant={overdue === "1" ? "primary" : "ghost"} className="h-11">
          Overdue only
        </LinkButton>
      </form>
      {!rows.length ? (
        <EmptyState title="Nothing due" body="Every enrolled student is paid up for this view." />
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {rows.map((r) => {
            const wa = (r.guardianPhone || r.studentPhone) && `https://wa.me/91${r.guardianPhone || r.studentPhone}?text=${encodeURIComponent(reminder(r.studentName, r.batchName, r.overduePaise || r.balancePaise))}`;
            return (
              <div key={r.enrolmentId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5">
                <div className="min-w-0 flex-1 basis-48">
                  <Link href={`/fees/ledger/${r.enrolmentId}`} prefetch={false} className="block wrap-anywhere font-bold hover:text-brand">
                    {r.studentName}
                  </Link>
                  <p className="tabular wrap-anywhere text-xs text-muted">
                    {r.batchName}
                  </p>
                </div>
                <div className="ml-auto text-right">
                  <p className="tabular font-extrabold">{formatINR(r.balancePaise)}</p>
                  {r.overduePaise > 0 ? (
                    <p className="text-xs font-semibold text-bad">
                      {formatINR(r.overduePaise)} overdue &middot; {r.daysOverdue} {r.daysOverdue === 1 ? "day" : "days"}
                    </p>
                  ) : (
                    <p className="text-xs text-muted">{r.nextDueOn ? `next ${formatDate(r.nextDueOn)}` : "not yet due"}</p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {r.overduePaise > 0 && <Badge tone="bad">Overdue</Badge>}
                  {wa && (
                    <a href={wa} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp reminder for ${r.studentName}`} className="grid size-9 place-items-center rounded-lg border border-line text-ok hover:bg-ok-tint">
                      <MessageCircle className="size-4" aria-hidden />
                    </a>
                  )}
                  <LinkButton href={`/fees/collect?enrolment=${r.enrolmentId}`} size="sm">
                    Collect
                  </LinkButton>
                </div>
              </div>
            );
          })}
        </Card>
      )}
      <Pager path="/fees/dues" params={{ q: q || undefined, overdue: overdue === "1" ? "1" : undefined }} after={after} next={next} />
    </>
  );
}
