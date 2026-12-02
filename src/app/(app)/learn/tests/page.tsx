import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireFamily } from "@/lib/family";
import { studentTests } from "@/server/tests";
import { TestCard } from "@/components/family-views";
import { EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "Tests" };
export const dynamic = "force-dynamic";

export default async function StudentTestsPage() {
  const { user, db, ctx, t, locale } = await requireFamily("/learn");
  if (user.role !== "student") redirect("/tests");
  const list = ctx ? await studentTests(db, ctx) : [];
  const rank = { open: 0, in_progress: 0, upcoming: 1, submitted: 2, results: 3, missed: 4 } as const;
  const sorted = [...list].sort((a, b) => rank[a.state] - rank[b.state] || b.startsAt.getTime() - a.startsAt.getTime());
  return (
    <>
      <h1 className="text-2xl font-extrabold tracking-tight">{t("tests.title")}</h1>
      <p className="mb-5 mt-1 text-sm text-muted">{t("tests.subtitle")}</p>
      {!sorted.length ? (
        <EmptyState title={t("tests.none")} body={t("tests.noneBody")} />
      ) : (
        <div className="space-y-3">
          {sorted.map((x) => (
            <TestCard key={x.id} test={x} href={`/learn/tests/${x.id}`} t={t} locale={locale} />
          ))}
        </div>
      )}
    </>
  );
}
