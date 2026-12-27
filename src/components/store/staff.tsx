"use client";

import { useActionState, useEffect, useState } from "react";
import { productAction, searchCustomers, updateOrder } from "@/actions/store";
import { digital, kinds, modeSchema } from "@/lib/store";
import { formatINR, paiseToInput } from "@/lib/money";
import type { Product } from "@/server/store-products";
import type { Order } from "@/server/store-bills";
import { ActionForm, Button, Card, Field, FormMessage, Input, LinkButton, Select } from "@/components/ui";

export function ProductEditor({ item, batches }: { item?: Product; batches: { id: string; name: string }[] }) {
  const [state, action, busy] = useActionState(productAction, {});
  const [kind, setKind] = useState<string>(item?.kind ?? kinds[0]);
  return <Card className="max-w-2xl p-5"><form action={action} className="grid gap-4 sm:grid-cols-2">
    <input type="hidden" name="id" value={item?.id ?? ""} /><input type="hidden" name="originalStock" value={item?.stock ?? 0} />
    <Field label="Product name" className="sm:col-span-2"><Input name="name" required minLength={2} maxLength={100} defaultValue={item?.name} /></Field>
    <Field label="Type"><Select name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>{kinds.map((k) => <option key={k}>{k}</option>)}</Select></Field>
    {digital(kind) ? <Field label={kind === "Test series" ? "Tests in batch" : "Course batch"}><Select name="batchId" required defaultValue={item?.batchId || ""}><option value="">Choose batch</option>{batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field> :
      <Field label="Stock on hand"><Input type="number" name="stock" min={0} required defaultValue={item?.stock ?? 0} /></Field>}
    <Field label="Selling price (₹)"><Input name="price" inputMode="decimal" required defaultValue={item && paiseToInput(item.price)} /></Field>
    <Field label="MRP (₹)" hint="Defaults to selling price"><Input name="mrp" inputMode="decimal" defaultValue={item && paiseToInput(item.mrp)} /></Field>
    <Field label="Product photo" hint="JPEG or PNG up to 350 KB" className="sm:col-span-2"><Input className="py-2" type="file" accept="image/jpeg,image/png" name="photo" /></Field>
    {item?.photo && <label><input type="checkbox" name="clear" /> Remove photo</label>}
    <label><input type="checkbox" name="active" defaultChecked={item?.active ?? true} /> Active in store</label>
    <div className="space-y-3 sm:col-span-2"><FormMessage state={state} /><div className="flex gap-2"><Button loading={busy}>Save product</Button><LinkButton href="/products" variant="ghost">Cancel</LinkButton></div></div>
  </form></Card>;
}

export type Buyer = { id: string; name: string; phone: string };
export function StudentPicker({ student, choose, initial = "" }: { student: Buyer | null; choose: (s: Buyer | null) => void; initial?: string }) {
  const [q, setQ] = useState(initial);
  const [results, setResults] = useState<Buyer[]>([]);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      if (!q.trim() || student) return;
      const matches = await searchCustomers(q);
      if (alive) setResults(matches);
    }, 180);
    return () => { alive = false; clearTimeout(timer); };
  }, [q, student]);
  function pick(s: Buyer | null) { setResults([]); setQ(""); choose(s); }
  return student ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-2 p-3 text-sm">
    <input type="hidden" name="studentId" value={student.id} /><b>{student.name} · {student.phone}</b>
    <Button type="button" variant="ghost" size="sm" onClick={() => pick(null)}>Change</Button>
  </div> : <div>
    <Field label="Find student"><Input autoComplete="off" placeholder="Name or phone" value={q} maxLength={80}
      onChange={(e) => { setQ(e.target.value); setIndex(0); setResults([]); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); if (results[index]) pick(results[index]); }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setIndex(Math.max(0, Math.min(results.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))); }
      }} /></Field>
    {results.map((r,i) => <button type="button" key={r.id} className={"block w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-2 " + (i === index ? "bg-brand-tint text-brand" : "")} onClick={() => pick(r)}>{r.name} · {r.phone}</button>)}
  </div>;
}

export function Mode({ value }: { value: string }) {
  return <Field label="Payment mode"><Select name="mode" defaultValue={value}>{modeSchema.options.map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}</Select></Field>;
}

export function OrderActions({ order: o }: { order: Order }) {
  const [student, setStudent] = useState<Buyer | null>(null);
  const needsStudent = !o.studentId && o.lines.some((l) => l.batchId);
  const next = o.status === "New" ? "Paid" : o.status === "Paid" ? "Ready" : "Handed over";
  if (o.status === "Cancelled") return null;
  return <div className="space-y-4">
    {o.status !== "Handed over" && <ActionForm action={updateOrder} className="space-y-3">
      <input type="hidden" name="id" value={o.id} /><input type="hidden" name="status" value={next} />
      {o.status === "New" && <>
        {!o.studentId && <><p className="text-sm text-muted">{needsStudent ? "Link the student to unlock digital access." : "Link a verified student or leave as a guest."}</p><StudentPicker student={student} choose={setStudent} initial={o.phone} /></>}
        <Mode value={o.mode} />
        <p className="text-sm text-muted">Confirm only after receiving {formatINR(o.total)}. Check UPI in the bank app.</p>
      </>}
      <Button disabled={needsStudent && !student}>{o.status === "New" ? "Confirm payment" : "Mark " + next.toLowerCase()}</Button>
    </ActionForm>}
    <details className="border-t border-line pt-4"><summary className="cursor-pointer font-semibold text-bad">Cancel order</summary>
      <ActionForm action={updateOrder} className="mt-3 space-y-3" confirm={{ title: "Cancel this order?", body: "Stock will be returned and any collected amount recorded as refunded.", label: "Cancel order" }}>
        <input type="hidden" name="id" value={o.id} /><input type="hidden" name="status" value="Cancelled" /><input type="hidden" name="expectedStatus" value={o.status} />
        <Field label="Cancellation reason"><Input name="reason" required minLength={3} maxLength={200} /></Field>
        <Button variant="danger">Confirm cancellation</Button>
      </ActionForm>
    </details>
  </div>;
}
