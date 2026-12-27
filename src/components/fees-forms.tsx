"use client";
import { clientId } from "@/lib/client-id";

import { useActionState, useEffect, useMemo, useState } from "react";
import Link from "@/components/ui/link";
import QRCode from "qrcode";
import { assignFeeAction, closeCashAction, reopenCashAction, recordPaymentAction, refundAction, savePlanAction } from "@/actions/fees";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { formatINR, parseRupees, upiLink } from "@/lib/money";
import { REOPEN_REASONS } from "@/lib/cash-reasons";
import { cn } from "@/lib/utils";
import { Button, Card, Field, FormMessage, Input, Select, buttonClass, useResultToast } from "@/components/ui";

const init: ActionState = {};
type Mode = "cash" | "upi" | "bank" | "cheque";
const MODES: { id: Mode; label: string }[] = [
  { id: "cash", label: "Cash" },
  { id: "upi", label: "UPI" },
  { id: "bank", label: "Bank" },
  { id: "cheque", label: "Cheque" },
];

/** Scannable UPI QR drawn in the browser, so it follows the amount being typed. */
export function UpiQr({ vpa, name, amountPaise, note, size = 208 }: { vpa: string; name: string; amountPaise?: number; note?: string; size?: number }) {
  const link = useMemo(() => upiLink({ vpa, payeeName: name, amountPaise, note }), [vpa, name, amountPaise, note]);
  const [svg, setSvg] = useState("");
  useEffect(() => {
    let live = true;
    QRCode.toString(link, { type: "svg", margin: 1, width: size, errorCorrectionLevel: "M" }).then((s) => live && setSvg(s));
    return () => {
      live = false;
    };
  }, [link, size]);
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="rounded-xl border border-line bg-white p-2" style={{ width: size + 20, height: size + 20 }} aria-label={`UPI QR code for ${vpa}`} role="img" dangerouslySetInnerHTML={{ __html: svg }} />
      <p className="text-center text-xs text-muted">
        {vpa.endsWith("@invalid") ? "Sample QR · Do not pay" : "Pay to"} <span className="font-semibold text-foreground">{vpa}</span>
        {amountPaise ? <> &middot; {formatINR(amountPaise)}</> : null}
      </p>
      {!vpa.endsWith("@invalid") && <a href={link} className="text-xs font-semibold text-brand underline sm:hidden">
        Open in UPI app
      </a>}
    </div>
  );
}

