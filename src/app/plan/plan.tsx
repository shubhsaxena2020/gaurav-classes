"use client";

import { startTransition, useActionState, useEffect, useState } from "react";
import { ArrowDown, Check, Copy, Printer } from "lucide-react";
import { Button, FormMessage, PageHeader, Textarea, buttonClass } from "@/components/ui";
import { groups, questions, stages, status, type Answer, type SavedAnswer, type Question, type Stamp } from "@/lib/plan";
import type { areas } from "@/lib/plan-features";
import { Sheet } from "./sheet";

type Props = { centre: string; user: string; initial: SavedAnswer[]; rows: typeof areas; demo: boolean };
type Draft = Answer & { expectedVersion?: string | null };
type Drafts = Record<string, Draft>;

function useAnswers({ centre, user, initial }: Props) {
  const key = "gc-plan:" + centre + ":" + user;
  const [saved, setSaved] = useState<Record<string, SavedAnswer>>(() => Object.fromEntries(initial.map(a => [a.question, a])));
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [result, send, pending] = useActionState(async (_: { error?: string }, a: Draft) => {
    try {
      const response = await fetch("/api/plan", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Plan-Centre": centre },
        body: JSON.stringify(a), signal: AbortSignal.timeout(12000),
      });
      if (response.status === 404) return { error: "Sign in again as owner. Your edits are still in this tab." };
      if (response.status === 400) return { error: "Check your answer and note, then edit to try again." };
      if (response.status === 409) {
        const { conflict }: { conflict: SavedAnswer } = await response.json();
        setSaved(previous => ({ ...previous, [a.question]: conflict }));
        return {};
      }
      if (!response.ok) throw new Error();
      const stamp: Stamp = await response.json();
      setSaved(previous => ({ ...previous, [a.question]: { ...a, ...stamp } }));
      setDrafts(previous => {
        // Never clear newer keystrokes when an earlier request finishes.
        const latest = previous?.[a.question];
        if (!latest) return previous;
        if (latest !== a) return { ...previous, [a.question]: { ...latest, expectedVersion: stamp.version } };
        const next = { ...previous };
        delete next[a.question];
        return next;
      });
      return {};
    } catch {
      return { error: "Waiting for a connection. Your edits are in this tab. We’ll retry automatically." };
    }
  }, {});

  useEffect(() => {
    let restored: Drafts = {};
    try {
      const stored = sessionStorage.getItem(key);
      if (stored) restored = JSON.parse(stored);
    } catch { /* Private browsing may disable tab storage. Keep editing in memory. */ }
    queueMicrotask(() => setDrafts(restored));
  }, [key]);

  function conflict(id: string) {
    const draft = drafts?.[id];
    return draft && (draft.expectedVersion ?? null) !== (saved[id]?.version ?? null) ? saved[id] : undefined;
  }
  const queue = Object.values(drafts ?? {});
  const next = queue.find(a => !conflict(a.question));
  const blocked = queue.some(a => conflict(a.question));
  useEffect(() => {
    if (!drafts) return;
    try {
      if (Object.keys(drafts).length) sessionStorage.setItem(key, JSON.stringify(drafts));
      else sessionStorage.removeItem(key);
    } catch { /* The in-memory queue still retries. */ }
    if (!next || pending) return;
    const submit = () => startTransition(() => send(next));
    const timer = window.setTimeout(submit, result.error ? 4500 : 450);
    window.addEventListener("online", submit, { once: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", submit);
    };
  }, [drafts, key, next, pending, result, send]);

  function read(q: Question): Answer {
    return drafts?.[q.id] ?? saved[q.id] ?? { question: q.id, answer: q.banner ?? "", note: "", confirmed: false, later: false };
  }
  function edit(q: Question, changes: Partial<Answer>) {
    const { question, answer, note, confirmed, later } = read(q);
    const expectedVersion = drafts?.[q.id] ? drafts[q.id].expectedVersion : saved[q.id]?.version ?? null;
    setDrafts(current => ({ ...current, [q.id]: { question, answer, note, confirmed, later, expectedVersion, ...changes } }));
  }
  function choose(id: string, local: boolean) {
    setDrafts(current => {
      if (!current?.[id]) return current;
      const next = { ...current };
      if (local) next[id] = { ...current[id], expectedVersion: saved[id].version };
      else delete next[id];
      return next;
    });
  }
  function stamp(id: string) {
    if (conflict(id)) return "Choose an answer";
    if (drafts?.[id]) return result.error ? "Waiting to save" : "Saving…";
    return saved[id] ? `Saved by ${saved[id].by} · ${saved[id].when} IST` : "";
  }
  return { read, edit, stamp, conflict, choose, blocked, ready: drafts !== null, error: next ? result.error : undefined, pending: !!next, hasSaved: Object.keys(saved).length > 0 };
}

