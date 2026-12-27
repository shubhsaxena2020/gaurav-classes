import { notFound } from "next/navigation";
import { getDb, isDemoMode } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { todayIST } from "@/lib/money";
import { catalogue } from "@/server/store-products";
import { billById } from "@/server/store-bills";
import { BillEditor } from "@/components/store/bill-editor";
import { LinkButton, PageHeader } from "@/components/ui";

export default async function Bills({ searchParams }: { searchParams: Promise<{ copy?: string }> }) {
  const scope = scopeOf(await requirePath("/bills"));
  const db = await getDb();
  const { items, branch } = await catalogue(db, scope);
  const { copy } = await searchParams;
  const original = copy ? await billById(db, scope, copy) : null;
  if (copy && !original) notFound();
  const products = items.filter((p) => p.active).map(({ id, name, price, stock, batchId, kind }) => ({ id, name, price, stock, batchId, kind }));
  return <>
    <PageHeader title={copy ? "Duplicate bill" : "New bill"} subtitle={copy ? "Review prices and payment. Select any current fee instalment again." : "Find a student or use a walk-in name. Press Enter to add the first matching item."}
      actions={<>{scope.role === "super_admin" && <LinkButton href="/centre" variant="ghost">Settings</LinkButton>}<LinkButton href="/orders/reports?kind=unpaid" variant="ghost">Unpaid bills</LinkButton><LinkButton variant="secondary" href="/bills/history">Bill history</LinkButton></>} />
    <BillEditor key={copy || "new"} copy={original} day={todayIST()} token={crypto.randomUUID()} payee={branch} demo={isDemoMode() || process.env.DEMO_PILOT === "1"} gstin={branch.gstin} products={products} />
  </>;
}
