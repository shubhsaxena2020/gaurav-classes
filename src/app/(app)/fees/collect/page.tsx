import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Search } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { formatDate, formatINR, todayIST } from "@/lib/money";
import { getBranch } from "@/server/branches";
import { getLedger, searchFeeEnrolments } from "@/server/fees";
import { narrow } from "@/server/scope";
import { CollectForm } from "@/components/fees-forms";
import { Badge, Button, Card, EmptyState, Input, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Collect fee" };
export const dynamic = "force-dynamic";

const TONE = { paid: "ok", partial: "warn", due: "neutral", overdue: "bad" } as const;

export default async function CollectPage({ searchParams }: { searchParams: Promise<{ q?: string; enrolment?: string }> }) {
  const user = await requirePath("/fees");
  const { q = "", enrolment } = await searchParams;
  const full = scopeOf(user);
  const scope = narrow(full, await selectedBranchId());
  const db = await getDb();
  const today = todayIST();

  if (enrolment) {
    const l = await getLedger(db, full, enrolment, today);
    if (!l) notFound();
    const branch = await getBranch(db, full, l.branchId);
    const open = l.instalments.find((i) => i.status !== "paid");
    const nextDue = open ? open.amountPaise - open.paidPaise : l.balancePaise;
    const blocked = l.status !== "active" ? "This enrolment is not active." : l.totalFeePaise <= 0 ? "No fee has been assigned to this enrolment yet." : l.balancePaise <= 0 ? "Fully paid. Nothing is due." : "";
    return (
      <>
        <PageHeader title="Collect fee" subtitle={`${l.studentName} · ${l.batchName} · ${l.branchName}`} actions={<LinkButton href={`/fees/ledger/${l.enrolmentId}`} variant="secondary">View ledger</LinkButton>} />
        <div className="grid gap-6 lg:grid-cols-5">
          <Card className="p-5 sm:p-6 lg:col-span-3">
            {blocked ? (
              <div>
                <p className="rounded-lg bg-accent-tint px-3 py-2 text-sm font-semibold text-warn">{blocked}</p>
                <LinkButton href={`/fees/ledger/${l.enrolmentId}`} variant="secondary" className="mt-4">
                  Open ledger
                </LinkButton>
              </div>
            ) : (
              <CollectForm
                formToken={crypto.randomUUID()}
                enrolmentId={l.enrolmentId}
                balancePaise={l.balancePaise}
                nextDuePaise={Math.min(nextDue, l.balancePaise)}
                today={today}
                upi={branch?.upiVpa ? { vpa: branch.upiVpa, name: branch.upiName || branch.name } : null}
                noteForUpi={`Fee ${l.enrolmentId.slice(0, 6).toUpperCase()}`}
              />
            )}
          </Card>
          <div className="space-y-4 lg:col-span-2">
            <Card className="p-5">
              <p className="text-xs font-bold uppercase tracking-wide text-muted">Balance due</p>
              <p className="tabular mt-1 text-4xl font-extrabold tracking-tight">{formatINR(l.balancePaise)}</p>
              <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-muted">Total fee</dt>
                  <dd className="tabular font-bold">{formatINR(l.totalFeePaise)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Paid so far</dt>
                  <dd className="tabular font-bold">{formatINR(l.netPaidPaise)}</dd>
                </div>
              </dl>
            </Card>
            {l.instalments.length > 0 && (
              <Card className="divide-y divide-line">
                <p className="px-5 py-3 text-xs font-bold uppercase tracking-wide text-muted">Instalments</p>
                {l.instalments.map((i) => (
                  <div key={i.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                    <span className="tabular w-6 text-xs font-bold text-muted">#{i.seq}</span>
                    <span className="flex-1">{formatDate(i.dueOn)}</span>
                    <span className="tabular font-semibold">{formatINR(i.amountPaise)}</span>
                    <Badge tone={TONE[i.status]}>{i.status}</Badge>
                  </div>
                ))}
              </Card>
            )}
          </div>
        </div>
      </>
    );
  }

  const results = q ? await searchFeeEnrolments(db, scope, q) : [];
  return (
    <>
      <PageHeader title="Collect fee" subtitle="Find the student, enter the amount, choose cash or UPI, done." />
      <form className="mb-6 flex gap-2" role="search">
        <div className="relative min-w-0 flex-1 sm:max-w-xl">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted" aria-hidden />
          <Input name="q" defaultValue={q} autoFocus placeholder="Student name or phone" aria-label="Student name or phone" className="h-14 pl-12 text-base" autoComplete="off" />
        </div>
        <Button type="submit" size="lg" className="h-14 px-6">
          Find
        </Button>
      </form>
      {!q ? (
        <EmptyState title="Start typing a name or phone number" body="Results show what each student owes, so you can collect in two taps." />
      ) : !results.length ? (
        <EmptyState title="No active enrolment matches that" body="Check the spelling, or find the student under Students first." />
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {results.map((r) => (
            <Link key={r.enrolmentId} href={`/fees/collect?enrolment=${r.enrolmentId}`} prefetch={false} className="flex items-center gap-4 px-4 py-4 hover:bg-background/60 sm:px-5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-bold">{r.studentName}</p>
                <p className="tabular truncate text-xs text-muted">
                  {r.batchName} &middot; {r.branchName} &middot; {r.studentPhone}
                </p>
              </div>
              <div className="text-right">
                {r.totalFeePaise <= 0 ? (
                  <Badge tone="warn">No fee set</Badge>
                ) : r.balancePaise <= 0 ? (
                  <Badge tone="ok">Paid</Badge>
                ) : (
                  <>
                    <p className="tabular text-base font-extrabold">{formatINR(r.balancePaise)}</p>
                    <p className="text-xs text-muted">due</p>
                  </>
                )}
              </div>
            </Link>
          ))}
        </Card>
      )}
    </>
  );
}
