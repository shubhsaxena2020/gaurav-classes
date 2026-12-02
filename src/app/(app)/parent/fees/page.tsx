import type { Metadata } from "next";
import { requireFamily } from "@/lib/family";
import { feeView } from "@/server/family";
import { FeesView } from "@/components/family-views";
import { ChildSwitcher } from "@/components/child-switcher";
import { EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "Fees" };
export const dynamic = "force-dynamic";

export default async function ParentFeesPage() {
  const { user, db, ctx, kids, t, locale } = await requireFamily("/parent");
  if (!ctx) return <EmptyState title={t("parent.noChild")} body={t("parent.noChildBody")} />;
  return (
    <>
      <ChildSwitcher kids={kids} selectedId={ctx.studentId} label={t("parent.child")} />
      <h1 className="mb-1 text-2xl font-extrabold tracking-tight">{t("fees.title")}</h1>
      <p className="mb-5 break-words text-sm font-semibold text-muted">{ctx.name}</p>
      <FeesView fee={await feeView(db, ctx, user.id)} t={t} locale={locale} />
    </>
  );
}
