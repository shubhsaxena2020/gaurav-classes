import { notFound } from "next/navigation";
import { isDemoMode } from "@/db";
import { requireFamily } from "@/lib/family";
import { familyScopeOf } from "@/server/ledger";
import { billById } from "@/server/store-bills";
import { centre } from "@/server/store-products";
import { BillPaper } from "@/components/store/bill-paper";
import { LinkButton } from "@/components/ui";

export default async function FamilyBill({ params }: { params: Promise<{ id: string }> }) {
  const { user, db, ctx } = await requireFamily("/shop");
  if (!ctx) notFound();
  const bill = await billById(db,ctx,(await params).id);
  if (!bill) notFound();
  return <>
    <LinkButton className="no-print mb-4" href="/shop/orders" variant="secondary">My orders</LinkButton>
    <BillPaper bill={bill} payee={await centre(db,familyScopeOf(ctx,user.id))} demo={isDemoMode() || process.env.DEMO_PILOT === "1"} />
  </>;
}
