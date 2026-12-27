"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { studentFees, submitBill } from "@/actions/store";
import { states } from "@/lib/gst";
import { calculate, modeSchema, single, type Line } from "@/lib/store";
import { formatINR, paiseToInput, parseRupees } from "@/lib/money";
import { Button, Card, Field, FormMessage, IconButton, Input, Select } from "@/components/ui";
import type { Bill } from "@/server/store-bills";
import type { Product } from "@/server/store-products";
import { StudentPicker, type Buyer } from "./staff";
import { BillPaper } from "./bill-paper";
import type { Payee } from "./pay-qr";

function Rupees({ label, value, onChange, disabled }: { label: string; value: number; onChange: (n: number) => void; disabled?: boolean }) {
  const [raw,setRaw] = useState(value ? paiseToInput(value) : "");
  return <Field label={label}><Input value={raw} inputMode="decimal" placeholder="0" disabled={disabled} aria-invalid={value < 0}
    onChange={(e) => { setRaw(e.target.value); onChange(parseRupees(e.target.value || "0") ?? -1); }} /></Field>;
}

export function BillEditor({ products, copy, token, day, payee, demo, gstin }: {
  products: Pick<Product, "name" | "price" | "id" | "stock" | "batchId" | "kind">[]; copy: Bill | null; token: string; day: string; payee: Payee; demo: boolean; gstin: string;
}) {
  const [state, action, busy] = useActionState(submitBill, {});
  const [student, setStudent] = useState<Buyer | null>(copy?.studentId ? { id: copy.studentId, name: copy.name, phone: copy.phone } : null);
  const [fees, setFees] = useState<Line[]>([]);
  const [name, setName] = useState(copy?.name ?? "");
  const [phone, setPhone] = useState(copy?.phone ?? "");
  const [q, setQ] = useState("");
  const [mode, setMode] = useState(copy?.mode ?? "cash");
  const [round, setRound] = useState(copy?.round ?? false);
  const [gst, setGst] = useState(!!gstin && !!copy?.lines.some((l) => l.rate));
  const [supply, setSupply] = useState(copy?.supply || gstin.slice(0, 2));
  const [payment, setPayment] = useState("");
  const [rows, setRows] = useState(() => (copy?.lines ?? []).filter((l) => !l.enrolmentId).map((line, key) => {
    const current = products.find(p => p.id === line.productId);
    const draft = current ? { ...line, name: current.name, price: current.price } : line;
    return { key, line: gstin ? draft : { ...draft, rate: 0, hsn: "" } };
  }));
  const serial = useRef(rows.length);
  const search = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const options = products.filter((p) => (p.stock || p.batchId) && p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const lines = rows.map(({ line }) => line);
  useEffect(() => {
    let active = true;
    if (student) studentFees(student.id).then((f) => { if (active) setFees(f); });
    return () => { active = false; };
  }, [student]);
  function add(line: Line) {
    const key = serial.current++;
    const existing = line.productId && rows.find((r) => r.line.productId === line.productId);
    if (existing) update(existing.key, { qty: existing.line.qty + 1 });
    else setRows([...rows, { key, line }]);
    setQ("");
    if (line.productId || line.enrolmentId) search.current?.focus();
    else requestAnimationFrame(() => document.getElementById("custom-" + key)?.focus());
  }
  function update(key: number, patch: Partial<Line>) {
    setRows(rows.map((r) => r.key === key ? { key, line: { ...r.line, ...patch } } : r));
  }
  const product = (p: typeof products[number]) => ({ ...single(p.name, p.price), productId: p.id, hsn: p.kind === "Book" ? "4901" : "" });
  let totals: ReturnType<typeof calculate> | undefined;
  let total = 0;
  let error = "";
  try {
    if (lines.some((l) => l.price < 0 || l.discount < 0 || l.rate < 0 || l.rate > 10000)) throw new Error("Check amounts and GST rates.");
    totals = calculate(lines, round, supply !== gstin.slice(0, 2));
    total = totals.total;
  } catch (e) { error = (e as Error).message; }
  const paid = payment === "" ? total : parseRupees(payment) ?? -1;
  if (paid < 0 || paid > total) error = "Enter a payment between zero and the bill total.";
  const draft = { gstin, supply: gstin ? supply : undefined, name: student?.name ?? name, phone: student?.phone ?? phone, lines, paid, round, mode, token, studentId: student?.id ?? null };
  return <div className="grid items-start gap-5 lg:grid-cols-[1.07fr_1fr]">
    <form ref={form} action={action} className="no-print min-w-0 space-y-3" onKeyDown={(e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!busy && !error && total) form.current?.requestSubmit(); }
      else if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
      if (e.key === "F2") { e.preventDefault(); search.current?.focus(); }
    }}>
      <input type="hidden" name="draft" value={JSON.stringify(draft)} />
      <Card className="space-y-3 p-3 sm:p-4">
        <StudentPicker student={student} choose={(s) => { setStudent(s); setFees([]); setName(""); setPhone(""); setRows(rows.filter((r) => !r.line.enrolmentId)); }} />
        {!student && <div className="grid grid-cols-2 gap-3">
          <Field label="Walk-in name"><Input placeholder="Walk-in" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Phone (optional)"><Input type="tel" placeholder="10 digits" pattern="[6-9][0-9]{9}" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        </div>}
        {fees.map((l) => <Button type="button" key={l.instalmentId} variant="secondary" className="h-auto min-h-10 whitespace-normal" disabled={lines.some((x) => x.enrolmentId === l.enrolmentId)} onClick={() => add(l)}>+ {l.name} · {formatINR(l.price)}</Button>)}
      </Card>
      <Card className="space-y-3 p-3 sm:p-4">
        <div className="flex items-end gap-2">
          <Field label="Add item · F2" className="min-w-0 flex-1"><Input ref={search} placeholder="Product or description" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => {
            if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              if (options.length) add(product(options[0])); else add(single(q,0));
            }
          }} /></Field>
          <Button type="button" variant="secondary" onClick={() => add(single(q,0))}>+ Custom</Button>
        </div>
        <div className="max-h-27 divide-y divide-line overflow-y-auto rounded-xl border border-line empty:hidden">
          {options.map((p) => <Button type="button" variant="ghost" size="sm" className="h-auto min-h-9 w-full justify-between rounded-none text-left whitespace-normal text-foreground" key={p.id} onClick={() => add(product(p))}><span className="wrap-anywhere">{p.name}</span><span className="shrink-0 tabular-nums text-brand">{formatINR(p.price)}</span></Button>)}
        </div>
        {gstin && <div className="flex flex-wrap items-end justify-between gap-2">
          <label className="flex min-h-10 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={gst} onChange={(e) => {
          setGst(e.target.checked);
          if (!e.target.checked) setRows(rows.map((r) => ({ ...r, line: { ...r.line, rate: 0 } })));
        }} />Apply GST per item</label>
          <Field label="Place of supply" className="min-w-0 flex-1 sm:max-w-60">
            <Select value={supply} onChange={(e) => setSupply(e.target.value)}>
              {Object.keys(states).sort().map((code) => <option key={code} value={code}>{code} · {states[code]}</option>)}
            </Select>
          </Field>
        </div>}
        {rows.map(({ key, line: l }, index) => <div className="space-y-2 border-t border-line pt-2" key={key}>
          <div className="flex items-center justify-between gap-2">
            {l.productId || l.enrolmentId ? <b className="text-sm wrap-anywhere">{l.name}</b> :
              <Input id={"custom-" + key} aria-label="Description" value={l.name} required maxLength={120} placeholder="Description" onChange={(e) => update(key, { name: e.target.value })} />}
            <IconButton type="button" label={"Remove " + l.name} onClick={() => setRows(rows.filter((r) => r.key !== key))}><Trash2 size={16} /></IconButton>
          </div>
          <div className="grid grid-cols-2 items-end gap-2 min-[380px]:grid-cols-[.66fr_1fr_1.1fr_1fr]" data-testid="bill-line">
            <Field label="Qty"><Input type="number" min={1} max={999} disabled={!!l.enrolmentId} value={l.qty || ""} required onChange={(e) => update(key, { qty: Number(e.target.value) })} /></Field>
            {l.productId || l.enrolmentId ? <Field label="Rate"><output className="flex min-h-10 items-center text-sm tabular-nums">{formatINR(l.price)}</output></Field> :
              <Rupees label="Rate (₹)" value={l.price} onChange={(price) => update(key,{price})} />}
            <Rupees label={l.percent ? "Discount (%)" : "Discount (₹)"} disabled={!!l.enrolmentId} value={l.discount} onChange={(discount) => update(key,{discount})} />
            <Field label="Amount" className="text-right"><output className="flex min-h-10 items-center justify-end text-sm font-bold tabular-nums">{totals ? formatINR(totals.items[index].net) : "—"}</output></Field>
          </div>
          {!l.enrolmentId && <details>
            <summary className="w-fit cursor-pointer py-1 text-xs font-bold text-brand">More</summary>
            <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Field label="Discount unit"><Select value={l.percent ? "%" : "₹"} onChange={(e) => update(key,{ percent:e.target.value === "%" })}><option>₹</option><option>%</option></Select></Field>
              {gst && <><Rupees label="GST (%)" value={l.rate} onChange={(rate) => update(key,{rate})} />
                <Field label="HSN/SAC"><Input inputMode="numeric" value={l.hsn} maxLength={8} onChange={(e) => update(key,{hsn:e.target.value})} /></Field></>}
            </div>
          </details>}
        </div>)}
      </Card>
      <Card className="space-y-3 p-3 sm:p-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Payment mode"><Select value={mode} onChange={(e) => setMode(modeSchema.parse(e.target.value))}>{modeSchema.options.map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}</Select></Field>
          <Field label="Received (₹)" hint="Blank for full payment, 0 for unpaid"><Input inputMode="decimal" placeholder={paiseToInput(total)} value={payment} onChange={(e) => setPayment(e.target.value)} /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={round} onChange={(e) => setRound(e.target.checked)} />Round to nearest rupee</label>
        <FormMessage state={state} />
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <Button loading={busy} disabled={!total || !!error || lines.some((l) => !l.price)} className="w-full">Issue bill · {formatINR(total)} <kbd className="ml-2 hidden rounded border border-current/50 px-1.5 font-sans text-xs lg:inline">Ctrl + Enter</kbd></Button>
      </Card>
    </form>
    <div className="min-w-0 lg:sticky lg:top-16 lg:pr-6">
      {!error ? <BillPaper bill={{ ...draft, issuedOn: day }} payee={payee} demo={demo} /> : <Card className="p-5 text-bad">{error}</Card>}
    </div>
  </div>;
}
