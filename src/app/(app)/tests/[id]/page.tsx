import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ArrowLeft, BarChart3, Pencil } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { publishResultsAction, removeTestAction, testPublishAction } from "@/actions/tests";
import { getTestForStaff } from "@/server/tests";
import { fmtMarks, TYPE_LABEL } from "@/server/tests-core";
import { ActionForm, Badge, Button, Card, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Test" };
export const dynamic = "force-dynamic";

export default async function TestPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/tests");
  const { id } = await params;
  let d: Awaited<ReturnType<typeof getTestForStaff>>;
  try {
    d = await getTestForStaff(await getDb(), scopeOf(user), id);
  } catch (e) {
    if (e instanceof AuthzError || e instanceof UserError) notFound();
    throw e;
  }
  const { test, batch, phase, questions, attempts } = d;
  const max = questions.reduce((s, q) => s + q.marks, 0);
  const tone = { draft: "neutral", upcoming: "brand", open: "ok", closed: "warn" } as const;
  const label = { draft: "Draft (students cannot see it)", upcoming: "Published, opens later", open: "Open now", closed: "Window closed" } as const;
  return (
    <>
      <Link href="/tests" className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> Tests
      </Link>
      <PageHeader
        title={test.title}
        subtitle={`${batch.name} (${batch.branchName}) · ${questions.length} questions · ${fmtMarks(max)} marks · ${test.durationMin} minutes`}
        actions={
          <>
            {test.status === "draft" && attempts === 0 && (
              <LinkButton href={`/tests/${test.id}/edit`} variant="secondary">
                <Pencil className="size-4" aria-hidden /> Edit draft
              </LinkButton>
            )}
            {attempts > 0 && (
              <LinkButton href={`/tests/${test.id}/results`} variant="secondary">
                <BarChart3 className="size-4" aria-hidden /> Results
              </LinkButton>
            )}
          </>
        }
      />
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <Badge tone={tone[phase]}>{label[phase]}</Badge>
        {test.resultsPublishedAt && <Badge tone="ok">Results published</Badge>}
        <span className="text-sm text-muted">
          Window: {formatDateTime(test.startsAt)} to {formatDateTime(test.endsAt)} (India time) &middot; {attempts} attempt(s)
        </span>
      </div>

      <div className="mb-6 flex flex-wrap gap-2">
        {test.status === "draft" ? (
          <ActionForm action={testPublishAction} success="Test updated">
            <input type="hidden" name="id" value={test.id} />
            <input type="hidden" name="mode" value="publish" />
            <Button type="submit" data-testid="publish-test">
              Publish test to students
            </Button>
          </ActionForm>
        ) : (
          attempts === 0 && (
            <ActionForm action={testPublishAction} success="Test updated">
              <input type="hidden" name="id" value={test.id} />
              <input type="hidden" name="mode" value="unpublish" />
              <Button type="submit" variant="secondary">
                Hide from students
              </Button>
            </ActionForm>
          )
        )}
        {test.status === "published" && phase === "closed" && (
          <ActionForm action={publishResultsAction} success="Results published">
            <input type="hidden" name="id" value={test.id} />
            <input type="hidden" name="mode" value={test.resultsPublishedAt ? "hide" : "publish"} />
            <Button type="submit" variant={test.resultsPublishedAt ? "secondary" : "primary"} data-testid="publish-results">
              {test.resultsPublishedAt ? "Hide results" : "Publish results to students"}
            </Button>
          </ActionForm>
        )}
        {test.status === "published" && phase !== "closed" && <p className="self-center text-sm text-muted">Results can be published after the window closes.</p>}
        {attempts === 0 && (
          <ActionForm action={removeTestAction} success="Test removed" confirm={{ title: "Delete this test?", body: "It has no attempts yet. This cannot be undone.", label: "Delete test" }}>
            <input type="hidden" name="id" value={test.id} />
            <Button type="submit" variant="ghost">
              Delete test
            </Button>
          </ActionForm>
        )}
      </div>

      <h2 className="mb-3 text-base font-bold">Questions</h2>
      <Card className="divide-y divide-line overflow-hidden">
        {questions.map((q) => (
          <div key={q.id} className="px-5 py-4">
            <p className="whitespace-pre-wrap break-words text-sm font-semibold">
              {q.ord}. {q.body}
            </p>
            {q.type === "numeric" ? (
              <p className="mt-1 text-sm font-semibold text-ok">
                Answer: {(q.answer as { value: number }).value}
                {(q.answer as { tolerance: number }).tolerance ? ` (plus or minus ${(q.answer as { tolerance: number }).tolerance})` : ""}
              </p>
            ) : (
              <ol className="mt-1 space-y-0.5 text-sm text-muted">
                {(q.options as string[]).map((o, i) => {
                  const right = (q.answer as { options: number[] }).options.includes(i);
                  return (
                    <li key={i} className={right ? "font-semibold text-ok" : undefined}>
                      {String.fromCharCode(65 + i)}. {o}
                      {right && " (right)"}
                    </li>
                  );
                })}
              </ol>
            )}
            <p className="mt-1.5 text-xs text-muted">
              {q.subjectName} / {q.chapter || "General"} &middot; {TYPE_LABEL[q.type]} &middot; +{fmtMarks(q.marks)} / -{fmtMarks(q.negative)}
            </p>
          </div>
        ))}
      </Card>
    </>
  );
}
