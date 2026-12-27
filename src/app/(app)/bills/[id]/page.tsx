import { notFound } from "next/navigation";
import { getDb, isDemoMode } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDate, formatINR, paiseToInput } from "@/lib/money";
import { billById } from "@/server/store-bills";
import { billReceipts } from "@/server/store-reports";
import { centre } from "@/server/store-products";
import { BillShare } from "@/components/store/bill-share";
import { BillPaper } from "@/components/store/bill-paper";
import { Mode } from "@/components/store/staff";
import { updateBill } from "@/actions/store";
import { ActionForm, Button, Card, Field, Input, LinkButton, PageHeader, Select } from "@/components/ui";
import Link from "@/components/ui/link";

export default async function BillDetail({ params }: { params: Promise<{ id: string }> }) {
  const scope = scopeOf(await requirePath("/bills"));
  const db = await getDb();
  const b = await billById(db,scope,(await params).id);
  if (!b) notFound();
  const balance = b.total - b.paid;
  const entries = await billReceipts(db,scope,b.id);
  const message = "Gaurav Classes · " + (b.credit || b.number) + " · " + formatINR(b.total) +
    (b.reversedOn ? " · Reversed" : " · Received " + formatINR(b.paid) + " · Balance " + formatINR(balance));
  return <>
    <div className="no-print"><PageHeader title={b.number} actions={<><LinkButton href="/bills/history" variant="secondary">Bill history</LinkButton><LinkButton href="/bills">New bill</LinkButton></>} /></div>
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]">
      <BillPaper bill={b} payee={await centre(db,scope)} demo={isDemoMode() || process.env.DEMO_PILOT === "1"} />
      <div className="no-print min-w-0 space-y-4">
        <Card className="space-y-3 p-4">
          <div className="flex flex-wrap gap-2">
            <LinkButton size="sm" variant="secondary" href={"/bills?copy=" + b.id}>Duplicate</LinkButton>
            {b.orderId && <LinkButton size="sm" variant="secondary" href={"/orders/" + b.orderId}>Order</LinkButton>}
          </div>
          <BillShare token={b.shareToken} phone={b.phone} message={message} />
          {entries.map((e,i) => <div key={i} className="border-t border-line pt-2 text-sm">{formatDate(e.day)} · {e.mode.toUpperCase()} · {formatINR(e.fee ?? e.amount)}
            {e.id && <Link className="block font-semibold text-brand" href={"/receipts/" + e.id}>Fee receipt {e.label}</Link>}
          </div>)}
        </Card>
        {!b.reversedOn && balance > 0 && <Card className="p-4">
          <ActionForm action={updateBill} className="space-y-3">
            <input type="hidden" name="id" value={b.id} /><input type="hidden" name="paid" value={b.paid} /><input type="hidden" name="task" value="collect" />
            <Field label="Amount received (₹)"><Input name="amount" inputMode="decimal" defaultValue={paiseToInput(balance)} required /></Field>
            <Mode value={b.mode} /><Button>Record payment</Button>
          </ActionForm>
        </Card>}
        {!b.reversedOn && <Card className="p-4"><details><summary className="cursor-pointer text-sm font-bold text-bad">Cancel or issue credit note</summary>
          <ActionForm action={updateBill} className="mt-3 space-y-3" confirm={{ title: "Reverse the entire bill?", body: "Return stock, revoke purchased access and record a refund of " + formatINR(b.paid) + ". Return the money separately.", label: "Reverse bill" }}>
            <input type="hidden" name="id" value={b.id} /><input type="hidden" name="paid" value={b.paid} />
            <Field label="Action"><Select name="task"><option value="cancel">Cancel bill</option><option value="credit">Full credit note</option></Select></Field>
            <Field label="Reason"><Input name="reason" required minLength={3} maxLength={200} /></Field><Button variant="danger">Reverse bill</Button>
          </ActionForm>
        </details></Card>}
      </div>
    </div>
  </>;
}
