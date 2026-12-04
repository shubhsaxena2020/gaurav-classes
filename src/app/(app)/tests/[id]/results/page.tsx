import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { testResults } from "@/server/tests";
import { fmtMarks } from "@/server/tests-core";
import { Bar } from "@/components/family-views";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Test results" };
export const dynamic = "force-dynamic";

export default async function TestResultsPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/tests");
  const { id } = await params;
  let r: Awaited<ReturnType<typeof testResults>>;
  try {
    r = await testResults(await getDb(), scopeOf(user), id);
  } catch (e) {
    if (e instanceof AuthzError || e instanceof UserError) notFound();
    throw e;
  }
  return (
    <>
      <Link href={`/tests/${r.test.id}`} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> {r.test.title}
      </Link>
      <PageHeader title="Results" subtitle={`${r.test.title} · ${r.batch.name} (${r.batch.branchName})`} actions={r.test.resultsPublishedAt ? <Badge tone="ok">Published to students</Badge> : <Badge tone="warn">Not published yet</Badge>} />

      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        {[
          ["Submitted", String(r.rows.length)],
          ["Not attempted", String(r.notAttempted)],
          ["Average", `${fmtMarks(r.average)} / ${fmtMarks(r.max)}`],
          ["Top score", r.rows.length ? `${fmtMarks(r.rows[0].score)} / ${fmtMarks(r.max)}` : "-"],
        ].map(([k, v]) => (
          <Card key={k} className="p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-muted">{k}</p>
            <p className="tabular mt-1 text-2xl font-extrabold">{v}</p>
          </Card>
        ))}
      </div>

      {!r.rows.length ? (
        <EmptyState title="No submitted attempts yet" body="Ranks and analysis appear once students submit." />
      ) : (
        <>
          <h2 className="mb-3 text-base font-bold">Ranks in the batch</h2>
          <Card className="mb-8 overflow-x-auto" data-testid="rank-table">
            <table className="w-full min-w-[34rem] text-sm">
              <thead>
                <tr className="border-b border-line bg-background/60 text-left text-xs font-bold uppercase tracking-wide text-muted">
                  <th className="px-4 py-2.5">Rank</th>
                  <th className="px-4 py-2.5">Student</th>
                  <th className="px-4 py-2.5 text-right">Marks</th>
                  <th className="px-4 py-2.5 text-right">Right</th>
                  <th className="px-4 py-2.5 text-right">Wrong</th>
                  <th className="px-4 py-2.5 text-right">Skipped</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.rows.map((x) => (
                  <tr key={x.attemptId} data-testid="rank-row">
                    <td className="tabular px-4 py-2.5 font-extrabold">{x.rank}</td>
                    <td className="px-4 py-2.5 font-semibold">{x.name}</td>
                    <td className="tabular px-4 py-2.5 text-right font-bold">
                      {fmtMarks(x.score)} <span className="font-normal text-muted">/ {fmtMarks(r.max)}</span>
                    </td>
                    <td className="tabular px-4 py-2.5 text-right text-ok">{x.correct}</td>
                    <td className="tabular px-4 py-2.5 text-right text-bad">{x.wrong}</td>
                    <td className="tabular px-4 py-2.5 text-right text-muted">{x.skipped}</td>
                    <td className="px-4 py-2.5 text-right">{x.auto && <Badge tone="warn">auto-submitted</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>

          <div className="grid gap-6 lg:grid-cols-2">
            <section>
              <h2 className="mb-1 text-base font-bold">Topic-wise performance (whole batch)</h2>
              <p className="mb-3 text-xs text-muted">Marks obtained over marks available per topic. Weakest topics first.</p>
              <Card className="divide-y divide-line" data-testid="topic-analysis">
                {r.topics.map((t) => (
                  <div key={`${t.subject}-${t.chapter}`} className="px-4 py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="text-sm font-semibold">
                        {t.chapter} <span className="text-xs font-normal text-muted">{t.subject}</span>
                      </p>
                      <p className="tabular text-sm font-bold">{t.percent}%</p>
                    </div>
                    <div className="mt-1.5">
                      <Bar percent={t.percent} tone={t.percent >= 70 ? "ok" : t.percent >= 40 ? "warn" : "bad"} label={t.chapter} />
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      {t.correct} right, {t.wrong} wrong, {t.skipped} skipped across {t.questions} answers
                    </p>
                  </div>
                ))}
              </Card>
            </section>
            <section>
              <h2 className="mb-1 text-base font-bold">Question by question</h2>
              <p className="mb-3 text-xs text-muted">How many students got each question right.</p>
              <Card className="divide-y divide-line">
                {r.questions.map((q) => {
                  const total = q.correct + q.wrong + q.skipped;
                  return (
                    <div key={q.id} className="px-4 py-3">
                      <p className="break-words text-sm font-semibold">
                        {q.ord}. {q.body.length > 90 ? `${q.body.slice(0, 90)}...` : q.body}
                      </p>
                      <div className="mt-1.5">
                        <Bar percent={total ? (q.correct / total) * 100 : 0} tone="ok" label={`Question ${q.ord}`} />
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        {q.correct} right, {q.wrong} wrong, {q.skipped} skipped
                      </p>
                    </div>
                  );
                })}
              </Card>
            </section>
          </div>
        </>
      )}
    </>
  );
}
