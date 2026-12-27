import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { CheckCircle2, MessageCircle } from "lucide-react";
import QRCode from "qrcode";
import { getDb } from "@/db";
import { branchId as examBranchId } from "@/db/exam-config";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDate, formatINR, upiLink } from "@/lib/money";
import { getReceipt } from "@/server/fees";
import { PrintButton } from "@/components/fees-nav";
import { LinkButton } from "@/components/ui";

export const metadata: Metadata = { title: "Receipt" };
export const dynamic = "force-dynamic";

const MODE = { cash: "Cash", upi: "UPI", bank: "Bank transfer", cheque: "Cheque" } as const;

export default async function ReceiptPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ new?: string; again?: string }> }) {
  const user = await requirePath("/receipts");
  const { id } = await params;
  const { new: isNew, again } = await searchParams;
  const r = await getReceipt(await getDb(), scopeOf(user), id);
  if (!r) notFound();
  const sample = r.branchId === examBranchId || r.branch.upiVpa.endsWith("@invalid");
  const payLink = r.branch.upiVpa && r.balanceAfterPaise > 0 ? upiLink({ vpa: r.branch.upiVpa, payeeName: r.branch.upiName || r.branch.name, amountPaise: r.balanceAfterPaise, note: `Fee ${r.receiptLabel}` }) : null;
  const qr = payLink ? await QRCode.toString(payLink, { type: "svg", margin: 1, width: 120, errorCorrectionLevel: "M" }) : "";
  const net = r.baseFeePaise - r.discountPaise;
  const share = `${sample ? "Sample receipt" : "Receipt"} ${r.receiptLabel} from Gaurav Classes${sample ? "" : ` (${r.branch.name})`}: ${formatINR(r.amountPaise)} received on ${formatDate(r.receivedOn)} for ${r.studentName}. Balance due: ${formatINR(r.balanceAfterPaise)}. Thank you.`;
  const phone = r.studentPhone;
  return (
    <>
      {isNew && (
        <div role="status" className="no-print mx-auto mb-5 flex max-w-2xl flex-wrap items-center gap-3 rounded-2xl border border-ok/30 bg-ok-tint px-5 py-4">
          <CheckCircle2 className="size-6 text-ok" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-extrabold text-ok">{again ? "Already recorded" : "Payment recorded"}</p>
            <p className="text-sm text-foreground/80">
              {again ? `This form was already submitted, so no second payment was added. ` : ""}
              {formatINR(r.amountPaise)} received. Receipt {r.receiptLabel}.
            </p>
          </div>
          <LinkButton href="/fees/collect" variant="secondary">
            Collect another
          </LinkButton>
        </div>
      )}
      <div className="no-print mx-auto mb-4 flex max-w-2xl flex-wrap items-center gap-2">
        <PrintButton />
        <a href={`https://wa.me/91${phone}?text=${encodeURIComponent(share)}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line bg-surface px-4 text-sm font-semibold text-ok hover:bg-ok-tint">
          <MessageCircle className="size-4" aria-hidden /> Share on WhatsApp
        </a>
        <Link href={`/fees/ledger/${r.enrolmentId}`} prefetch={false} className="ml-auto text-sm font-semibold text-brand hover:underline">
          View ledger
        </Link>
      </div>

      <article className="print-sheet mx-auto max-w-2xl rounded-2xl border border-line bg-white p-4 text-[15px] wrap-anywhere text-foreground shadow-card sm:p-10" aria-label={`Receipt ${r.receiptLabel}`}>
        <header className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-brand pb-4">
          <div className="flex items-center gap-3">
            <div className="hidden size-12 place-items-center rounded-xl bg-brand sm:grid text-xl font-extrabold text-brand-fg" aria-hidden>
              G
            </div>
            <div className="leading-tight">
              <p className="text-lg font-extrabold tracking-tight">Gaurav Classes</p>
              <p className="text-sm font-semibold text-muted">{sample ? "Sample receipt · Do not pay" : `${r.branch.name} branch`}</p>
              {(sample || r.branch.address) && <p className="max-w-xs text-xs text-muted">{sample ? "Kanpur" : r.branch.address}</p>}
              {r.branch.phone && <p className="tabular text-xs text-muted">{r.branch.phone}</p>}
            </div>
          </div>
          <div className="ml-auto text-right">
            <h1 className="text-xs font-bold uppercase tracking-wide text-muted">Fee receipt</h1>
            <p className="tabular font-display text-xl font-bold sm:text-2xl">{r.receiptLabel}</p>
            <p className="text-sm text-muted">{formatDate(r.receivedOn)}</p>
          </div>
        </header>

        <section className="mt-4 grid grid-cols-2 gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-muted">Received from</p>
            <p className="mt-0.5 text-base font-bold">{r.studentName}</p>
            {r.guardianName && <p className="text-sm text-muted">C/o {r.guardianName}</p>}
            <p className="tabular text-sm text-muted">{r.studentPhone}</p>
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-muted">Course</p>
            <p className="mt-0.5 text-base font-bold">{r.batchName}</p>
            <p className="text-sm text-muted">{r.programmeName}{r.className && r.className !== r.programmeName ? ` · ${r.className}` : ""}</p>
          </div>
        </section>

        <table className="mt-6 w-full text-sm">
          <tbody className="divide-y divide-line">
            <tr>
              <td className="py-2 text-muted">Course fee</td>
              <td className="tabular py-2 text-right">{formatINR(r.baseFeePaise)}</td>
            </tr>
            {r.discountPaise > 0 && (
              <tr>
                <td className="py-2 text-muted">Discount</td>
                <td className="tabular py-2 text-right">- {formatINR(r.discountPaise)}</td>
              </tr>
            )}
            {r.gstPercent > 0 && (
              <tr>
                <td className="py-2 text-muted">
                  GST @ {r.gstPercent}% on {formatINR(net)}
                </td>
                <td className="tabular py-2 text-right">{formatINR(r.gstPaise)}</td>
              </tr>
            )}
            <tr>
              <td className="py-2 font-semibold">Total payable</td>
              <td className="tabular py-2 text-right font-semibold">{formatINR(r.totalFeePaise)}</td>
            </tr>
            <tr>
              <td className="py-2 text-muted">Paid before this receipt</td>
              <td className="tabular py-2 text-right">{formatINR(r.paidToDatePaise - r.amountPaise)}</td>
            </tr>
          </tbody>
        </table>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface-2 px-4 py-3 text-foreground">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-muted">Amount received</p>
            <p className="text-sm text-muted">
              {MODE[r.mode]}
              {r.reference ? ` · Ref ${r.reference}` : ""}
            </p>
          </div>
          <p className="tabular text-3xl font-extrabold">{formatINR(r.amountPaise)}</p>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <div>
          <dl className="space-y-1 text-sm">
            <div className="flex gap-6">
              <dt className="w-32 text-muted">Paid to date</dt>
              <dd className="tabular font-bold">{formatINR(r.paidToDatePaise)}</dd>
            </div>
            <div className="flex gap-6">
              <dt className="w-32 text-muted">Balance due</dt>
              <dd className="tabular font-extrabold">{formatINR(r.balanceAfterPaise)}</dd>
            </div>
            {r.refunds.map((f, i) => (
              <div key={i} className="flex gap-6 text-warn">
                <dt className="w-32">Refunded {formatDate(f.refundedOn)}</dt>
                <dd className="tabular font-bold">{formatINR(f.amountPaise)}</dd>
              </div>
            ))}
          </dl>
            {r.note && <p className="pt-1 text-xs text-muted">Note: {r.note}</p>}
          </div>
          {qr && (
            <div className="text-center">
              <div className="inline-block rounded-lg border border-line p-1" role="img" aria-label="UPI QR code to pay the balance" dangerouslySetInnerHTML={{ __html: qr }} />
              <p className="mt-1 text-xs text-muted">{sample ? "Sample UPI code · Do not pay" : "Scan to pay the balance by UPI"}</p>
            </div>
          )}
        </div>

        <footer className="mt-8 flex flex-wrap items-end justify-between gap-3 border-t border-line pt-4 text-xs text-muted">
          <p className="flex-1 basis-60">Received by {r.receivedByName || "the front desk"}. Refunds are subject to centre policy.</p>
          <p className="ml-auto shrink-0 font-semibold">Authorised signatory</p>
        </footer>
      </article>
    </>
  );
}