export function CollectForm({
  enrolmentId,
  balancePaise,
  nextDuePaise,
  today,
  upi,
  noteForUpi,
  formToken,
}: {
  /** Minted by the server for this render; the same form posted twice (Back button, double tap) records one payment. */
  formToken: string;
  enrolmentId: string;
  balancePaise: number;
  nextDuePaise: number;
  today: string;
  upi: { vpa: string; name: string } | null;
  noteForUpi: string;
}) {
  const [state, action, pending] = useActionState(recordPaymentAction, init);
  const fe = state.fieldErrors ?? {};
  const [amount, setAmount] = useState(String(nextDuePaise / 100));
  const [mode, setMode] = useState<Mode>("cash");
  const paise = parseRupees(amount) ?? 0;
  const over = paise > balancePaise;
  const label = paise > 0 && !over ? `Record ${formatINR(paise)}` : "Record payment";
  return (
    <form {...keepForm(action)} className="space-y-4 sm:space-y-5">
      <input type="hidden" name="enrolmentId" value={enrolmentId} />
      <input type="hidden" name="formToken" value={formToken} />
      <FormMessage state={state} />
      {state.billId && <Link href={"/bills/" + state.billId}>Open bill</Link>}
      <div>
        <label htmlFor="amount" className="mb-1.5 block text-xs font-semibold text-foreground/80">
          Amount received (Rs)
        </label>
        <Input
          id="amount"
          name="amount"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          inputMode="decimal"
          autoComplete="off"
          autoFocus
          required
          aria-invalid={over || !!fe.amount}
          className={cn("h-14 text-2xl font-extrabold tabular", over && "border-bad focus:border-bad focus:ring-bad/10")}
        />
        <div className="mt-2 flex flex-wrap gap-2">
          {nextDuePaise > 0 && nextDuePaise !== balancePaise && (
            <button type="button" onClick={() => setAmount(String(nextDuePaise / 100))} className="rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-bold hover:border-brand hover:text-brand">
              Next due {formatINR(nextDuePaise)}
            </button>
          )}
          <button type="button" onClick={() => setAmount(String(balancePaise / 100))} className="rounded-full border border-line bg-surface px-3 py-1.5 text-xs font-bold hover:border-brand hover:text-brand">
            Full balance {formatINR(balancePaise)}
          </button>
        </div>
        {over && (
          <p role="alert" className="mt-2 text-sm font-semibold text-bad">
            That is more than the balance due ({formatINR(balancePaise)}).
          </p>
        )}
        {fe.amount && !over && <p className="mt-1 text-xs text-bad">{fe.amount}</p>}
      </div>

      <fieldset>
        <legend className="mb-1.5 text-xs font-semibold text-foreground/80">Received by</legend>
        <div className="grid grid-cols-4 gap-2">
          {MODES.map((m) => (
            <label
              key={m.id}
              className="flex h-12 cursor-pointer items-center justify-center rounded-xl border border-line bg-surface text-sm font-bold has-[:checked]:border-brand has-[:checked]:bg-brand-tint has-[:checked]:text-brand has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand"
            >
              <input type="radio" name="mode" value={m.id} checked={mode === m.id} onChange={() => setMode(m.id)} className="sr-only" />
              {m.label}
            </label>
          ))}
        </div>
      </fieldset>

      {mode !== "cash" && (
        <Field label={mode === "upi" ? "UTR / transaction id" : mode === "cheque" ? "Cheque number" : "Bank reference"} hint={mode === "upi" ? "Copy the reference number from the successful payment in your UPI app." : undefined} error={fe.reference}>
          <Input name="reference" maxLength={60} autoComplete="off" />
        </Field>
      )}

      {mode === "upi" && upi && (
        <div className="rounded-2xl border border-line bg-background p-4">
          <p className="mb-3 text-center text-sm font-semibold">{upi.vpa.endsWith("@invalid") ? "Sample payment" : "Ask the parent to scan this"}</p>
          <UpiQr vpa={upi.vpa} name={upi.name} amountPaise={paise > 0 && !over ? paise : undefined} note={noteForUpi} />
          <p className="mt-3 text-center text-xs text-muted">Record the payment only after the money shows in the UPI app or bank.</p>
        </div>
      )}
      {mode === "upi" && !upi && <p className="rounded-lg bg-warn-tint px-3 py-2 text-sm text-warn">The centre has no UPI address yet. Ask the owner to add it under Centre.</p>}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Received on" error={fe.receivedOn}>
          <Input name="receivedOn" type="date" defaultValue={today} max={today} required />
        </Field>
        <Field label="Note (optional)">
          <Input name="note" maxLength={200} autoComplete="off" />
        </Field>
      </div>

      <Button type="submit" size="lg" className="h-14 w-full text-base" disabled={pending || over || paise <= 0}>
        {pending ? "Saving..." : label}
      </Button>
    </form>
  );
}

