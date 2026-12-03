import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { feedbackSummary, FEEDBACK_WINDOW_HOURS, MIN_RESPONSES, teacherFeedback, type FeedbackSummaryRow } from "@/server/feedback";
import { narrow } from "@/server/scope";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Class feedback" };
export const dynamic = "force-dynamic";

const DAYS = 30;

/**
 * Teachers see their own ratings by batch and subject; admins see per-batch and per-teacher summaries. Everything here is aggregated and anonymous:
 * a student answers within 48 hours of attendance being taken, and nobody on this side can see who.
 */
export default async function FeedbackPage() {
  const user = await requirePath("/feedback");
  const db = await getDb();
  if (user.role === "teacher") {
    const groups = await teacherFeedback(db, user.id, 90);
    return (
      <>
        <PageHeader title="Class feedback" subtitle={`Ratings from students who attended your classes, last 90 days. Anonymous; numbers appear once ${MIN_RESPONSES} students have answered.`} />
        {!groups.length ? (
          <EmptyState title="No feedback yet" body={`Students can rate a class for ${FEEDBACK_WINDOW_HOURS} hours after you take its attendance.`} />
        ) : (
          <div className="space-y-4" data-testid="teacher-feedback">
            {groups.map((g) => (
              <Card key={`${g.batchId}|${g.subject}`} className="p-5" data-testid="feedback-group">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h2 className="text-base font-bold">
                    {g.batchName}
                    {g.subject ? ` · ${g.subject}` : ""}
                  </h2>
                  <Badge tone="neutral">{g.count} {g.count === 1 ? "answer" : "answers"}</Badge>
                </div>
                {g.held ? (
                  <p className="mt-2 text-sm text-muted">Shown once at least {MIN_RESPONSES} students have answered, so no single answer can be traced.</p>
                ) : (
                  <>
                    <p className="tabular mt-2 text-3xl font-extrabold">
                      {g.average?.toFixed(1)} <span className="text-sm font-semibold text-muted">/ 5</span>
                    </p>
                    <p className="mt-1 text-xs text-muted">{g.distribution!.map((n, i) => `${i + 1}: ${n}`).join("   ")}</p>
                    {g.comments.length > 0 && (
                      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
                        {g.comments.map((c, i) => (
                          <li key={i} className="break-words">
                            {c}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </Card>
            ))}
          </div>
        )}
      </>
    );
  }
  const sum = await feedbackSummary(db, narrow(scopeOf(user), await selectedBranchId()), DAYS);
  return (
    <>
      <PageHeader title="Class feedback" subtitle={`Averages from the last ${DAYS} days, lowest first. No student names and no comments here.`} />
      <div className="grid gap-6 xl:grid-cols-2">
        <Table title="By batch" rows={sum.batches} testid="feedback-batches" />
        <Table title="By teacher" rows={sum.teachers} testid="feedback-teachers" />
      </div>
    </>
  );
}

function Table({ title, rows, testid }: { title: string; rows: FeedbackSummaryRow[]; testid: string }) {
  return (
    <section>
      <h2 className="mb-2 text-base font-extrabold">{title}</h2>
      {!rows.length ? (
        <EmptyState title="No feedback yet" />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid={testid}>
          {rows.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <p className="break-words text-sm font-bold">{r.name}</p>
                <p className="text-xs text-muted">{r.branchName}</p>
              </div>
              <p className="tabular text-lg font-extrabold">{r.average.toFixed(1)}</p>
              <p className="text-xs text-muted">
                {r.count} answers{r.low ? `, ${r.low} rated 1-2` : ""}
              </p>
              {r.count < MIN_RESPONSES && <Badge tone="warn">few answers</Badge>}
            </div>
          ))}
        </Card>
      )}
    </section>
  );
}
