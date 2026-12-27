import { requireFamily } from "@/lib/family";
import { isDemoMode } from "@/db";
import { purchases } from "@/server/store-bills";
import { formatINR, formatDate } from "@/lib/money";
import { Badge, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { ChildSwitcher } from "@/components/child-switcher";

export default async function MyOrders() {
  const { db, ctx, kids } = await requireFamily("/shop");
  if (!ctx) return <EmptyState title="No student linked" />;
  const { mine, issued } = await purchases(db, ctx);
  return <>
    <ChildSwitcher kids={kids} selectedId={ctx.studentId} label="Child" />
    <PageHeader title="My orders" subtitle={ctx.name + (isDemoMode() ? " · Sample prices" : "")} actions={<LinkButton href="/shop">Store</LinkButton>} />
    <div className="grid gap-4 sm:grid-cols-2">
      {mine.map((o) => <Card className="space-y-2 p-4" key={o.id}>
        <div className="flex flex-wrap justify-between gap-2"><b>{o.number}</b><Badge tone="brand">{o.status}</Badge></div>
        <p className="text-sm">{o.lines.map((l) => l.qty + " × " + l.name).join(", ")}</p>
        <div className="flex items-center justify-between"><b>{formatINR(o.total)}</b>
          {issued.filter((b) => b.orderId === o.id).map((b) => <LinkButton variant="secondary" size="sm" key={b.id} href={"/shop/orders/" + b.id}>View bill</LinkButton>)}
        </div>
      </Card>)}
    </div>
    {!mine.length && <EmptyState title="No orders yet" />}
    <h2 className="my-5 text-lg font-bold">My bills</h2>
    {!issued.length && <EmptyState title="No bills yet" />}
    {issued.map((b) => <Card key={b.id} className="mb-2 flex flex-wrap items-center justify-between gap-3 p-4">
      <span>{formatDate(b.issuedOn)} · {b.number}</span><b>{b.credit || (b.reversedOn ? "Cancelled" : b.paid === b.total ? "Paid " + formatINR(b.total) : "Due " + formatINR(b.total - b.paid))}</b>
      <LinkButton href={"/shop/orders/" + b.id} size="sm" variant="secondary">Open</LinkButton>
    </Card>)}
  </>;
}
