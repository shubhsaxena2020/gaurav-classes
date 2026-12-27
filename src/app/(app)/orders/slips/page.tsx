import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { selectedOrders } from "@/server/store-orders";
import { PrintButton } from "@/components/fees-nav";
import { LinkButton } from "@/components/ui";

export default async function Slips({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const scope = scopeOf(await requirePath("/orders"));
  const { id } = await searchParams;
  const rows = await selectedOrders(await getDb(), scope, Array.isArray(id) ? id : id ? [id] : []);
  return <>
    <div className="no-print mb-4 flex gap-2"><LinkButton href="/orders" variant="secondary">Orders</LinkButton>{rows.length > 0 && <PrintButton label="Print packing slips" />}</div>
    {!rows.length && <p>Select at least one order to print.</p>}
    {rows.map((o) => <article className="mb-4 break-inside-avoid space-y-3 border border-dashed border-muted bg-surface p-6" key={o.id}>
      <h2 className="font-bold">Gaurav Classes · Packing slip · {o.number} · {o.status}</h2>
      <p>{o.name} · {o.phone}<br />{o.address || (o.lines.every((l) => l.batchId) ? "Digital access" : "Pick up at centre")}</p>
      {o.lines.map((l,i) => <p key={i}>□ {l.qty} × {l.name}</p>)}
    </article>)}
  </>;
}
