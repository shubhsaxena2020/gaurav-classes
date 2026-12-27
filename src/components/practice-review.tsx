import { RotateCcw } from "lucide-react";
import { startPracticeAction } from "@/actions/tests";
import { compareAttempts, type practiceHistory } from "@/server/practice";
import type { studentResult } from "@/server/tests";
import { fmtMarks } from "@/server/tests-core";
import { fmtDateTime } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ActionForm, Button, Card } from "@/components/ui";
import Link from "@/components/ui/link";

type Official = NonNullable<Awaited<ReturnType<typeof studentResult>>>;
type Data = Awaited<ReturnType<typeof practiceHistory>>;
const list = (ords: number[]) => ords.map(n => "Q" + n).join(", ") || "None";

export function PracticeReview({ data: { history, active, schedule, averages }, index, official }: { data: Data; index: number; official: Official }) {
  const testId = official.test.id;
  const selected = history[index];
  const label = (i: number) => i ? (history[i].targeted ? "Mistakes " : "Practice ") + i : "Official";
  const right = index || history.length - 1;
  const diff = right ? compareAttempts(history[right - 1], history[right]) : null;
  return (
    <div className="mb-4 space-y-4">
    <Card className="space-y-4 p-4">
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
            {label(i)}
          </Link>)}
        </nav>
        <div className="grid grid-cols-2 gap-3">
          {[right - 1, right].map(i => {
            const a = history[i];
            return <div key={a.id} className="rounded-xl bg-surface-2 p-3">
              <p className="text-xs font-semibold text-muted">Attempt {i + 1} · {label(i)}</p>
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
    <Card className="space-y-3 p-4">
      <h2 className="font-bold">Mistake practice</h2>
      {schedule.remaining ? <>
        <p className="text-sm">{schedule.due.length} due now · {schedule.once} answered correctly once · {schedule.remaining} left</p>
        {!active && schedule.due.length > 0 && <ActionForm action={startPracticeAction} success="Opening mistakes">
          <input type="hidden" name="testId" value={testId} />
          <input type="hidden" name="mode" value="mistakes" />
          <Button type="submit" className="w-full">Practise mistakes ({schedule.due.length})</Button>
        </ActionForm>}
        {active && <p className="text-sm font-semibold">Finish the open practice first.</p>}
        {schedule.next && <p className="text-sm font-semibold">Next review · {fmtDateTime(schedule.next, "en")}</p>}
        <p className="text-xs text-muted">Only your wrong and skipped questions. Review after 1, 3 and 7 days, then weekly until you get each one right twice in a row.</p>
      </> : <p className="text-sm text-ok">All caught up. No mistakes left to practise.</p>}
    </Card>
    <Card className="space-y-3 p-4">
      <h2 className="font-bold">Pace & mistakes · {label(index)}</h2>
      <div className="space-y-1 text-sm">
        <p><strong>{fmtMarks(selected.lost)} {selected.lost === 100 ? "mark" : "marks"} lost</strong> to wrong answers · {selected.seconds}s per question</p>
        {selected.lost > 0 && <p>Attempted but should have skipped · <strong>{list(selected.shouldSkip)}</strong>. Leaving these blank would have saved the penalty.</p>}
        {selected.weak.length > 0 && <p className="break-words"><strong>Weak topics</strong> · {selected.weak.map(t => t.chapter).join(", ")}</p>}
      </div>
      <Pace rows={selected.questions.map(q => ({ ...q, average: averages[q.id] }))} />
    </Card>
    </div>
  );
}

type PaceRow = { ord: number; ms?: number; average?: number; verdict?: string };
const seconds = (ms?: number) => ms === undefined ? "—" : ms > 0 && ms < 1000 ? "<1s" : Math.round(ms / 1000) + "s";

export function Pace({ rows }: { rows: PaceRow[] }) {
  const peak = Math.max(1, ...rows.flatMap(r => [r.ms ?? 0, r.average ?? 0]));
  const released = rows.some(r => r.verdict);
  return <div className="mt-3 space-y-3">
    <p className="text-xs font-semibold text-muted">Your time {released && "· Vertical line shows the batch average on the official test"}</p>
    {rows.map(q => <div key={q.ord} className="flex items-center gap-3 text-xs">
      <span className="w-8 shrink-0 font-bold">Q{q.ord}</span>
      {released && <span className={cn("w-12 shrink-0 capitalize", q.verdict === "wrong" ? "text-bad" : q.verdict === "correct" ? "text-ok" : "text-muted")}>{q.verdict}</span>}
      <div className="relative h-2 flex-1 rounded-full bg-surface-2" aria-hidden>
        <div className="h-full rounded-full bg-brand" style={{ width: ((q.ms ?? 0) / peak * 100) + "%" }} />
        {q.average !== undefined && <span className="absolute -top-1 h-4 w-0.5 bg-foreground" style={{ left: (q.average / peak * 100) + "%" }} />}
      </div>
      <span className="tabular text-right font-semibold">{seconds(q.ms)}{released && <span className="text-muted"> / {seconds(q.average)}</span>}</span>
    </div>)}
    {rows.some(q => q.ms === undefined || (released && q.average === undefined)) && <p className="text-xs text-muted">A dash means no time was recorded.</p>}
  </div>;
}
