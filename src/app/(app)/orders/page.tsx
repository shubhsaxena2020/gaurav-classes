import Link from "@/components/ui/link";
import { getDb, isDemoMode } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { statuses, modeSchema } from "@/lib/store";
import { formatINR } from "@/lib/money";
import { formatDateTime } from "@/lib/format";
import { orderPage } from "@/server/store-orders";
import { liveFeed } from "@/server/live-events";
import { FeedRefresh } from "@/components/live/feed";
import type { Order } from "@/server/store-bills";
import { updateOrder } from "@/actions/store";
import { ActionForm, Button, Card, EmptyState, Input, LinkButton, PageHeader, Select } from "@/components/ui";
import { Table, Td, Th } from "@/components/ui/table";
import { Columns3, Table2, ArrowRight } from "lucide-react";
import "./orders.css";

const method = (o: Order) => o.address ? "Delivery" : o.lines.every((l) => l.batchId) ? "Online" : "Pick up";
const items = (o: Order) => o.lines.map((l) => l.qty + " × " + l.name).join(", ");
const pack = (o: Order) => <input form="packing" type="checkbox" className="size-4 shrink-0 accent-brand" name="id" aria-label={"Pack " + o.number} value={o.id} />;
const number = (o: Order) => <Link href={"/orders/" + o.id} className="font-bold text-brand hover:underline">{o.number}</Link>;
const dots = ["bg-brand", "bg-ok", "bg-warn", "bg-foreground", "bg-muted"];

function NextStep({ order: o }: { order: Order }) {
  if (o.status === "Cancelled" || o.status === "Handed over") return null;
  if (o.status === "New" && !o.studentId && o.lines.some((l) => l.batchId))
    return <LinkButton size="sm" variant="secondary" href={"/orders/" + o.id}>Link student <ArrowRight size={14} /></LinkButton>;
  const next = o.status === "New" ? "Paid" : o.status === "Paid" ? "Ready" : "Handed over";
  const label = next === "Paid" ? "Confirm paid" : next === "Ready" ? "Mark ready" : "Hand over";
  return <ActionForm action={updateOrder}>
    <input type="hidden" name="id" value={o.id} /><input type="hidden" name="status" value={next} />
    <Button size="sm" variant="secondary" className="h-9 w-full text-brand" aria-label={"Next step · " + label + " · " + o.number}>{label} <ArrowRight size={14} /></Button>
  </ActionForm>;
}

