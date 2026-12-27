"use client";

import { useState } from "react";
import { states } from "@/lib/gst";
import { calculate, inWords, type Line } from "@/lib/store";
import { formatDate, formatINR } from "@/lib/money";
import { Button } from "@/components/ui";
import { PrintButton } from "@/components/fees-nav";
import { PayQR, type Payee } from "./pay-qr";
import "./bill.css";

type Sheet = {
  name: string; phone: string; lines: Line[]; round: boolean; paid: number; mode: string; issuedOn: string;
  number?: string; receivedModes?: string; gstin: string; supply?: string; reversedOn?: string | null; credit?: string | null; reason?: string;
};

const sizes = { A4: "210mm 297mm", A5: "148mm 210mm", "80 mm": "80mm 200mm" };
export function BillPaper({ bill: b, payee, demo }: { bill: Sheet; payee: Payee; demo: boolean }) {
  const [size, setSize] = useState<keyof typeof sizes>("A4");
  const [original, setOriginal] = useState(false);
  const thermal = size === "80 mm";
  const credit = b.credit && !original;
  const interstate = !!b.supply && b.supply !== b.gstin.slice(0, 2);
  const t = calculate(b.lines, b.round, interstate);
  const balance = b.reversedOn ? 0 : t.total - b.paid;
  const money = (label: string, value: number, bold = false) => <div className={bold ? "major" : ""}><span>{label}</span><span>{formatINR(value)}</span></div>;
  return <section className="bill-area">
    <div className="no-print mb-3 flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap gap-1">{(Object.keys(sizes) as (keyof typeof sizes)[]).map((s) =>
        <Button type="button" size="sm" key={s} variant={size === s ? "primary" : "secondary"} aria-pressed={size === s} onClick={() => setSize(s)}>{s}</Button>)}</div>
      {b.credit && <Button type="button" size="sm" variant="secondary" onClick={() => setOriginal(!original)}>{original ? "Credit note" : "Original bill"}</Button>}
      {b.number ? <PrintButton label="Print bill" /> : <b className="text-xs text-muted">Live preview</b>}
    </div>
    <style>{`@media print { @page { size: ${sizes[size]}; margin: ${thermal ? "3mm" : size === "A5" ? "8mm" : "12mm"}; } }`}</style>
    <article className={"bill-paper " + (thermal ? "thermal" : size.toLowerCase())} data-testid="bill-paper">
      <div className="bill-head">
        <div><b>Gaurav Classes</b><div>Kanpur{demo && " · Sample"}</div>{b.gstin && <div>GSTIN {b.gstin}</div>}
          {b.gstin && b.supply && <div>Place of supply · {states[b.supply]} ({b.supply})</div>}</div>
        <div><strong>{credit ? "Credit note" : b.gstin ? "Tax invoice" : "Bill"}</strong>
          <div>{credit ? b.credit : b.number}</div><div>{formatDate(credit ? b.reversedOn! : b.issuedOn)}</div></div>
      </div>
      <div className="bill-customer">
        <div><small>Bill to</small><b>{b.name || "Walk-in"}</b><div>{b.phone}</div></div>
        <span>{credit ? "Credited" : b.reversedOn ? b.credit ? "Reversed" : "Cancelled" : balance > 0 ? b.paid ? "Part paid" : "Unpaid" : !t.total ? "Draft" : "Paid"}</span>
      </div>
      {b.reversedOn && <p>{credit ? "Against " + b.number : "Reversed " + formatDate(b.reversedOn)}{b.reason && " · " + b.reason}</p>}
      <table>
        <thead><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead>
        <tbody>{t.items.map((l,i) => <tr key={i}>
          <td>{l.name || "Item"}
            {b.gstin && l.hsn && <small>HSN/SAC {l.hsn}</small>}
            {!!l.off && <small>Less {formatINR(l.off)}{l.percent ? " (" + l.discount / 100 + "%)" : ""}</small>}
            {b.gstin && !!l.rate && <small>GST {l.rate / 100}% · {formatINR(l.tax)}</small>}
          </td><td>{l.qty}</td><td>{formatINR(l.price)}</td><td>{formatINR(l.net)}</td>
        </tr>)}</tbody>
      </table>
      {!t.items.length && <p className="py-7 text-center">Add an item to see it here.</p>}
      <div className="bill-footer">
        <div className="bill-summary">
          {balance > 0 && <PayQR payee={payee} amount={balance} />}
          <div className="bill-totals">
            {money("Subtotal",t.gross)}
            {!!t.discount && money("Discount",-t.discount)}
            {b.gstin && (interstate ? money("IGST",t.igst) : <>{money("CGST",t.cgst)}{money("SGST",t.sgst)}</>)}
            {b.round && money("Round-off",t.adjustment)}
            {money(credit ? "Credit total" : "Total",t.total,true)}
            {money((b.reversedOn ? "Refunded" : b.number ? "Received" : "Payment") + " · " + (b.receivedModes || b.mode).toUpperCase(), b.paid)}
            {!b.reversedOn && money("Balance",balance,true)}
          </div>
        </div>
        <div className="bill-words">{inWords(t.total)}</div>
        {demo && balance > 0 && payee.vpa && <small>Sample QR. Do not send money.</small>}
      </div>
    </article>
  </section>;
}
