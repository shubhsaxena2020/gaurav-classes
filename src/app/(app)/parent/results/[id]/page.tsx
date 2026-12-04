import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireFamily } from "@/lib/family";
import { studentResult } from "@/server/tests";
import { ResultView } from "@/components/family-views";

export const metadata: Metadata = { title: "Result" };
export const dynamic = "force-dynamic";

export default async function ParentResultPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { db, ctx, t } = await requireFamily("/parent");
  if (!ctx) notFound();
  // Only the linked child's own result, and only once the teacher has published results.
  const r = await studentResult(db, ctx, id);
  if (!r) notFound();
  return (
    <>
      <Link href="/parent/results" className="mb-3 inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> {t("results.title")}
      </Link>
      <h1 className="break-words text-xl font-extrabold tracking-tight">{r.test.title}</h1>
      <p className="mb-4 mt-1 break-words text-sm text-muted">
        {ctx.name} &middot; {r.test.batchName}
      </p>
      <ResultView r={r} t={t} />
    </>
  );
}