export default async function Orders({ searchParams }: { searchParams: Promise<Record<string,string>> }) {
  const scope = scopeOf(await requirePath("/orders"));
  const p = await searchParams;
  const db = await getDb();
  const events = await liveFeed(db, scope);
  const { rows, counts, status, page, board } = await orderPage(db, scope, p);
  const count = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
  const total = counts.reduce((sum,c) => sum + c.n, 0);
  const href = (s: string, n = 1, view = "table") => "/orders?" + new URLSearchParams({ ...p, view, status: s, page: String(n) });
  const filtered = p.q || p.date || p.method || p.mode;
  return <>
    <FeedRefresh cursor={events[0]?.id ?? 0} />
    <PageHeader title="Orders" subtitle={(isDemoMode() ? "Sample · " : "") + "Check your account before confirming payment."}
      actions={<><LinkButton size="sm" variant="secondary" href="/products">Products</LinkButton><LinkButton size="sm" variant="secondary" href="/orders/reports">Sales reports</LinkButton></>} />
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <nav aria-label="Order view" className="flex gap-1">
        <LinkButton size="sm" href={href(status,1,"board")} variant={board ? "primary" : "secondary"}><Columns3 size={15}/> Board</LinkButton>
        <LinkButton size="sm" href={href(status)} variant={board ? "secondary" : "primary"}><Table2 size={15}/> Table</LinkButton>
      </nav>
      <b className="text-sm max-sm:order-first" data-testid="order-count">{total} {total === 1 ? "order" : "orders"}</b>
      {!!rows.length && <form id="packing" action="/orders/slips"><Button size="sm" variant="secondary">Print selected slips</Button></form>}
    </div>
    <form className="mb-3 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
      <input type="hidden" name="status" value={status} /><input type="hidden" name="view" value={board ? "board" : "table"} />
      <Input name="q" className="col-span-2 min-w-40 flex-1" aria-label="Search orders" placeholder="Order number, name, phone or payment reference" defaultValue={p.q} />
      <Input name="date" aria-label="Order date" type="date" className="min-w-0 sm:w-auto" defaultValue={p.date} />
      <Select name="method" aria-label="Fulfilment" className="sm:w-auto" defaultValue={p.method}><option value="">All methods</option><option value="pickup">Pick up</option><option value="delivery">Delivery</option></Select>
      <Select name="mode" aria-label="Payment mode" className="sm:w-auto" defaultValue={p.mode}><option value="">All payments</option>{modeSchema.options.map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}</Select>
      <Button variant="secondary">Filter</Button>
      {filtered && <LinkButton variant="ghost" href={board ? "/orders" : "/orders?view=table"}>Clear filters</LinkButton>}
    </form>
    {!board && <nav className="mb-4 flex flex-wrap gap-2">{statuses.map((s) => <LinkButton key={s} size="sm" href={href(s)} variant={status === s ? "primary" : "secondary"}>{s} · {count(s)}</LinkButton>)}</nav>}
    {!rows.length ? <EmptyState title={filtered ? "No matching orders" : total ? "No orders in this status" : "No orders yet"}
      body={filtered ? "Try a different date or search term." : "Orders appear here as customers check out."}
      action={total ? <LinkButton variant="secondary" href="/orders">All orders</LinkButton> : undefined} /> :
      board ? <>
      <p className="mb-2 text-xs text-muted sm:hidden">Swipe to see the next order stage →</p>
      <div className="order-board">{statuses.map((s,i) => {
        const cards = rows.filter((o) => o.status === s);
        return <section key={s} aria-label={s} className="min-w-0 space-y-2">
          <Link className="flex items-center gap-2 px-1 py-2 text-sm font-bold hover:underline" href={href(s)}>
            <span className={"size-2 rounded-full " + dots[i]} />{s}<span className="ml-auto rounded-full bg-surface-2 px-2 py-0.5 text-xs">{count(s)}</span>
          </Link>
          {!cards.length && <p className="rounded-xl border border-dashed border-line py-6 text-center text-xs text-muted">No orders</p>}
          {cards.map((o) => <Card key={o.id} className="order-card space-y-2 p-3 text-xs wrap-anywhere">
            <div className="flex items-center justify-between gap-1">{number(o)}{pack(o)}</div>
            <div><p className="text-sm font-bold">{o.name}</p><p className="mt-0.5 text-muted">{formatDateTime(o.createdAt)}</p></div>
            <p className="text-[13px] leading-snug sm:min-h-9">{items(o)}</p>
            <div className="flex flex-wrap items-center justify-between gap-1 border-t border-line pt-2"><span>{method(o)} · {o.mode.toUpperCase()}</span><b className="text-base tabular-nums">{formatINR(o.total)}</b></div>
            {s === "New" && o.utr && <p className="text-muted">Payment reference (UTR) {o.utr}</p>}
            <NextStep order={o} />
          </Card>)}
          {count(s) > cards.length && <LinkButton href={href(s)} variant="secondary" size="sm">View all {count(s)}</LinkButton>}
        </section>;
      })}</div></> : <>
      <Table className="order-table"><thead><tr>{["Pack","Order","Customer","Items","Method","Total","Next step"].map((s) => <Th key={s}>{s}</Th>)}</tr></thead>
        <tbody>{rows.map((o) => <tr key={o.id}>
          <Td label="Pack">{pack(o)}</Td>
          <Td label="Order"><div>{number(o)}<div className="text-xs text-muted">{formatDateTime(o.createdAt)}</div></div></Td>
          <Td label="Customer"><div className="wrap-anywhere">{o.name}<div className="text-xs text-muted">{o.phone}</div></div></Td>
          <Td label="Items" className="wrap-anywhere">{items(o)}</Td>
          <Td label="Method"><div className="wrap-anywhere">{method(o)} · {o.mode.toUpperCase()}<div className="text-xs text-muted">{o.utr}</div></div></Td>
          <Td label="Total" className="font-bold">{formatINR(o.total)}</Td>
          <Td label="Next step"><NextStep order={o}/></Td>
        </tr>)}</tbody>
      </Table>
      <div className="mt-4 flex gap-2">
        {page > 1 && <LinkButton href={href(status, page - 1)}>Previous</LinkButton>}
        {count(status) > page * 30 && <LinkButton href={href(status, page + 1)}>Next</LinkButton>}
      </div>
    </>}
  </>;
}
