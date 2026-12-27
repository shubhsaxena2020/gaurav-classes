"use client";

import { useActionState, useState } from "react";
import { Check, Minus, Plus, ShoppingBag } from "lucide-react";
import Image from "next/image";
import { checkout, track } from "@/actions/store";
import { formatINR } from "@/lib/money";
import { Badge, Button, Card, EmptyState, Field, FormMessage, Input, LinkButton, PageHeader, Select, Textarea } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import type { Product } from "@/server/store-products";
import { PayQR, type Payee } from "./pay-qr";
import "./store.css";

function Cover({ p }: { p: Product }) {
  const [exam, ...title] = p.name.split(" ");
  const colour = exam === "SSC" ? "brand" : exam === "Bank" ? "ink" : exam === "Police" ? "ok" : "warn";
  if (p.photo) return <div className="store-art"><Image unoptimized src={p.photo} alt="" width={240} height={180} className="size-full object-contain" /></div>;
  return <div className={"store-art " + colour} aria-hidden>
    <div className={"store-cover " + (p.batchId ? "screen" : "")}>
      <div className="flex items-center justify-between text-[7px] font-black tracking-widest"><span>GAURAV CLASSES</span><span>GC</span></div>
      <strong>{exam}</strong><span className="text-[11px] leading-tight font-bold">{title.join(" ")}</span>
      <svg viewBox="0 0 100 28" className="mt-auto w-full" fill="none" stroke="currentColor">
        {[0,1,2].map((i) => <g key={i} transform={"translate(0 " + (i * 10) + ")"}><path d="M0 4h11 M69 4h31" strokeWidth="2" />
          {[0,1,2,3].map((j) => <circle key={j} cx={22 + j * 12} cy="4" r="3.2" fill={j === [1,3,0][i] ? "currentColor" : "none"} />)}</g>)}
      </svg>
    </div>
  </div>;
}

function Trap() {
  return <input name="website" className="hidden" aria-hidden tabIndex={-1} autoComplete="off" />;
}

function Tracker() {
  const [open, setOpen] = useState(false);
  const [state, action, busy] = useActionState(track, {});
  return <>
    <Button variant="secondary" onClick={() => setOpen(true)}>Track order</Button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Track order">
      <form action={action} className="grid gap-4 pt-3">
        <Trap /><Field label="Order number"><Input name="number" placeholder="GC-…" required /></Field>
        <Field label="Phone"><Input name="phone" type="tel" pattern="[6-9][0-9]{9}" required /></Field>
        <Button loading={busy}>Check status</Button><FormMessage state={state} />
        {state.ok && <p role="status" className="font-bold text-ok">{state.message}</p>}
      </form>
    </Dialog>
  </>;
}

