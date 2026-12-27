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
import { BookCover, StoreTitle } from "@/components/pages/books";
import "./store.css";

const centreItem = (p: Product) => p.kind === "Centre item" || /\b(id card|study bag)\b/i.test(p.name);

function Cover({ p }: { p: Product }) {
  const [exam, ...title] = p.name.split(" ");
  const colour = exam === "SSC" ? "brand" : exam === "Bank" ? "ink" : exam === "Police" ? "ok" : "warn";
  if (p.photo) return <div className="store-art"><Image unoptimized src={p.photo} alt="" width={240} height={180} className="size-full object-contain" /></div>;
  if (centreItem(p)) return <div className="store-art ink" aria-hidden>
    <svg viewBox="0 0 180 158" className="h-full max-w-full" fill="var(--surface)" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      {p.name.toLowerCase().includes("bag") ? <g transform="rotate(6 90 80)">
        <path d="M77 28V18q13-12 26 0v10 M49 50Q20 50 36 129h13 M131 50q29 0 13 79h-13" fill="none" strokeWidth="6" />
        <path d="M37 82Q36 24 90 23q54 1 53 59v49q-1 12-17 12H54q-17 0-17-12Z" />
        <path d="M46 76q1-44 44-44t44 44 M51 90h78v37H51z" /><path d="M51 97h78 M113 97v10" stroke="var(--brand)" strokeWidth="4" />
      </g> : <g transform="rotate(-7 90 80)">
        <path d="M84 48 65-6h12l13 38 15-38h12L96 48Z" fill="var(--brand)" stroke="none" />
        <rect x="23" y="40" width="134" height="88" rx="7"/><path d="M80 48h20" strokeWidth="4" />
        <circle cx="53" cy="81" r="12" fill="var(--brand-tint)"/><path d="M34 110q2-28 19-17 17-11 19 17Z" fill="var(--brand-tint)"/>
        <path d="M81 88h60 M81 96h44 M81 104h51" strokeWidth="3" />
      </g>}
      <text x={p.name.toLowerCase().includes("bag") ? 75 : 80} y="73" fontSize="20" fontWeight="bold" stroke="none" fill="var(--brand)">GC</text>
    </svg>
  </div>;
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
  const publicShop = !viewer && !readOnly;
  const [product, setProduct] = useState<Product>();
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
  const group = (p: Product) => p.batchId ? groups[2] : centreItem(p) ? groups[3] : groups[1];
  const update = (p: Product, delta: number) => setCart({ ...cart, [p.id]: (cart[p.id] || 0) + delta });
  const limit = (p: Product) => p.batchId ? 1 : Math.min(99, p.stock);
  const addLabel = (p: Product) => {
    if (publicShop && !limit(p)) return "Sold out · " + p.name;
    return "Add " + p.name + (publicShop && cart[p.id] ? ` · ${cart[p.id]} added` : "");
  };
  const cover = (p: Product) => p.photo || centreItem(p) ? <Cover p={p} /> : <BookCover product={p} />;
  if (state.ok) return <Card className="mx-auto mt-8 max-w-lg space-y-4 p-7 text-center">
    <Check className="mx-auto size-10 text-ok" /><h1 className="t-page" tabIndex={-1} ref={heading => {
      if (heading && publicShop) {
        heading.focus();
        heading.scrollIntoView({ block: "center" });
      }
    }}>Order placed</h1>
    {publicShop && demo && <Badge tone="warn">Sample order</Badge>}
    <p className="text-xl font-bold" data-testid="order-number">{state.message}</p>
    <p>Save this number. {upi ? "The centre will verify your UPI payment." : "Pay at the centre."} {viewer ? "Follow progress in My orders." : "Track it with the phone number you entered."}</p>
    {viewer ? <LinkButton href="/shop/orders">My orders</LinkButton> : <Tracker />}
    <Button variant="ghost" onClick={() => location.reload()}>Back to store</Button>
  </Card>;
  return <>
    {publicShop ? <StoreTitle demo={demo}><Tracker /></StoreTitle> :
    <PageHeader title="Study store" subtitle="Books, notes and courses from Gaurav Classes." actions={<>
      {demo && <Badge tone="warn">Sample prices</Badge>}
      {viewer ? <LinkButton href="/shop/orders" variant="secondary">My orders</LinkButton> : null}
    </>} />}
    <div className="mb-5 flex flex-wrap items-center gap-2">
      {groups.map((g) => <Button key={g} size="sm" variant={filter === g ? "primary" : "secondary"} aria-pressed={filter === g} onClick={() => setFilter(g)}>{g}</Button>)}
    </div>
    {!!selected.length && <div className={"cart-bar fixed inset-x-0 z-20 bg-brand text-brand-fg shadow-pop lg:hidden " + (viewer ? "bottom-[calc(4rem+env(safe-area-inset-bottom))]" : "bottom-0 pb-[env(safe-area-inset-bottom)]")}>
      <a className="mx-auto flex min-h-14 max-w-2xl items-center gap-2 px-5 text-sm font-bold" href="#cart"><ShoppingBag size={18}/>View cart<span className="ml-auto">{formatINR(total)}</span></a>
    </div>}
    <div className={readOnly ? "" : "grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_21rem]"}>
      <div className="store-grid">
        {items.filter((p) => filter === "All" || group(p) === filter).map((p) => <Card key={p.id} className="store-product flex min-w-0 flex-col overflow-hidden">
          {publicShop ? cover(p) : <Cover p={p} />}
          <div className="flex grow flex-col gap-2 p-4">
            <p className="text-xs font-semibold text-muted">{p.kind}{p.batchId ? " · Online" : p.stock < 6 && p.stock ? " · " + p.stock + " left" : ""}</p>
            <h2 className="grow text-lg leading-tight font-bold wrap-anywhere">
              {publicShop ? <button type="button" className="store-preview" aria-haspopup="dialog" onClick={() => setProduct(p)}>{p.name}</button> : p.name}
            </h2>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <div><b className="text-lg">{formatINR(p.price)}</b> {p.mrp > p.price && <s className="text-xs text-muted">{formatINR(p.mrp)}</s>}</div>
              {!readOnly && <Button size="sm" aria-label={addLabel(p)} variant={cart[p.id] ? "primary" : "secondary"} disabled={busy || (cart[p.id] || 0) >= limit(p)} onClick={() => update(p, 1)}>
                {limit(p) ? <><Plus size={14} />{cart[p.id] ? cart[p.id] + " added" : "Add"}</> : "Sold out"}</Button>}
            </div>
          </div>
        </Card>)}
        {!items.some((p) => filter === "All" || group(p) === filter) && <EmptyState title="No items available" />}
      </div>
      {product && <Dialog open onClose={() => setProduct(undefined)} title={product.name}>
        {cover(product)}
        <p className="my-4 font-bold">{product.kind} · {formatINR(product.price)} {demo && <Badge tone="warn">Sample price</Badge>}</p>
        <p className="mb-5">{product.batchId ? "Digital access opens after payment and student verification by the centre." : "Pick up at Gaurav Classes or choose delivery at checkout."}</p>
        <Button className="w-full" disabled={busy || (cart[product.id] || 0) >= limit(product)}
          onClick={() => { update(product, 1); setProduct(undefined); }}>
          {!limit(product) ? "Sold out" : cart[product.id] >= limit(product) ? "Already in cart" : "Add to cart"}
        </Button>
      </Dialog>}
      {!readOnly && <Card id="cart" className="scroll-mt-20 p-5 max-lg:mb-16 lg:sticky lg:top-16 lg:max-h-[calc(100dvh-6rem)] lg:overflow-auto">
        <h2 className="flex items-center gap-2 text-lg font-bold"><ShoppingBag size={19} />Your cart</h2>
        {publicShop && demo && !!selected.length && <p className="mt-2 text-sm font-bold">Sample prices</p>}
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
            {publicShop && <h3>Checkout</h3>}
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
  </>;
}
