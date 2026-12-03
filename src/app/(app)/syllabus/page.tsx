import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { planOverview } from "@/server/syllabus";
import { narrow } from "@/server/scope";
import { Pager } from "@/components/pager";
import { Bar } from "@/components/ui-parts";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Syllabus plan" };
export const dynamic = "force-dynamic";

export default async function SyllabusPage({ searchParams }: { searchParams: Promise<{ after?: string; behind?: string }> }) {
  const user = await requirePath("/syllabus");
  const sp = await searchParams;
  const behindOnly = sp.behind === "1";
  const page = await planOverview(await getDb(), narrow(scopeOf(user), await selectedBranchId()), { cursor: sp.after, behindOnly });
  return (
    <>
      <PageHeader
        title="Syllabus plan"
        subtitle="Units with target dates for each batch. Progress is units covered; a batch is behind when a unit is past its target date and not covered."
        actions={
          <a href={behindOnly ? "/syllabus" : "/syllabus?behind=1"} className="text-sm font-bold text-brand hover:underline" data-testid="toggle-behind">
            {behindOnly ? "Show all batches" : "Only batches behind plan"}
          </a>
        }
      />
      {!page.rows.length ? (
        <EmptyState title={behindOnly ? "No batch is behind plan" : "No batches"} />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="syllabus-list">
          {page.rows.map((r) => (
            <a key={r.batchId} href={`/syllabus/${r.batchId}`} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 hover:bg-brand-tint/40" data-testid="syllabus-row">
              <div className="min-w-0 flex-1 basis-56">
                <p className="break-words text-sm font-bold">{r.batchName}</p>
                <p className="text-xs text-muted">{r.branchName}</p>
              </div>
              {r.total === 0 ? (
                <span className="text-xs text-muted">No plan yet</span>
              ) : (
                <>
                  <div className="w-40">
                    <Bar percent={r.percent} tone={r.behind ? "bad" : "ok"} label={`${r.batchName} covered`} />
                  </div>
                  <p className="tabular w-44 text-xs text-muted">
                    {r.percent}% covered, plan {r.plannedPercent}% ({r.covered}/{r.total})
                  </p>
                  {r.behind && <Badge tone="bad">Behind by {r.overdue}</Badge>}
                </>
              )}
            </a>
          ))}
        </Card>
      )}
      <Pager path="/syllabus" after={sp.after} next={page.next} />
    </>
  );
}
