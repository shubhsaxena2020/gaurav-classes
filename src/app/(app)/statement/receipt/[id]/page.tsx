import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PrintButton } from "@/components/fees-nav";
import Link from "@/components/ui/link";
import { formatDate, formatINR } from "@/lib/money";
import { requireViewer } from "@/lib/viewer";
import { familyReceipt } from "@/server/ledger";

export const metadata: Metadata = { title: "Receipt" };
export const dynamic = "force-dynamic";

const MODE = { cash: "Cash", upi: "UPI", bank: "Bank transfer", cheque: "Cheque" } as const;

/** A printable receipt for a family login. Only a payment of this very student opens; anything else is a 404. */
export default async function FamilyReceiptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, db, family } = await requireViewer("/statement");
  if (!family) redirect(`/receipts/${id}`);
  if (!family.ctx) notFound();
  const r = await familyReceipt(db, family.ctx, user.id, id);
  if (!r) notFound();
  return (
    <>
      <div className="no-print mx-auto mb-4 flex max-w-2xl items-center gap-2">
        <PrintButton />
        <Link href="/statement" className="ml-auto text-sm font-semibold text-brand hover:underline">Back to statement</Link>
      </div>
      <article className="print-sheet mx-auto max-w-2xl rounded-2xl border border-line bg-white p-6 text-[15px] text-foreground shadow-card sm:p-10" aria-label={`Receipt ${r.receiptLabel}`} data-testid="family-receipt">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-ink pb-5">
          <div>
            <p className="text-lg font-extrabold">Gaurav Classes</p>
            <p className="text-sm font-semibold text-muted">{r.branch.name} branch</p>
            {r.branch.address && <p className="max-w-xs text-xs text-muted">{r.branch.address}</p>}
          </div>
          <div className="text-right">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted">{user.email?.endsWith("@demo.gauravclasses.test") && "Sample · "}Fee receipt</p>
            <p className="tabular text-2xl font-extrabold">{r.receiptLabel}</p>
            <p className="text-sm text-muted">{formatDate(r.receivedOn)}</p>
          </div>
        </header>
        <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-xs font-bold uppercase text-muted">Received from</dt><dd className="font-bold">{r.studentName}</dd></div>
          <div><dt className="text-xs font-bold uppercase text-muted">Course</dt><dd>{r.programmeName} · {r.batchName}</dd></div>
          <div><dt className="text-xs font-bold uppercase text-muted">Mode</dt><dd>{MODE[r.mode]}{r.reference ? ` · ${r.reference}` : ""}</dd></div>
          <div><dt className="text-xs font-bold uppercase text-muted">Course fee</dt><dd className="tabular">{formatINR(r.totalFeePaise)}</dd></div>
        </dl>
        <p className="mt-6 rounded-xl bg-surface-2 p-4 text-center"><span className="text-xs font-bold uppercase text-muted">Amount received</span><br /><span className="tabular text-3xl font-extrabold">{formatINR(r.amountPaise)}</span></p>
        <p className="tabular mt-4 text-sm text-muted">Paid to date {formatINR(r.paidToDatePaise)} · Balance after this receipt {formatINR(r.balanceAfterPaise)}</p>
        {r.refunds.length > 0 && <p className="mt-2 text-sm text-bad">Refunded: {r.refunds.map((x) => `${formatINR(x.amountPaise)} on ${formatDate(x.refundedOn)}`).join(", ")}</p>}
        <p className="mt-8 text-xs text-muted">This is a computer-generated receipt.</p>
      </article>
    </>
  );
}