export function Catalogue({ items, payee, token, demo, viewer, readOnly = false }: {
  items: Product[]; payee: Payee; token: string; demo: boolean; viewer?: { id: string; name: string; phone: string }; readOnly?: boolean;
}) {
  const [state, action, busy] = useActionState(checkout, {});
  const [cart, setCart] = useState<Record<string, number>>({});
  const [filter, setFilter] = useState("All");
  const [delivery, setDelivery] = useState(false);
  const [upi, setUpi] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [utr, setUtr] = useState("");
  const selected = items.filter((p) => cart[p.id]);
  const total = selected.reduce((n,p) => n + p.price * cart[p.id], 0);
  const physical = selected.some((p) => !p.batchId);
  const groups = ["All", "Books & notes", "Digital", "Centre items"];
  const group = (p: Product) => p.batchId ? groups[2] : p.kind === "Centre item" ? groups[3] : groups[1];
  const update = (p: Product, delta: number) => setCart({ ...cart, [p.id]: (cart[p.id] || 0) + delta });
  const limit = (p: Product) => p.batchId ? 1 : Math.min(99, p.stock);
  if (state.ok) return <Card className="mx-auto mt-8 max-w-lg space-y-4 p-7 text-center">
    <Check className="mx-auto size-10 text-ok" /><h1 className="t-page">Order placed</h1>
    <p className="text-xl font-bold" data-testid="order-number">{state.message}</p>
    <p>Save this number. {upi ? "The centre will verify your UPI payment." : "Pay at the centre."} {viewer ? "Follow progress in My orders." : "Track it with the phone number you entered."}</p>
    {viewer ? <LinkButton href="/shop/orders">My orders</LinkButton> : <Tracker />}
    <Button variant="ghost" onClick={() => location.reload()}>Back to store</Button>
  </Card>;
  return <>
    <PageHeader title="Study store" subtitle="Books, notes and courses from Gaurav Classes." actions={<>
      {demo && <Badge tone="warn">Sample prices</Badge>}
      {viewer ? <LinkButton href="/shop/orders" variant="secondary">My orders</LinkButton> : !readOnly && <Tracker />}
    </>} />
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {groups.map((g) => <Button key={g} size="sm" variant={filter === g ? "primary" : "secondary"} aria-pressed={filter === g} onClick={() => setFilter(g)}>{g}</Button>)}
    </div>
    <div className={readOnly ? "" : "grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]"}>
      <div className="store-grid">
        {items.filter((p) => filter === "All" || group(p) === filter).map((p) => <Card key={p.id} className="store-product flex min-w-0 flex-col overflow-hidden">
          <Cover p={p} />
          <div className="flex grow flex-col gap-2 p-4">
            <p className="text-xs font-semibold text-muted">{p.kind}{p.batchId ? " · Online" : p.stock < 6 && p.stock ? " · " + p.stock + " left" : ""}</p>
            <h2 className="grow text-lg leading-tight font-bold wrap-anywhere">{p.name}</h2>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <div><b className="text-lg">{formatINR(p.price)}</b> {p.mrp > p.price && <s className="text-xs text-muted">{formatINR(p.mrp)}</s>}</div>
              {!readOnly && <Button size="sm" aria-label={"Add " + p.name} variant={cart[p.id] ? "primary" : "secondary"} disabled={busy || (cart[p.id] || 0) >= limit(p)} onClick={() => update(p, 1)}>
                {limit(p) ? <><Plus size={14} />{cart[p.id] ? cart[p.id] + " added" : "Add"}</> : "Sold out"}</Button>}
            </div>
          </div>
        </Card>)}
        {!items.some((p) => filter === "All" || group(p) === filter) && <EmptyState title="No items available" />}
      </div>
      {!readOnly && <Card id="cart" className="scroll-mt-24 p-5 lg:sticky lg:top-16 lg:max-h-[calc(100dvh-6rem)] lg:overflow-auto">
        <h2 className="flex items-center gap-2 text-lg font-bold"><ShoppingBag size={19} />Your cart</h2>
        {!selected.length ? <p className="mt-3 text-sm text-muted">Choose an item to start your order.</p> :
          <form action={action} className="mt-4 space-y-3">
            <Trap /><input type="hidden" name="token" value={token} /><input type="hidden" name="viewer" value={viewer?.id ?? ""} />
            <input type="hidden" name="items" value={JSON.stringify(selected.map(({ id, price }) => ({ id, price, qty: cart[id] })))} />
            {selected.map((p) => <div key={p.id} className="border-b border-line pb-3 text-sm">
              <p className="font-semibold wrap-anywhere">{p.name}</p>
              <div className="mt-1 flex items-center gap-2">
                <Button type="button" variant="secondary" size="sm" aria-label={"Remove " + p.name} onClick={() => update(p, -1)} disabled={busy}><Minus size={13} /></Button>
                {cart[p.id]}<Button type="button" variant="secondary" size="sm" aria-label={"Increase " + p.name} disabled={busy || cart[p.id] >= limit(p)} onClick={() => update(p, 1)}><Plus size={13} /></Button>
                <b className="ml-auto">{formatINR(p.price * cart[p.id])}</b>
              </div>
            </div>)}
            <p className="flex justify-between text-lg font-bold">Total <span>{formatINR(total)}</span></p>
            {viewer ? <p className="text-sm">{viewer.name} · {viewer.phone}</p> : <>
              <Field label="Full name"><Input name="name" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} autoComplete="name" /></Field>
              <Field label="Phone"><Input name="phone" value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" pattern="[6-9][0-9]{9}" maxLength={10} placeholder="10-digit mobile number" required autoComplete="tel" /></Field>
            </>}
            {physical && <Field label="Fulfilment"><Select name="method" value={delivery ? "delivery" : "pickup"} onChange={(e) => setDelivery(e.target.value === "delivery")}><option value="pickup">Pick up at the centre</option><option value="delivery">Delivery</option></Select></Field>}
            {physical && delivery && <Field label="Delivery address"><Textarea name="address" value={address} onChange={(e) => setAddress(e.target.value)} minLength={8} maxLength={300} required /></Field>}
            {selected.some((p) => p.batchId) && <p className="text-xs text-muted">Digital access opens after payment{viewer ? "." : " and student verification by the centre."}</p>}
            <Field label="Payment"><Select name="mode" value={upi ? "upi" : "cash"} onChange={(e) => setUpi(e.target.value === "upi")}><option value="cash">Pay at the centre</option>{payee.vpa && <option value="upi">UPI QR</option>}</Select></Field>
            {upi && <><PayQR payee={payee} amount={total} />{demo && <p className="text-xs text-warn">Sample QR. Do not send money.</p>}<Field label="UPI reference (UTR)"><Input name="utr" required value={utr} onChange={(e) => setUtr(e.target.value)} pattern="[a-zA-Z0-9]{6,35}" /></Field></>}
            <FormMessage state={state} /><Button loading={busy} className="w-full">Place order</Button>
          </form>}
      </Card>}
    </div>
    {!!selected.length && <a className={"fixed right-5 z-20 rounded-full bg-brand px-5 py-3 text-sm font-bold text-brand-fg shadow-pop lg:hidden " + (viewer ? "bottom-20" : "bottom-4")} href="#cart">View cart · {formatINR(total)}</a>}
  </>;
}
