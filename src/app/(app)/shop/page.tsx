import { isDemoMode } from "@/db";
import { requireFamily } from "@/lib/family";
import { familyScopeOf } from "@/server/ledger";
import { catalogue } from "@/server/store-products";
import { Catalogue } from "@/components/store/catalogue";
import { EmptyState } from "@/components/ui";

export default async function Shop() {
  const { user, db, ctx } = await requireFamily("/shop");
  if (!ctx) return <EmptyState title="No student linked" />;
  const { branch, items } = await catalogue(db, familyScopeOf(ctx, user.id));
  return <Catalogue items={items} payee={branch} token={crypto.randomUUID()} demo={isDemoMode() || process.env.DEMO_PILOT === "1"} viewer={{ id: ctx.studentId, name: ctx.name, phone: ctx.phone }} />;
}
