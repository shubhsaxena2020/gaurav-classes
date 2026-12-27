import { notFound } from "next/navigation";
import { getDb, isDemoMode } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatINR } from "@/lib/money";
import { formatDateTime } from "@/lib/format";
import { selectedOrders } from "@/server/store-orders";
import { forOrder } from "@/server/store-reports";
import { OrderActions } from "@/components/store/staff";
import { Badge, Card, LinkButton, PageHeader } from "@/components/ui";

export default async function OrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const scope = scopeOf(await requirePath("/orders"));
  const db = await getDb();
  const [o] = await selectedOrders(db, scope, [(await params).id]);
  if (!o) notFound();
  const bill = await forOrder(db, scope, o.id);
  const message = "Gaurav Classes · Order " + o.number + " · " + o.status + " · " + formatINR(o.total);
  return <>
    <PageHeader title={o.number} subtitle={isDemoMode() ? "Sample order" : undefined} actions={<>
      <LinkButton variant="ghost" href="/orders">All orders</LinkButton>
      <LinkButton variant="secondary" href={"/orders/slips?id=" + o.id}>Packing slip</LinkButton>
      {bill && <LinkButton href={"/bills/" + bill.id}>View bill {bill.number}</LinkButton>}
    </>} />
    <div className="grid items-start gap-5 lg:grid-cols-[1.5fr_1fr]">
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap justify-between gap-3"><h2 className="text-lg font-bold">{o.name} · {o.phone}</h2><Badge tone="brand">{o.status}</Badge></div>
        <p className="wrap-anywhere">{o.address || (o.lines.every((l) => l.batchId) ? "Digital access" : "Pick up at the centre")}</p>
        {o.lines.map((l,i) => <div key={i} className="flex justify-between gap-2 border-t border-line pt-3"><span>{l.qty} × {l.name}</span><span>{formatINR(l.price * l.qty)}</span></div>)}
        <div className="flex flex-wrap justify-between gap-3 border-t border-line pt-3 font-bold"><span>{o.mode.toUpperCase()}{o.utr && " · UTR " + o.utr}</span><span>{formatINR(o.total)}</span></div>
        <a href={"https://wa.me/91" + o.phone + "?text=" + encodeURIComponent(message)} target="_blank" rel="noreferrer" className="inline-block font-semibold text-brand">Message on WhatsApp</a>
        {o.reason && <p className="text-bad">{o.reason}</p>}
      </Card>
      <Card className="space-y-5 p-5">
        <h2 className="font-bold">Order timeline</h2>
        <ol className="ml-1 border-l border-line">{o.timeline.map((t) => <li key={t.status} className="relative flex flex-wrap justify-between gap-2 pb-3 pl-4 text-sm"><span className="absolute top-1 -left-[5px] size-2.5 rounded-full bg-brand" /><b>{t.status}</b><span className="text-muted">{formatDateTime(new Date(t.at))}</span></li>)}</ol>
        <OrderActions key={o.status} order={o} />
      </Card>
    </div>
  </>;
}
