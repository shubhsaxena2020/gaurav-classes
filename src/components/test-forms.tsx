"use client";

import { useActionState, useMemo, useRef, useState } from "react";
import { addQuestionAction, createTestAction, importQuestionsAction, updateQuestionAction, updateTestAction } from "@/actions/tests";
import Link from "@/components/ui/link";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { fileLimit } from "@/components/file-limit";
import { Button, Card, Field, FormMessage, Input, Select } from "@/components/ui";

const init: ActionState = {};
const ta = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm placeholder:text-muted/70 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/10";

type Opt = { id: string; label: string };

export type EditableQuestion = {
  id: string;
  subjectId: string;
  chapter: string;
  difficulty: string;
  type: string;
  body: string;
  options: string[];
  answer: string;
  tolerance: string;
  explanation: string;
};

/** Adds a question, or edits one when `question` is given (the branch cannot change). */
export function AddQuestionForm({ branches, subjects, question }: { branches: Opt[]; subjects: Opt[]; question?: EditableQuestion }) {
  const [state, action, pending] = useActionState(question ? updateQuestionAction : addQuestionAction, init);
  const [type, setType] = useState(question?.type ?? "mcq_single");
  const ref = useRef<HTMLFormElement>(null);
  const numeric = type === "numeric";
  return (
    <Card className="p-5">
      <h2 className="mb-3 text-base font-bold">{question ? "Edit question" : "Add a question"}</h2>
      <form
        ref={ref}
        {...keepForm((fd) => {
          action(fd);
        })}
        className="grid gap-3 sm:grid-cols-2"
      >
        <div className="sm:col-span-2">
          <FormMessage state={state} />
        </div>
        {question && <input type="hidden" name="id" value={question.id} />}
        {question ? null : branches.length > 1 ? (
          <Field label="Branch">
            <Select name="branchId" required defaultValue={branches[0]?.id}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <input type="hidden" name="branchId" value={branches[0]?.id ?? ""} />
        )}
        <Field label="Subject">
          <Select name="subjectId" required defaultValue={question?.subjectId ?? subjects[0]?.id}>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Chapter or topic">
          <Input name="chapter" maxLength={120} defaultValue={question?.chapter} placeholder="e.g. Quadratic equations" />
        </Field>
        <Field label="Difficulty">
          <Select name="difficulty" defaultValue={question?.difficulty ?? "medium"}>
            <option value="easy">Easy</option>
            <option value="medium">Medium</option>
            <option value="hard">Hard</option>
          </Select>
        </Field>
        <Field label="Type">
          <Select name="type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="mcq_single">Multiple choice, one right answer</option>
            <option value="mcq_multi">Multiple choice, several right answers</option>
            <option value="numeric">Numeric answer</option>
          </Select>
        </Field>
        <Field label="Question" className="sm:col-span-2" error={state.fieldErrors?.body}>
          <textarea name="body" required rows={3} maxLength={2000} defaultValue={question?.body} className={ta} placeholder="Type the question. Plain text." />
        </Field>
        {!numeric && (
          <Field label="Options (one per line, 2 to 6)" className="sm:col-span-2" hint="Option A is the first line, B the second, and so on.">
            <textarea name="options" rows={4} defaultValue={question?.options.join("\n")} className={ta} placeholder={"2\n3\n4\n5"} />
          </Field>
        )}
        <Field label={numeric ? "Correct number" : "Correct option letter(s)"} hint={numeric ? "For example 4 or 3.5" : type === "mcq_multi" ? "For example A,C" : "For example C"}>
          <Input name="answer" required defaultValue={question?.answer} placeholder={numeric ? "4" : "C"} />
        </Field>
        {numeric && (
          <Field label="Allowed difference (tolerance)" hint="0 means the number must match exactly.">
            <Input name="tolerance" inputMode="decimal" defaultValue={question?.tolerance} placeholder="0" />
          </Field>
        )}
        <Field label="Explanation shown with the result (optional)" className="sm:col-span-2">
          <textarea name="explanation" rows={2} maxLength={2000} defaultValue={question?.explanation} className={ta} />
        </Field>
        <div className="sm:col-span-2">
          <Button type="submit" loading={pending}>
            {question ? "Save question" : "Add to bank"}
          </Button>
          {question && (
            <Link href="/tests/bank" className="ml-2 inline-flex h-10 items-center rounded-lg border border-line px-4 text-sm font-semibold hover:bg-background">
              Back to the bank
            </Link>
          )}
        </div>
      </form>
    </Card>
  );
}