export function RefundForm({ paymentId, maxPaise, defaultMode, allowDrop }: { paymentId: string; maxPaise: number; defaultMode: Mode; allowDrop: boolean }) {
  const [state, action, pending] = useActionState(refundAction, init);
  const [open, setOpen] = useState(false);
  // One token per rendered form: a retry of a lost response carries the same token and gets the first refund back. A new result gives the next refund a new token.
  const formToken = useMemo(() => clientId(), [state]); // eslint-disable-line react-hooks/exhaustive-deps
  if (maxPaise <= 0) return null;
  if (!open)
    return (
      <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Refund
      </Button>
    );
  return (
    <form {...keepForm(action)} className="mt-3 w-full space-y-3 rounded-xl border border-line bg-background p-4">
      <input type="hidden" name="paymentId" value={paymentId} />
      <input type="hidden" name="formToken" value={formToken} />
      <FormMessage state={state} />
      {state.billId && <Link href={"/bills/" + state.billId}>Open bill</Link>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={`Amount (max ${formatINR(maxPaise)})`} error={state.fieldErrors?.amount}>
          <Input name="amount" inputMode="decimal" defaultValue={String(maxPaise / 100)} required />
        </Field>
        <Field label="Paid back by">
          <Select name="mode" defaultValue={defaultMode}>
            {MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Reason">
          <Input name="reason" required minLength={3} maxLength={200} placeholder="e.g. Left the batch" />
        </Field>
      </div>
      {allowDrop && (
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" name="dropEnrolment" value="1" className="size-4 accent-[var(--brand)]" />
          Also mark the enrolment as dropped (remaining dues disappear)
        </label>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="danger" size="sm" loading={pending}>
          {pending ? "Saving..." : "Confirm refund"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function AssignFeeForm({ enrolmentId, plans, current }: { enrolmentId: string; plans: { id: string; label: string }[]; current: { feePlanId: string | null; discountRupees: string; discountReason: string } }) {
  const [state, action, pending] = useActionState(assignFeeAction, init);
  if (!plans.length) return <p className="text-sm text-muted">No fee plans exist yet. Create one under Fees, then assign it here.</p>;
  return (
    <form {...keepForm(action)} className="space-y-3">
      <input type="hidden" name="enrolmentId" value={enrolmentId} />
      <FormMessage state={state} />
      {state.billId && <Link href={"/bills/" + state.billId}>Open bill</Link>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Fee plan">
          <Select name="feePlanId" defaultValue={current.feePlanId ?? ""} required>
            <option value="" disabled>
              Choose a plan
            </option>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Discount (Rs)" error={state.fieldErrors?.discount}>
          <Input name="discount" inputMode="decimal" defaultValue={current.discountRupees} placeholder="0" />
        </Field>
        <Field label="Discount reason">
          <Input name="discountReason" maxLength={120} defaultValue={current.discountReason} />
        </Field>
      </div>
      <Button type="submit" variant="secondary" loading={pending}>
        {pending ? "Saving..." : "Save fee"}
      </Button>
    </form>
  );
}

export function PlanForm({
  plan,
  branches,
  defaultBranchId,
}: {
  plan?: { id: string; branchId: string; name: string; totalRupees: string; instalments: number; firstDueDays: number; gapDays: number; gstPercent: number };
  branches: { id: string; name: string; gstEnabled: boolean }[];
  defaultBranchId?: string;
}) {
  const branchId = plan?.branchId ?? defaultBranchId ?? branches[0]?.id ?? "";
  const gst = branches.find((b) => b.id === branchId)?.gstEnabled;
  const [state, action, pending] = useActionState(savePlanAction, init);
  const fe = state.fieldErrors ?? {};
  return (
    <Card className="max-w-3xl p-6">
      <form {...keepForm(action)} className="space-y-4">
        {plan && <input type="hidden" name="id" value={plan.id} />}
        <FormMessage state={state} />
        <div className="grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="branchId" value={branchId} />
          <Field label="Plan name" error={fe.name}>
            <Input name="name" defaultValue={plan?.name} required maxLength={80} placeholder="e.g. SSC Foundation" />
          </Field>
          <Field label="Total fee (Rs)" error={fe.total} hint={gst ? "Before any discount or GST" : "Before any discount"}>
            <Input name="total" defaultValue={plan?.totalRupees} inputMode="decimal" required />
          </Field>
          <Field label="Number of instalments" error={fe.instalments}>
            <Input name="instalments" type="number" min={1} max={12} defaultValue={plan?.instalments ?? 4} required inputMode="numeric" />
          </Field>
          <Field label="First due (days after joining)" error={fe.firstDueDays} hint="0 = due on the joining date">
            <Input name="firstDueDays" type="number" min={0} max={365} defaultValue={plan?.firstDueDays ?? 0} required inputMode="numeric" />
          </Field>
          <Field label="Days between instalments" error={fe.gapDays}>
            <Input name="gapDays" type="number" min={1} max={365} defaultValue={plan?.gapDays ?? 30} required inputMode="numeric" />
          </Field>
          {gst ? <Field label="GST percent" error={fe.gstPercent}>
            <Input name="gstPercent" type="number" min={0} max={28} defaultValue={plan?.gstPercent ?? 0} required inputMode="numeric" />
          </Field> : <input type="hidden" name="gstPercent" value="0" />}
        </div>
        <p className="text-xs text-muted">Changing a plan later does not change fees already given to students.</p>
        <div className="flex items-center gap-2 pt-2">
          <Button type="submit" loading={pending}>
            {pending ? "Saving..." : plan ? "Save changes" : "Create plan"}
          </Button>
          <Link href="/fees/plans" className={buttonClass("secondary")}>
            Cancel
          </Link>
        </div>
      </form>
    </Card>
  );
}

export function CloseCashForm({ branchId, date, expectedPaise }: { branchId: string; date: string; expectedPaise: number }) {
  const [state, action, pending] = useActionState(closeCashAction, init);
  useResultToast(state);
  const [counted, setCounted] = useState("");
  const c = parseRupees(counted);
  const diff = c === null ? null : c - expectedPaise;
  if (state.ok) return <p className="rounded-lg bg-ok-tint px-3 py-2 text-sm font-semibold text-ok">{state.message}</p>;
  return (
    <form {...keepForm(action)} className="space-y-4">
      <input type="hidden" name="branchId" value={branchId} />
      <input type="hidden" name="date" value={date} />
      <FormMessage state={state} />
      <Field label="Cash counted in the drawer (Rs)" error={state.fieldErrors?.counted}>
        <Input name="counted" value={counted} onChange={(e) => setCounted(e.target.value)} inputMode="decimal" required autoComplete="off" className="h-12 text-xl font-extrabold tabular" />
      </Field>
      {diff !== null && (
        <p className={cn("text-sm font-semibold", diff === 0 ? "text-ok" : "text-warn")}>
          {diff === 0 ? "Matches the books." : diff > 0 ? `${formatINR(diff)} more than the books.` : `${formatINR(-diff)} short of the books.`}
        </p>
      )}
      <Field label="Note (optional)">
        <Input name="note" maxLength={300} />
      </Field>
      <Button type="submit" disabled={pending || c === null}>
        {pending ? "Closing..." : "Close the day"}
      </Button>
      <p className="text-xs text-muted">After closing, no payment or refund can be dated on this day.</p>
    </form>
  );
}

/** Owner only: reopens a closed day so payments can be dated on it again. Needs a coded reason for the audit log. */
export function ReopenCashForm({ branchId, date }: { branchId: string; date: string }) {
  const [state, action, pending] = useActionState(reopenCashAction, init);
  useResultToast(state);
  if (state.ok) return <p className="rounded-lg bg-ok-tint px-3 py-2 text-sm font-semibold text-ok">{state.message}</p>;
  return (
    <form {...keepForm(action)} className="mt-5 flex flex-wrap items-end gap-3 border-t border-line pt-4">
      <input type="hidden" name="branchId" value={branchId} />
      <input type="hidden" name="date" value={date} />
      <div className="basis-full">
        <FormMessage state={state} />
      </div>
      <Field label="Reopen this day (owner only)">
        <Select name="reason" required defaultValue="">
          <option value="" disabled>
            Why?
          </option>
          {Object.entries(REOPEN_REASONS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit" variant="secondary" loading={pending}>
        {pending ? "Reopening..." : "Reopen day"}
      </Button>
    </form>
  );
}
