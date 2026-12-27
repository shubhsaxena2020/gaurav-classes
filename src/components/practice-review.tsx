import { RotateCcw } from "lucide-react";
import { startPracticeAction } from "@/actions/tests";
import { compareAttempts, type practiceHistory } from "@/server/practice";
import type { studentResult } from "@/server/tests";
import { fmtMarks } from "@/server/tests-core";
import { cn } from "@/lib/utils";
import { ActionForm, Button, Card } from "@/components/ui";
import Link from "@/components/ui/link";

type Official = NonNullable<Awaited<ReturnType<typeof studentResult>>>;
type Data = Awaited<ReturnType<typeof practiceHistory>>;
const list = (ords: number[]) => ords.map(n => "Q" + n).join(", ") || "None";

export function PracticeReview({ data: { history, active }, index, official }: { data: Data; index: number; official: Official }) {
  const testId = official.test.id;
  const right = index || history.length - 1;
  const diff = right ? compareAttempts(history[right - 1], history[right]) : null;
  return (
    <Card className="mb-4 space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">Practice & progress</h2>
          <p className="mt-1 text-sm text-muted">Official · {fmtMarks(official.score)}/{fmtMarks(official.max)} marks · Rank {official.rank} of {official.participants}</p>
        </div>
        <ActionForm action={startPracticeAction} success="Opening practice">
          <input type="hidden" name="testId" value={testId} />
          <Button type="submit"><RotateCcw className="size-4" aria-hidden />{active ? "Resume practice" : "Retake test"}</Button>
        </ActionForm>
      </div>
      <p className="text-sm text-muted">Same time limit and marking rules. Practice never changes your official result.</p>
      {diff && <>
        <nav aria-label="Review an attempt" className="flex flex-wrap gap-2">
          {history.map((a, i) => <Link key={a.id} href={`/learn/tests/${testId}?attempt=${a.id}`} aria-current={index === i ? "page" : undefined}
            className={cn("rounded-xl border px-3 py-2 text-sm font-semibold", index === i ? "border-brand bg-brand-tint text-brand" : "border-line hover:border-brand")}>
            {i ? "Practice " + i : "Official"}
          </Link>)}
        </nav>
        <div className="grid grid-cols-2 gap-3">
          {[right - 1, right].map(i => {
            const a = history[i];
            return <div key={a.id} className="rounded-xl bg-surface-2 p-3">
              <p className="text-xs font-semibold text-muted">Attempt {i + 1} · {i ? "Practice" : "Official"}</p>
              <p className="tabular mt-1 text-xl font-extrabold">{fmtMarks(a.score)} / {fmtMarks(a.max)}</p>
              <p className="text-sm">{a.accuracy === null ? "None answered" : a.accuracy + "% accuracy"}</p>
              <p className="text-xs text-muted">{a.seconds}s per question</p>
            </div>;
          })}
        </div>
        <div className="space-y-1 break-words text-sm">
          <p><strong className="text-ok">Repaired</strong> · {list(diff.repaired)}</p>
          <p><strong className="text-bad">Right before, missed now</strong> · {list(diff.returned)}</p>
          <p><strong>Missed again</strong> · {list(diff.repeated)}</p>
        </div>
      </>}
    </Card>
  );
}