export function ImportQuestionsForm({ branches, subjects }: { branches: Opt[]; subjects: Opt[] }) {
  const [state, action, pending] = useActionState(importQuestionsAction, init);
  const issues = (state.data as { line: number; message: string }[] | undefined) ?? [];
  return (
    <Card className="p-5">
      <h2 className="mb-1 text-base font-bold">Import questions from a CSV file</h2>
      <p className="mb-3 text-sm text-muted">
        Use the{" "}
        {/* A file download, not a page: a plain link is the right element. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/tests/bank/template" className="font-semibold text-brand underline">
          CSV template
        </a>{" "}
        (it opens in Excel or Google Sheets). Every row is checked first; if any row has a problem nothing is imported and the problems are listed with their line numbers.
      </p>
      <form {...keepForm(action)} className="grid gap-3 sm:grid-cols-2">
        <FormMessage state={state} />
        {branches.length > 1 ? (
          <Field label="Branch">
            <Select name="branchId" required>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <input type="hidden" name="branchId" value={branches[0]?.id ?? ""} />
        )}
        <Field label="Subject for all rows">
          <Select name="subjectId" required>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="CSV file" className="sm:col-span-2">
          <input name="file" type="file" onChange={fileLimit(200 * 1024, "The file is larger than 200 KB.")} accept=".csv,text/csv" required className="block w-full text-sm file:mr-3 file:h-10 file:rounded-lg file:border-0 file:bg-brand-tint file:px-4 file:text-sm file:font-semibold file:text-brand" />
        </Field>
        {issues.length > 0 && (
          <ul className="sm:col-span-2 space-y-1 rounded-lg bg-bad-tint p-3 text-sm text-bad" data-testid="csv-issues">
            {issues.slice(0, 30).map((i, k) => (
              <li key={k}>
                Line {i.line}: {i.message}
              </li>
            ))}
          </ul>
        )}
        <div className="sm:col-span-2">
          <Button type="submit" variant="secondary" loading={pending}>
            Import
          </Button>
        </div>
      </form>
    </Card>
  );
}

export type BuilderBatch = { id: string; branchId: string; label: string };
export type BuilderQuestion = { id: string; branchId: string; subject: string; chapter: string; difficulty: string; type: string; body: string };

export type EditableTest = { id: string; batchId: string; title: string; startsAt: string; endsAt: string; durationMin: number; marks: string; negative: string; pickedIds: string[] };

/** Builds a new draft test, or edits a draft when `test` is given. */
export function TestBuilder({ batches, questions, defaults, test }: { batches: BuilderBatch[]; questions: BuilderQuestion[]; defaults: { startsAt: string; endsAt: string }; test?: EditableTest }) {
  const [state, action, pending] = useActionState(test ? updateTestAction : createTestAction, init);
  const [batchId, setBatchId] = useState(test?.batchId ?? batches[0]?.id ?? "");
  const [chapter, setChapter] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set(test?.pickedIds ?? []));
  const branchId = batches.find((b) => b.id === batchId)?.branchId;
  const pool = useMemo(() => questions.filter((q) => q.branchId === branchId), [questions, branchId]);
  const chapters = useMemo(() => [...new Set(pool.map((q) => `${q.subject} / ${q.chapter || "General"}`))].sort(), [pool]);
  const shown = pool.filter((q) => !chapter || `${q.subject} / ${q.chapter || "General"}` === chapter);
  const toggle = (id: string) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  // Questions picked for another branch are dropped when the batch changes; only visible ones are submitted.
  const visibleIds = new Set(pool.map((q) => q.id));
  const count = [...picked].filter((id) => visibleIds.has(id)).length;
  return (
    <form {...keepForm(action)} className="space-y-5">
      {test && <input type="hidden" name="id" value={test.id} />}
      <Card className="grid gap-3 p-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormMessage state={state} />
        </div>
        <Field label="Batch" className="sm:col-span-2">
          <Select
            name="batchId"
            value={batchId}
            onChange={(e) => {
              setBatchId(e.target.value);
              setChapter("");
            }}
            required
          >
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Test title" className="sm:col-span-2" error={state.fieldErrors?.title}>
          <Input name="title" required minLength={2} maxLength={160} defaultValue={test?.title} placeholder="e.g. Algebra unit test 2" />
        </Field>
        <Field label="Window opens (India time)" hint="Students can start from this time.">
          <Input name="startsAt" type="datetime-local" required defaultValue={test?.startsAt ?? defaults.startsAt} />
        </Field>
        <Field label="Window closes (India time)" hint="Nobody can start after this, and every attempt ends by then.">
          <Input name="endsAt" type="datetime-local" required defaultValue={test?.endsAt ?? defaults.endsAt} />
        </Field>
        <Field label="Time allowed (minutes)">
          <Input name="durationMin" type="number" min={1} max={300} required defaultValue={test?.durationMin ?? 30} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Marks, right answer">
            <Input name="marks" inputMode="decimal" required defaultValue={test?.marks ?? "4"} />
          </Field>
          <Field label="Marks cut, wrong answer" hint="0 for none, or 1, 0.25...">
            <Input name="negative" inputMode="decimal" defaultValue={test?.negative ?? "1"} />
          </Field>
        </div>
      </Card>

      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-base font-bold">Pick questions</h2>
            <p className="text-sm text-muted" data-testid="picked-count">
              {count} selected from {pool.length} in this branch&apos;s bank
            </p>
          </div>
          <div className="flex items-end gap-2">
            <Select aria-label="Filter by topic" value={chapter} onChange={(e) => setChapter(e.target.value)} className="max-w-56">
              <option value="">All topics</option>
              {chapters.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
            <Button type="button" variant="secondary" onClick={() => setPicked((s) => new Set([...s, ...shown.map((q) => q.id)]))}>
              Select shown
            </Button>
            <Button type="button" variant="ghost" onClick={() => setPicked(new Set())}>
              Clear
            </Button>
          </div>
        </div>
        {pool.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line p-6 text-center text-sm text-muted">This branch has no questions yet. Add some in the question bank first.</p>
        ) : (
          <ul className="max-h-[28rem] divide-y divide-line overflow-y-auto rounded-xl border border-line">
            {shown.map((q) => (
              <li key={q.id}>
                <label className="flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-background/60">
                  <input type="checkbox" aria-label={q.body} checked={picked.has(q.id)} onChange={() => toggle(q.id)} className="mt-1 size-4 accent-[var(--brand)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold">{q.body}</span>
                    <span className="text-xs text-muted">
                      {q.subject} / {q.chapter || "General"} &middot; {q.difficulty} &middot; {q.type === "numeric" ? "numeric" : q.type === "mcq_multi" ? "multiple correct" : "single correct"}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {[...picked].filter((id) => visibleIds.has(id)).map((id) => (
        <input key={id} type="hidden" name="q" value={id} />
      ))}
      <Button type="submit" size="lg" disabled={pending || count === 0}>
        {test ? "Save changes" : "Create test (as a draft)"}
      </Button>
    </form>
  );
}
