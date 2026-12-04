import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { markReviewedAction } from "@/actions/assistant";
import { testPublishAction } from "@/actions/tests";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { isUuid } from "@/server/access";
import { getReviewTest } from "@/server/ai/testgen/review";
import { fmtMarks } from "@/server/tests-core";
import { EditQuestionForm } from "@/components/generator-forms";
import { ActionForm, Badge, Button, Card, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Review generated test" };
export const dynamic = "force-dynamic";

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePath("/tests");
  if (!isUuid(id)) notFound();
  let data;
  try {
    data = await getReviewTest(await getDb(), scopeOf(user), id);
  } catch (e) {
    if (e instanceof UserError || e instanceof AuthzError) notFound();
    throw e;
  }
  const { test, rows, run, flagged } = data;
  const draft = test.status === "draft";
  const letter = (i: number) => "ABCDEF"[i] ?? "?";
  const answerText = (q: (typeof rows)[number]) => (q.type === "numeric" ? String((q.answer as { value: number }).value) : (q.answer as { options: number[] }).options.map(letter).join(", "));
  return (
    <>
      <PageHeader
        title={test.title}
        subtitle={`${rows.length} questions. Check every flagged question, then publish. Students see nothing until you publish.`}
        actions={
          <>
            <LinkButton href={`/tests/generator/${test.id}/print`} variant="secondary" target="_blank">
              Print paper
            </LinkButton>
            <LinkButton href={`/tests/generator/${test.id}/print?key=1`} variant="secondary" target="_blank">
              Answer key
            </LinkButton>
            <LinkButton href={`/tests/${test.id}`} variant="secondary">
              Test settings
            </LinkButton>
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2" data-testid="gen-summary">
        <Badge tone="brand">AI-generated draft</Badge>
        <Badge tone={flagged ? "warn" : "ok"} data-testid="gen-flagged-count">
          {flagged} flagged
        </Badge>
        {run && (
          <span className="text-xs text-muted">
            Flag rate {Math.round(((run.stats as { flagRate?: number })?.flagRate ?? 0) * 100)}% &middot; {(run.stats as { calls?: number })?.calls ?? 0} model calls
          </span>
        )}
      </div>
      {draft ? (
        <div className="mb-6">
          <ActionForm action={testPublishAction} success="Test published">
            <input type="hidden" name="id" value={test.id} />
            <input type="hidden" name="mode" value="publish" />
            <Button type="submit" disabled={flagged > 0} data-testid="gen-publish">
              Publish test to students
            </Button>
          </ActionForm>
          {flagged > 0 && <p className="mt-2 text-sm text-warn">Resolve the {flagged} flagged question(s) first: edit it or mark it as checked.</p>}
        </div>
      ) : (
        <p className="mb-6 text-sm font-medium text-ok" data-testid="gen-published">
          This test is published.
        </p>
      )}
      <div className="space-y-4">
        {rows.map((q) => (
          <Card key={q.id} className={`p-4 ${q.flagged ? "border-warn" : ""}`} data-testid="gen-question" data-flagged={q.flagged || undefined}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="font-bold">Q{q.ord + 1 > rows.length ? q.ord : q.ord + 1}</span>
              {q.aiGenerated && <Badge tone="brand">AI</Badge>}
              {q.flagged ? <Badge tone="warn">Needs your check</Badge> : <Badge tone="ok">No issue found</Badge>}
              <span className="text-xs text-muted">
                {fmtMarks(q.marks)} marks{q.negative ? `, -${fmtMarks(q.negative)} wrong` : ""}
              </span>
            </div>
            <p className="whitespace-pre-wrap text-sm font-medium">{q.body}</p>
            {q.options.length > 0 && (
              <ol className="mt-2 space-y-0.5 text-sm">
                {q.options.map((o, i) => (
                  <li key={i}>
                    {letter(i)}. {o}
                  </li>
                ))}
              </ol>
            )}
            <p className="mt-2 text-sm">
              <span className="font-semibold">Answer:</span> {answerText(q)}
            </p>
            {q.explanation && <p className="mt-1 text-sm text-muted">{q.explanation}</p>}
            {q.flagReasons.length > 0 && (
              <ul className="mt-2 list-disc space-y-0.5 rounded-lg bg-warn-tint py-2 pl-7 pr-3 text-xs font-medium text-warn" data-testid="gen-flag-reasons">
                {q.flagReasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            )}
            {q.difficultyNote && <p className="mt-1 text-xs text-muted">Difficulty: {q.difficultyNote}</p>}
            {q.sources.length > 0 && (
              <p className="mt-1 text-xs text-muted">
                Based on: {q.sources.map((s) => [s.title || s.label, s.year, s.page ? `p.${s.page}` : ""].filter(Boolean).join(" ")).join("; ")}
              </p>
            )}
            {draft && (
              <details className="mt-3">
                <summary className="cursor-pointer text-sm font-semibold text-brand">Edit this question</summary>
                <EditQuestionForm testId={test.id} q={{ id: q.id, type: q.type === "numeric" ? "numeric" : "mcq_single", body: q.body, options: q.options, answer: q.type === "numeric" ? answerText(q) : letter((q.answer as { options: number[] }).options[0] ?? 0), explanation: q.explanation }} />
              </details>
            )}
            {draft && q.flagged && (
              <ActionForm action={markReviewedAction} success="Marked as checked" className="mt-2">
                <input type="hidden" name="testId" value={test.id} />
                <input type="hidden" name="id" value={q.id} />
                <Button size="sm" variant="secondary" type="submit" data-testid="mark-reviewed">
                  I checked it, it is correct
                </Button>
              </ActionForm>
            )}
          </Card>
        ))}
      </div>
    </>
  );
}
