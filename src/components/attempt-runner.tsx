"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { saveAnswerAction, submitAttemptAction } from "@/actions/tests";
import { fmtMarks } from "@/server/tests-core";
import { cn } from "@/lib/utils";
import { Button, Card } from "@/components/ui";

import type { PaperQuestion as RunnerQuestion } from "@/server/tests";
export type RunnerLabels = {
  timeLeft: string;
  question: string; // "Question {n} of {total}"
  marks: string; // "+{marks} marks, -{neg} for a wrong answer"
  single: string;
  multi: string;
  numeric: string;
  numericPlaceholder: string;
  prev: string;
  next: string;
  clear: string;
  saved: string;
  saving: string;
  saveFailed: string;
  submit: string;
  confirm: string;
  answered: string; // "{n} of {total} answered"
  timeUp: string;
  palette: string;
};
type Resp = { options: number[] } | { value: string } | null;

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));
const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : String(m)}:${String(s % 60).padStart(2, "0")}`;
};
const isAnswered = (r: Resp | undefined) => !!r && ("options" in r ? r.options.length > 0 : r.value.trim() !== "");

/**
 * The timed attempt screen. The server owns the clock: `deadlineAt` comes from the server, the browser only counts down
 * to it (corrected for the browser's clock offset) and the server refuses any save or submit after it. Every answer is
 * autosaved as it changes, so closing the tab or losing the network loses at most the last second of typing.
 */
export function AttemptRunner({ attemptId, title, questions, saved, deadlineAt, serverNow, labels, elapsedMs, practice }: { attemptId: string; title: string; questions: RunnerQuestion[]; saved: Record<string, unknown>; deadlineAt: number; serverNow: number; labels: RunnerLabels; elapsedMs: Record<string, number>; practice: boolean }) {
  const router = useRouter();
  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Resp>>(() => {
    const o: Record<string, Resp> = {};
    for (const q of questions) o[q.id] = (saved[q.id] as Resp) ?? null;
    return o;
  });
  const offset = useRef(0); // browser clock minus server clock, measured when the page loads
  const [left, setLeft] = useState(() => deadlineAt - serverNow);
  const [save, setSave] = useState<"saved" | "saving" | "error">("saved");
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const answersRef = useRef(answers);
  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);
  const inflight = useRef(0);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const done = useRef(false);
  const msLeft = useRef(deadlineAt - serverNow); // updated by the clock tick below
  const spent = useRef({ ...elapsedMs });
  const entered = useRef(0);
  const current = useRef(questions[0].id);
  const capture = useCallback(() => {
    const now = performance.now();
    const id = current.current;
    if (entered.current) spent.current[id] = (spent.current[id] ?? 0) + Math.round(now - entered.current);
    entered.current = now;
    return { ...spent.current };
  }, []);
  useEffect(() => {
    entered.current = performance.now();
  }, []);
  const go = (i: number) => {
    capture();
    current.current = questions[i].id;
    setIdx(i);
  };

  const persist = useCallback(
    (qid: string, resp: Resp) => {
      inflight.current++;
      setSave("saving");
      saveAnswerAction(attemptId, qid, resp, capture(), practice)
        .then((r) => setSave(r.ok ? (inflight.current <= 1 ? "saved" : "saving") : "error"))
        .catch(() => setSave("error"))
        .finally(() => {
          inflight.current--;
        });
    },
    [attemptId, capture, practice],
  );

  const change = (qid: string, resp: Resp, delay = 0) => {
    setAnswers((a) => ({ ...a, [qid]: resp }));
    setConfirming(false);
    clearTimeout(timers.current[qid]);
    if (delay) {
      setSave("saving");
      timers.current[qid] = setTimeout(() => persist(qid, resp), delay);
    } else persist(qid, resp);
  };

  const submit = useCallback(async () => {
    if (done.current) return;
    done.current = true;
    setSubmitting(true);
    Object.values(timers.current).forEach(clearTimeout);
    const r = await submitAttemptAction(attemptId, answersRef.current, capture(), practice).catch(() => ({ ok: false, error: labels.saveFailed }));
    setError(!r.ok && r.error ? r.error : "");
    // A failed submit (network drop) must be retryable while time is left; after the deadline the server closes the attempt by itself.
    if (!r.ok && msLeft.current > 0) {
      done.current = false;
      setSubmitting(false);
    }
    router.refresh();
  }, [attemptId, capture, practice, labels.saveFailed, router]);

  useEffect(() => {
    offset.current = serverNow - Date.now();
    const tick = () => {
      const remaining = deadlineAt - (Date.now() + offset.current);
      setLeft(remaining);
      msLeft.current = remaining;
      if (remaining <= 0) void submit();
    };
    tick();
    const h = setInterval(tick, 1000);
    return () => clearInterval(h);
  }, [deadlineAt, serverNow, submit]);

  const q = questions[idx];
  const cur = answers[q.id];
  const answeredCount = useMemo(() => questions.filter((x) => isAnswered(answers[x.id])).length, [answers, questions]);
  const low = left < 5 * 60_000;

  if (left <= 0)
    return (
      <Card className="p-5 text-center" role="status">
        <p className="font-bold">{labels.timeUp}</p>
        {error && <p className="mt-2 text-sm text-muted">{error}</p>}
      </Card>
    );

  const toggle = (i: number) => {
    const set = new Set(cur && "options" in cur ? cur.options : []);
    if (q.type === "mcq_single") set.clear();
    if (set.has(i)) set.delete(i);
    else set.add(i);
    change(q.id, set.size ? { options: [...set].sort((a, b) => a - b) } : null);
  };

  return (
    <div className="space-y-4" data-testid="runner">
      <div className="sticky top-14 z-20 -mx-4 flex items-center justify-between gap-3 border-b border-line bg-background px-4 py-2">
        <p className="min-w-0 truncate text-sm font-bold">{title}</p>
        <p className={cn("tabular shrink-0 rounded-lg px-3 py-1 text-sm font-extrabold", low ? "bg-bad-tint text-bad" : "bg-brand-tint text-brand")} role="timer" aria-label={labels.timeLeft} data-testid="timer">
          {clock(left)}
        </p>
      </div>

      <Card className="p-4">
        <p className="text-xs font-bold uppercase tracking-wide text-muted">{q.section && <span className="text-brand">{q.section} · </span>}{fill(labels.question, { n: idx + 1, total: questions.length })}</p>
        <p className="mt-2 whitespace-pre-wrap break-words text-base font-semibold leading-relaxed" data-testid="question-body">
          {q.body}
        </p>
        <p className="mt-2 text-xs text-muted">
          {q.type === "mcq_single" ? labels.single : q.type === "mcq_multi" ? labels.multi : labels.numeric} &middot; {fill(labels.marks, { marks: fmtMarks(q.marks), neg: fmtMarks(q.negative) })}
        </p>

        <div className="mt-4 space-y-2">
          {q.type === "numeric" ? (
            <input
              key={q.id}
              inputMode="decimal"
              autoComplete="off"
              aria-label={labels.numericPlaceholder}
              placeholder={labels.numericPlaceholder}
              value={cur && "value" in cur ? cur.value : ""}
              onChange={(e) => change(q.id, e.target.value.trim() ? { value: e.target.value } : null, 600)}
              className="h-12 w-full rounded-xl border border-line bg-surface px-4 text-lg font-semibold focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/10"
              data-testid="numeric-input"
            />
          ) : (
            q.options.map((o, i) => {
              const on = !!cur && "options" in cur && cur.options.includes(i);
              return (
                <label key={i} className={cn("flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border px-3 py-3 text-sm font-medium", on ? "border-brand bg-brand-tint" : "border-line bg-surface hover:border-brand/40")}>
                  <input type={q.type === "mcq_single" ? "radio" : "checkbox"} name={`q-${q.id}`} checked={on} onChange={() => toggle(i)} className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" />
                  <span className="min-w-0 break-words">
                    <span className="font-bold">{String.fromCharCode(65 + i)}.</span> {o}
                  </span>
                </label>
              );
            })
          )}
        </div>
        {isAnswered(cur) && (
          <button type="button" onClick={() => change(q.id, null)} className="mt-3 min-h-10 text-sm font-semibold text-muted underline">
            {labels.clear}
          </button>
        )}
      </Card>

      <div className="flex items-center gap-2">
        <Button type="button" variant="secondary" className="h-11 flex-1" disabled={idx === 0} onClick={() => go(idx - 1)}>
          {labels.prev}
        </Button>
        <Button type="button" variant="secondary" className="h-11 flex-1" disabled={idx === questions.length - 1} onClick={() => go(idx + 1)} data-testid="next">
          {labels.next}
        </Button>
      </div>

      <Card className="p-4">
        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">{labels.palette}</p>
        <div className="flex flex-wrap gap-2">
          {questions.map((x, i) => (
            <button key={x.id} type="button" onClick={() => go(i)} title={x.section} aria-label={`${i + 1}`} aria-current={i === idx ? "true" : undefined} className={cn("tabular grid size-10 place-items-center rounded-lg border text-sm font-bold", i === idx ? "border-brand bg-brand text-brand-fg" : isAnswered(answers[x.id]) ? "border-ok/40 bg-ok-tint text-ok" : "border-line bg-surface text-muted")}>
              {i + 1}
            </button>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">{fill(labels.answered, { n: answeredCount, total: questions.length })}</p>
      </Card>

      <div className="space-y-2">
        <p className={cn("text-center text-xs font-semibold", save === "error" ? "text-bad" : "text-muted")} role="status" data-testid="save-state">
          {save === "saved" ? labels.saved : save === "saving" ? labels.saving : labels.saveFailed}
        </p>
        {confirming && <p className="rounded-lg bg-warn-tint px-3 py-2 text-center text-sm font-semibold text-warn">{labels.confirm}</p>}
        {error && <p className="rounded-lg bg-bad-tint px-3 py-2 text-center text-sm font-semibold text-bad">{error}</p>}
        <Button type="button" size="lg" variant={confirming ? "danger" : "primary"} className="h-12 w-full" disabled={submitting} onClick={() => (confirming ? void submit() : setConfirming(true))} data-testid="submit">
          {labels.submit}
        </Button>
      </div>
    </div>
  );
}
