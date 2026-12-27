import Link from "@/components/ui/link";
import { getDb, isDemoMode } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { statuses, modeSchema } from "@/lib/store";
import { formatINR } from "@/lib/money";
import { formatDateTime } from "@/lib/format";
import { orderPage } from "@/server/store-orders";
import { Button, EmptyState, Input, LinkButton, PageHeader, Select } from "@/components/ui";
import { Table, Td, Th } from "@/components/ui/table";

export default async function Orders({ searchParams }: { searchParams: Promise<Record<string,string>> }) {
  const scope = scopeOf(await requirePath("/orders"));
  const p = await searchParams;
  const { rows, counts, status, page } = await orderPage(await getDb(), scope, p);
  const count = (s: string) => counts.find((c) => c.status === s)?.n ?? 0;
  const href = (s: string, n = 1) => "/orders?" + new URLSearchParams({ ...p, status: s, page: String(n) });
  return <>
    <PageHeader title="Orders" subtitle={isDemoMode() ? "Sample orders and prices" : "Confirm payments and prepare orders."} actions={<><LinkButton variant="secondary" href="/products">Products</LinkButton><LinkButton href="/orders/reports">Sales reports</LinkButton></>} />
    <nav className="mb-4 flex flex-wrap gap-2">{statuses.map((s) => <LinkButton key={s} size="sm" href={href(s)} variant={status === s ? "primary" : "secondary"}>{s} · {count(s)}</LinkButton>)}</nav>
    <form className="mb-5 flex flex-wrap gap-2">
      <input type="hidden" name="status" value={status} />
      <Input name="q" className="min-w-40 flex-1" aria-label="Search orders" placeholder="Order number, name, phone or UTR" defaultValue={p.q} />
      <Select name="method" aria-label="Fulfilment" className="w-auto" defaultValue={p.method}><option value="">All methods</option><option value="pickup">Pick up</option><option value="delivery">Delivery</option></Select>
      <Select name="mode" aria-label="Payment mode" className="w-auto" defaultValue={p.mode}><option value="">All payments</option>{modeSchema.options.map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}</Select>
      <Button variant="secondary">Filter</Button>
    </form>
    {!rows.length ? <EmptyState title="No matching orders" /> : <form action="/orders/slips">
      <Table><thead><tr>{["Pack","Order","Customer","Items","Method","Payment","Total"].map((s) => <Th key={s}>{s}</Th>)}</tr></thead>
        <tbody>{rows.map((o) => <tr key={o.id}>
          <Td label="Pack"><input type="checkbox" name="id" aria-label={"Pack " + o.number} value={o.id} /></Td>
          <Td label="Order"><Link href={"/orders/" + o.id} className="font-bold text-brand">{o.number}</Link><div className="text-xs text-muted">{formatDateTime(o.createdAt)}</div></Td>
          <Td label="Customer">{o.name}<div className="text-xs text-muted">{o.phone}</div></Td>
          <Td label="Items">{o.lines.map((l) => l.qty + " × " + l.name).join(", ")}</Td>
          <Td label="Method">{o.address ? "Delivery" : o.lines.every((l) => l.batchId) ? "Online" : "Pick up"}</Td>
          <Td label="Payment">{o.mode.toUpperCase()}</Td><Td label="Total" className="font-bold">{formatINR(o.total)}</Td>
        </tr>)}</tbody>
      </Table>
      <div className="mt-4 flex flex-wrap gap-2"><Button variant="secondary">Print selected slips</Button>
        {page > 1 && <LinkButton href={href(status, page - 1)}>Previous</LinkButton>}
        {count(status) > page * 30 && <LinkButton href={href(status, page + 1)}>Next</LinkButton>}
      </div>
    </form>}
  </>;
}
