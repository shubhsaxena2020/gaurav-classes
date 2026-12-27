import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { formatDate, formatINR, paiseToInput, todayIST } from "@/lib/money";
import { getLedger, listFeePlans } from "@/server/fees";
import { AssignFeeForm, RefundForm } from "@/components/fees-forms";
import { Badge, Card, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Fee ledger" };
export const dynamic = "force-dynamic";

const TONE = { paid: "ok", partial: "warn", due: "neutral", overdue: "bad" } as const;

export default async function LedgerPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/fees");
  const { id } = await params;
  const scope = scopeOf(user);
  const db = await getDb();
  const l = await getLedger(db, scope, id, todayIST());
  if (!l) notFound();
  const plans = (await listFeePlans(db, scope, { branchId: l.branchId })).filter((p) => p.active || p.id === l.feePlanId);
  const canFee = can(user.role, "fees.manage") && l.payments.length === 0;
  const canRefund = can(user.role, "fees.refund");
  return (
    <>
      <PageHeader
        title={l.studentName}
        subtitle={`${l.batchName} · ${l.programmeName}`}
        actions={
          <>
            <LinkButton href={`/students/${l.studentId}`} variant="secondary">
              Student
            </LinkButton>
            {l.status === "active" && l.balancePaise > 0 && <LinkButton href={`/fees/collect?enrolment=${l.enrolmentId}`}>Collect fee</LinkButton>}
          </>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["Total fee", formatINR(l.totalFeePaise), l.gstPaise > 0 ? `incl. GST ${formatINR(l.gstPaise)}` : l.discountPaise > 0 ? `after ${formatINR(l.discountPaise)} discount` : ""],
          ["Paid", formatINR(l.paidPaise), `${l.payments.length} receipt${l.payments.length === 1 ? "" : "s"}`],
          ["Refunded", formatINR(l.refundedPaise), ""],
          ["Balance due", formatINR(l.balancePaise), l.status !== "active" ? `Enrolment ${l.status}` : ""],
        ].map(([label, value, hint]) => (
          <Card key={label} className="p-5">
            <p className="text-xs font-bold uppercase tracking-wide text-muted">{label}</p>
            <p className="tabular mt-1 text-2xl font-extrabold">{value}</p>
            {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
          </Card>
        ))}
      </div>

      {l.discountPaise > 0 && <p className="mt-3 text-sm text-muted">Discount of {formatINR(l.discountPaise)}: {l.discountReason}.</p>}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card className="divide-y divide-line">
          <h2 className="px-5 py-4 text-base font-bold">Instalments</h2>
          {l.instalments.map((i) => (
            <div key={i.id} className="flex items-center gap-3 px-5 py-3 text-sm">
              <span className="tabular w-6 text-xs font-bold text-muted">#{i.seq}</span>
              <span className="flex-1 font-semibold">{formatDate(i.dueOn)}</span>
              <span className="tabular text-muted">
                {formatINR(i.paidPaise)} of {formatINR(i.amountPaise)}
              </span>
              <Badge tone={TONE[i.status]}>{i.status === "due" && i.dueOn > todayIST() ? "upcoming" : i.status}</Badge>
            </div>
          ))}
          {!l.instalments.length && <p className="px-5 py-6 text-sm text-muted">No fee has been assigned yet.</p>}
        </Card>

        <Card className="divide-y divide-line">
          <h2 className="px-5 py-4 text-base font-bold">Payments</h2>
          {l.payments.map((p) => (
            <div key={p.id} className="px-5 py-3">
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <Link href={`/receipts/${p.id}`} prefetch={false} className="tabular inline-flex min-h-[24px] items-center font-bold text-brand hover:underline">
                  {p.receiptLabel}
                </Link>
                <span className="flex-1 text-muted">{formatDate(p.receivedOn)}</span>
                <Badge className="uppercase">{p.mode}</Badge>
                <span className="tabular font-extrabold">{formatINR(p.amountPaise)}</span>
              </div>
              {p.refundedPaise > 0 && <p className="mt-1 text-xs font-semibold text-warn">Refunded {formatINR(p.refundedPaise)}</p>}
              {canRefund && <RefundForm paymentId={p.id} maxPaise={p.amountPaise - p.refundedPaise} defaultMode={p.mode} allowDrop={l.status === "active"} />}
            </div>
          ))}
          {!l.payments.length && <p className="px-5 py-6 text-sm text-muted">No payments yet.</p>}
        </Card>
      </div>

      {l.refunds.length > 0 && (
        <Card className="mt-6 divide-y divide-line">
          <h2 className="px-5 py-4 text-base font-bold">Refunds</h2>
          {l.refunds.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
              <span className="flex-1">
                {formatDate(r.refundedOn)} &middot; {r.reason}
              </span>
              <span className="text-xs text-muted">{r.refundedByName}</span>
              <span className="tabular font-extrabold text-bad">- {formatINR(r.amountPaise)}</span>
            </div>
          ))}
        </Card>
      )}

      {canFee && (
        <Card className="mt-6 p-5">
          <h2 className="mb-1 text-base font-bold">{l.feePlanId ? "Change the fee" : "Assign a fee plan"}</h2>
          <p className="mb-4 text-sm text-muted">Possible only until the first payment is recorded.</p>
          <AssignFeeForm enrolmentId={l.enrolmentId} plans={plans.map((p) => ({ id: p.id, label: `${p.name} (${formatINR(p.totalPaise)})` }))} current={{ feePlanId: l.feePlanId, discountRupees: l.discountPaise ? paiseToInput(l.discountPaise) : "", discountReason: l.discountReason }} />
        </Card>
      )}
    </>
  );
}
