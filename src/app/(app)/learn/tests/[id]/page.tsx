import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requireFamily } from "@/lib/family";
import { fmtDateTime } from "@/lib/i18n";
import { startAttemptAction } from "@/actions/tests";
import { attemptPaper, markingOf, studentResult, studentTests } from "@/server/tests";
import { fmtMarks } from "@/server/tests-core";
import { AttemptRunner } from "@/components/attempt-runner";
import { ResultView } from "@/components/family-views";
import { practiceHistory, practicePaper, submittedPace } from "@/server/practice";
import { Pace, PracticeReview } from "@/components/practice-review";
import { ActionForm, Badge, Button, Card } from "@/components/ui";

export const metadata: Metadata = { title: "Test" };
export const dynamic = "force-dynamic";

export default async function StudentTestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ attempt?: string }> }) {
  const { id } = await params;
  const { attempt } = await searchParams;
  const { user, db, ctx, t, locale } = await requireFamily("/learn");
  if (user.role !== "student") redirect(`/tests/${id}`);
  if (!ctx) notFound();
  const now = new Date();
  // The list is already limited to published tests of the student's own active batches, so anything else is a 404.
  const row = (await studentTests(db, ctx, now)).find((x) => x.id === id);
  if (!row) notFound();

  const back = (
    <Link href="/learn/tests" className="mb-3 inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
      <ArrowLeft className="size-4" aria-hidden /> {t("tests.back")}
    </Link>
  );
  const head = (
    <div className="mb-4">
      <h1 className="break-words text-xl font-extrabold tracking-tight">{row.title}</h1>
      <p className="mt-1 text-sm text-muted">
        {row.batchName} &middot; {t("tests.questions", { n: row.questions })} &middot; {t("tests.minutes", { n: row.durationMin })}
      </p>
    </div>
  );

  const practice = row.state === "results" && !!attempt;
  const openRun = practice ? await practicePaper(db, ctx, id, now) : null;
  if (row.state === "results" && (!openRun || openRun.attemptId !== attempt)) {
    const r = await studentResult(db, ctx, id, now);
    if (!r) notFound();
    const data = await practiceHistory(db, ctx, id, now);
    const index = Math.max(0, data.history.findIndex(a => a.id === attempt));
    return (
      <>
        {back}
        {head}
        <PracticeReview data={data} index={index} official={r} />
        <ResultView r={index ? { ...r, ...data.history[index] } : r} t={t} practice={index > 0} />
      </>
    );
  }

  if (row.state === "in_progress" || openRun) {
    const paper = openRun ?? await attemptPaper(db, ctx, id, now);
    if (!paper) redirect(`/learn/tests/${id}`); // the attempt just expired and was closed; the page now shows the submitted state
    return (
      <AttemptRunner
        key={paper.attemptId}
        practice={practice}
        elapsedMs={paper.elapsedMs}
        attemptId={paper.attemptId}
        title={paper.test.title}
        questions={paper.questions}
        saved={paper.saved}
        deadlineAt={paper.deadlineAt.getTime()}
        serverNow={paper.serverNow.getTime()}
        labels={{
          timeLeft: t("attempt.timeLeft"),
          question: t("attempt.question"),
          marks: t("attempt.marks"),
          single: t("attempt.single"),
          multi: t("attempt.multi"),
          numeric: t("attempt.numeric"),
          numericPlaceholder: t("attempt.numericPlaceholder"),
          prev: t("attempt.prev"),
          next: t("attempt.next"),
          clear: t("attempt.clear"),
          saved: t("attempt.saved"),
          saving: t("attempt.saving"),
          saveFailed: t("attempt.saveFailed"),
          submit: t("attempt.submit"),
          confirm: t("attempt.confirm"),
          answered: t("attempt.answered"),
          timeUp: t("attempt.timeUp"),
          palette: t("attempt.palette"),
        }}
      />
    );
  }

  const m = row.state === "open" ? await markingOf(db, ctx, id) : null;
  const marks = m ? { marks: fmtMarks(m.marks), neg: fmtMarks(m.negative) } : null;

  return (
    <>
      {back}
      {head}
      {row.state === "submitted" && (
        <Card className="p-5" data-testid="waiting-results">
          <Badge tone="ok">{t("tests.state.submitted")}</Badge>
          <h2 className="mt-3 text-base font-bold">{t("tests.waitingResults")}</h2>
          <p className="mt-1 text-sm text-muted">{t("tests.waitingResultsBody")}</p>
          <Pace rows={await submittedPace(db, ctx, id, now)} />
        </Card>
      )}
      {row.state === "missed" && (
        <Card className="p-5">
          <Badge tone="bad">{t("tests.state.missed")}</Badge>
          <p className="mt-3 text-sm text-muted">{t("tests.missedBody")}</p>
        </Card>
      )}
      {row.state === "upcoming" && (
        <Card className="p-5">
          <Badge>{t("tests.state.upcoming")}</Badge>
          <p className="mt-3 text-sm text-muted">{t("tests.notStartedBody", { date: fmtDateTime(row.startsAt, locale) })}</p>
        </Card>
      )}
      {row.state === "open" && (
        <Card className="p-5">
          <p className="text-xs font-semibold text-muted">{t("tests.openUntil", { date: fmtDateTime(row.endsAt, locale) })}</p>
          <h2 className="mt-3 text-base font-bold">{t("tests.rules")}</h2>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-muted">
            <li>{t("tests.rule1")}</li>
            <li>{t("tests.rule2")}</li>
            {marks && <li>{t("tests.rule3", marks)}</li>}
          </ul>
          <ActionForm action={startAttemptAction} success="Starting the test" className="mt-5">
            <input type="hidden" name="testId" value={row.id} />
            <Button type="submit" size="lg" className="h-12 w-full" data-testid="start-test">
              {t("tests.start")}
            </Button>
          </ActionForm>
        </Card>
      )}
    </>
  );
}

