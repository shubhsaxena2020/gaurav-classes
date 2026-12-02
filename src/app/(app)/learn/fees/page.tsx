import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireFamily } from "@/lib/family";
import { feeView } from "@/server/family";
import { FeesView } from "@/components/family-views";
import { EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "Fees" };
export const dynamic = "force-dynamic";

export default async function StudentFeesPage() {
  const { user, db, ctx, t, locale } = await requireFamily("/learn");
  if (user.role !== "student") redirect("/fees");
  return (
    <>
      <h1 className="mb-5 text-2xl font-extrabold tracking-tight">{t("fees.title")}</h1>
      {ctx ? <FeesView fee={await feeView(db, ctx, user.id)} t={t} locale={locale} /> : <EmptyState title={t("home.notEnrolled")} body={t("home.notEnrolledBody")} />}
    </>
  );
}
