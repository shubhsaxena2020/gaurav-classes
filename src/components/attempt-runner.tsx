"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { syncAttemptAction } from "@/actions/tests";
import { keepDraft, readDraft } from "@/lib/device-drafts";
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

type Draft = { answers: Record<string, Resp>; times: Record<string, number>; submit: boolean };

/** The server owns the deadline. Only changes that it acknowledges leave the device queue. */
export function AttemptRunner({ attemptId, title, questions, saved, deadlineAt, serverNow, labels, elapsedMs, practice }: { attemptId: string; title: string; questions: RunnerQuestion[]; saved: Record<string, unknown>; deadlineAt: number; serverNow: number; labels: RunnerLabels; elapsedMs: Record<string, number>; practice: boolean }) {
  const router = useRouter();
  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Resp>>(() => {
    const o: Record<string, Resp> = {};
    for (const q of questions) o[q.id] = (saved[q.id] as Resp) ?? null;
    return o;
  });
  const offset = useRef(0);
  const [left, setLeft] = useState(() => deadlineAt - serverNow);
  const [save, setSave] = useState<"saved" | "saving" | "offline" | "memory">("saved");
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const answersRef = useRef(answers);
  const key = "gc.attempt." + attemptId;
  const pending = useRef<Draft | null>(null);
  const sending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const spent = useRef<Record<string, number>>(Object.fromEntries(questions.map(q => [q.id, elapsedMs[q.id] ?? 0])));
  const entered = useRef(0);
  const current = useRef(questions[0].id);
  const finished = useRef(false);
  const capture = useCallback(() => {
    const now = performance.now();
    const id = current.current;
    if (entered.current) spent.current[id] = (spent.current[id] ?? 0) + Math.round(now - entered.current);
    entered.current = now;
    return { ...spent.current };
  }, []);

  const flush = useCallback(async () => {
    const packet = pending.current;
    if (sending.current || !packet || finished.current) return;
    const retry = () => setSave(keepDraft(key, pending.current) ? "offline" : "memory");
    if (!navigator.onLine) return retry();
    sending.current = true;
    if (packet.submit || Object.keys(packet.answers).length) setSave("saving");
    try {
      const r = await syncAttemptAction({ attemptId, practice, ...packet });
      offset.current = r.serverNow - Date.now();
      if (r.serverNow >= deadlineAt || (r.ok && packet.submit)) {
        finished.current = true;
        pending.current = null;
        keepDraft(key, null);
        window.scrollTo(0, 0);
        router.refresh();
        return;
      }
      if (!r.ok) {
        setError(r.error || labels.saveFailed);
        retry();
        return;
      }
      setError("");
      // An edit during this request created a newer packet. Never discard it on an old acknowledgement.
      if (pending.current === packet) {
        pending.current = null;
        keepDraft(key, null);
        setSave("saved");
      }
    } catch {
      retry();
    } finally {
      sending.current = false;
    }
  }, [attemptId, practice, key, deadlineAt, labels.saveFailed, router]);

  const enqueue = useCallback((answers: Record<string, Resp>, submit = false, delay = 0) => {
    if (finished.current || pending.current?.submit) return;
    const packet = { answers: { ...pending.current?.answers, ...answers }, times: capture(), submit };
    pending.current = packet;
    const stored = keepDraft(key, packet);
    if (submit) setSubmitting(true);
    if (!navigator.onLine) setSave(stored ? "offline" : "memory");
    else if (submit || Object.keys(packet.answers).length) setSave("saving");
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, delay);
  }, [capture, flush, key]);

  const go = (i: number) => {
    enqueue({});
    current.current = questions[i].id;
    setIdx(i);
  };
  const change = (qid: string, resp: Resp, delay = 0) => {
    if (submitting) return;
    answersRef.current = { ...answersRef.current, [qid]: resp };
    setAnswers(answersRef.current);
    setConfirming(false);
    enqueue({ [qid]: resp }, false, delay);
  };
  const submit = useCallback(() => enqueue(answersRef.current, true), [enqueue]);

  useEffect(() => {
    offset.current = serverNow - Date.now();
    entered.current = performance.now();
    const tick = () => {
      const remaining = deadlineAt - (Date.now() + offset.current);
      setLeft(remaining);
      if (remaining <= 0) submit();
    };
    const offline = () => setSave(pending.current && !keepDraft(key, pending.current) ? "memory" : "offline");
    const online = () => {
      if (pending.current) void flush();
      else setSave("saved");
    };
    const init = setTimeout(() => {
      const draft = readDraft<Draft>(key);
      if (draft && !pending.current) {
        pending.current = draft;
        answersRef.current = { ...answersRef.current, ...draft.answers };
        setAnswers(answersRef.current);
        spent.current = draft.times;
        setSubmitting(draft.submit);
        void flush();
      }
      if (!navigator.onLine) offline();
      tick();
    }, 0);
    const h = setInterval(tick, 1000);
    const retry = setInterval(() => { if (navigator.onLine && pending.current) void flush(); }, 2000);
    const pace = setInterval(() => { if (!pending.current) enqueue({}); }, 15000);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => {
      clearTimeout(init);
      clearTimeout(timer.current);
      clearInterval(h);
      clearInterval(retry);
      clearInterval(pace);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
    };
  }, [deadlineAt, serverNow, submit, flush, enqueue, key]);

  const q = questions[idx];
  const cur = answers[q.id];
  const answeredCount = useMemo(() => questions.filter((x) => isAnswered(answers[x.id])).length, [answers, questions]);
  const low = left < 5 * 60_000;

  const waiting = save === "offline" || save === "memory";
  if (left <= 0)
    return (
      <Card className="p-5 text-center" role="status">
        <p className="font-bold">{waiting ? "Time is up. Only answers received by the server before the deadline count. Reconnecting…" : labels.timeUp}</p>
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

      <div role="status" className={cn("text-sm font-semibold", waiting ? "rounded-xl bg-warn-tint p-3 text-warn" : "text-muted")}>
        <span data-testid="save-state">{save === "saved" ? labels.saved : save === "saving" ? labels.saving : save === "offline" ? "Waiting for connection · Saved on this device" : "Kept in memory only · Keep this tab open"}</span>
        {save === "saved" && " on the server"}
        {waiting && <p className="mt-1 text-xs">Keep this tab open. {submitting ? "Submission" : "Changes"} will retry automatically. The timer keeps running. Only answers received before time runs out count.</p>}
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
              maxLength={100}
              disabled={submitting}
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
                  <input disabled={submitting} type={q.type === "mcq_single" ? "radio" : "checkbox"} name={`q-${q.id}`} checked={on} onChange={() => toggle(i)} className="mt-0.5 size-5 shrink-0 accent-[var(--brand)]" />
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
        {confirming && <p className="rounded-lg bg-warn-tint px-3 py-2 text-center text-sm font-semibold text-warn">{labels.confirm}</p>}
        {error && <p className="rounded-lg bg-bad-tint px-3 py-2 text-center text-sm font-semibold text-bad">{error}</p>}
        <Button type="button" size="lg" variant={confirming ? "danger" : "primary"} className="h-12 w-full" disabled={submitting} onClick={() => (confirming ? void submit() : setConfirming(true))} data-testid="submit">
          {submitting ? "Submitting…" : labels.submit}
        </Button>
      </div>
    </div>
  );
}