export function Plan(props: Props) {
  const { read, edit, stamp, conflict, choose, blocked, ready, error, pending, hasSaved } = useAnswers(props);
  const [copy, setCopy] = useState("");
  const done = questions.filter(q => status(q, read(q)) === "Answered").length;
  const caution = "Leave out passwords, Aadhaar, bank account numbers and student details.";
  function summary(q: Question) {
    const a = read(q);
    const state = status(q, a);
    const value = a.later && a.answer ? "Draft — " + a.answer : a.answer;
    return [state !== "Answered" ? state : "", value, a.note && "Note — " + a.note].filter(Boolean).join(" · ");
  }

  async function copyAnswers() {
    const body = groups.map(g => [g.title, ...g.questions.map(q => [
      (questions.indexOf(q) + 1) + ". " + q.label, summary(q), q.banner ? "From your banner — " + q.banner : "", stamp(q.id),
    ].filter(Boolean).join("\n"))].join("\n\n")).join("\n\n");
    try {
      await navigator.clipboard.writeText("Gaurav Classes · Centre plan\n\n" + body);
      setCopy("Answers copied");
    } catch {
      setCopy("Copy unavailable. Use Print to save a PDF.");
    }
  }

  return <>
    <div className="no-print">
      <PageHeader title="Centre plan" subtitle="Select a circle to see what works and what’s missing."
        actions={<>
          <Button variant="secondary" onClick={copyAnswers}><Copy size={16} /> Copy as text</Button>
          <Button variant="secondary" onClick={() => window.print()}><Printer size={16} /> Print</Button>
          <a className={buttonClass()} href="#answers"><span className="hidden sm:inline">Answer questions</span><span className="sm:hidden">Questions</span> <ArrowDown size={16} /></a>
        </>} />
      <p role="status" className="text-sm font-semibold text-muted">{copy}</p>
    </div>
    <h1 className="plan-paper">Gaurav Classes · Centre plan</h1>
    <Sheet rows={props.rows} />
    <p className="mt-3 text-sm text-muted">Half a circle means we need your details or a service account. Some empty circles are outside the agreed work.</p>
    <section className="plan-answers mt-9 scroll-mt-5" id="answers" tabIndex={-1}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-2xl font-bold">We need this from you</h2>
        <strong className="text-sm text-brand">{done} of {questions.length} answered</strong>
      </div>
      <p className="text-sm text-muted">{caution}</p>
      <p className="no-print mt-1 text-sm text-muted">Answers save automatically. {props.demo && "This demo resets on restart. Copy or print your answers before leaving."}</p>
      <div className="no-print sticky top-0 z-10 bg-background py-2" aria-live="polite">
        {error ? <FormMessage state={{ error }} /> : <span className="flex items-center gap-2 text-sm font-semibold text-muted">
          {!ready ? "Loading answers…" : blocked ? "Choose between your draft and the saved answer below." : pending ? "Saving changes…" : <><Check className="size-4 text-ok" /> {hasSaved ? "Changes saved" : "Ready for your answers"}</>}
        </span>}
      </div>
      <form onSubmit={e => e.preventDefault()} onChange={() => setCopy("")}>
        {groups.map(group => <section className="plan-group" key={group.title}>
          <h3>{group.title}</h3>
          {group.questions.map(q => {
            const a = read(q);
            const other = conflict(q.id);
            return <div key={q.id} className="plan-question" role="group" aria-labelledby={q.id + "-label"}>
              <div>
                <label id={q.id + "-label"} htmlFor={q.id} className="font-semibold">{questions.indexOf(q) + 1}. {q.label}</label>
                {q.hint && <p className="no-print mt-1 text-sm text-muted" id={q.id + "-help"}>{q.hint}</p>}
                {q.banner && <p className="source">From your banner{a.answer !== q.banner && " · " + q.banner}</p>}
              </div>
              <fieldset disabled={!ready} className="no-print min-w-0 space-y-2">
                {other && <div role="alert" className="space-y-2 wrap-anywhere">
                  <strong>This answer changed elsewhere. Your draft is paused.</strong>
                  <p className="whitespace-pre-wrap">Saved answer — {other.answer || "(blank)"}{other.note && "\nNote — " + other.note}</p>
                  <p className="whitespace-pre-wrap">Your draft — {a.answer || "(blank)"}{a.note && "\nNote — " + a.note}</p>
                  <Button type="button" onClick={() => choose(q.id, true)}>Save my draft</Button>{" "}
                  <Button type="button" variant="secondary" onClick={() => choose(q.id, false)}>Use saved answer</Button>
                </div>}
                <Textarea id={q.id} aria-describedby={q.hint ? q.id + "-help" : undefined} rows={2} maxLength={1200}
                  className="block min-h-16 text-base" value={a.answer}
                  onChange={e => edit(q, { answer: e.target.value, confirmed: false, later: false })} />
                <Textarea placeholder="Add a note" aria-label={"Note for " + q.label} value={a.note} maxLength={600}
                  className="block min-h-10 text-base" rows={1} onChange={e => edit(q, { note: e.target.value })} />
                <div className="flex flex-wrap items-center gap-x-5 text-sm font-semibold">
                  {q.banner && <label><input type="checkbox" disabled={!a.answer.trim()} checked={a.confirmed}
                    onChange={e => edit(q, { confirmed: e.target.checked, later: false })} /> Confirm</label>}
                  <label><input type="checkbox" checked={a.later}
                    onChange={e => edit(q, { later: e.target.checked, confirmed: false })} /> Decide later</label>
                </div>
              </fieldset>
              <p className="plan-paper">{summary(q)}</p>
              <p className="plan-stamp">{stamp(q.id)}</p>
            </div>;
          })}
        </section>)}
      </form>
    </section>
    <section className="plan-stages my-9">
      <h2 className="text-2xl font-bold">What comes next</h2>
      <ol className="mt-4 grid gap-5 sm:grid-cols-3">
        {stages.map(([title, body], i) => <li key={title}>
          <h3 className="font-bold"><span className="mr-2 text-brand">{i + 1}.</span>{title}</h3>
          <p className="mt-1 text-sm text-muted">{body}</p>
        </li>)}
      </ol>
      <p className="mt-4 text-sm font-semibold">Dates and costs · To agree</p>
    </section>
    <div className="no-print mb-8 flex flex-wrap items-center gap-2">
      <Button onClick={copyAnswers}><Copy size={16} />Copy as text</Button>
      <Button variant="secondary" onClick={() => window.print()}><Printer size={16} />Print</Button>
      <span role="status" className="text-sm text-muted">{copy}</span>
    </div>
  </>;
}
