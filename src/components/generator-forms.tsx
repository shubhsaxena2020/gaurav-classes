"use client";

import { useActionState, useRef, useEffect, useState } from "react";
import { addSourceAction, editGeneratedQuestionAction, generateTestAction } from "@/actions/assistant";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Button, Card, Field, FormMessage, Input, Select, Textarea } from "@/components/ui";

const init: ActionState = {};

type BatchOpt = { id: string; name: string; branchName: string; aiOn: boolean };

export function GeneratorForm({ batches, defaultExam }: { batches: BatchOpt[]; defaultExam?: string }) {
  const [state, action, pending] = useActionState(generateTestAction, init);
  // One work id per form: submitting the same form again after a failure resumes that job instead of starting (and paying for) a second one.
  const [workId] = useState(() => crypto.randomUUID());
  return (
    <Card className="p-5">
      <h2 className="mb-1 text-base font-bold">Generate a test</h2>
      <p className="mb-3 text-xs text-muted">
        Describe the test. The AI builds a draft from the papers and notes you uploaded below (and the web, if you tick it). You review every question before anything goes to students. It takes a minute or two.
      </p>
      <form {...keepForm(action)} className="grid gap-3 sm:grid-cols-2" data-testid="generator-form">
        <input type="hidden" name="workId" value={workId} />
        <Field label="Batch">
          <Select name="batchId" required data-testid="gen-batch">
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}{b.aiOn ? "" : " - AI off"}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Exam style">
          <Input name="exam" maxLength={80} defaultValue={defaultExam ?? "SSC CGL"} placeholder="e.g. SSC CGL, Bank PO, Class 10 Maths" />
        </Field>
        <Field label="Test title" hint="Leave empty to name it automatically.">
          <Input name="title" maxLength={160} />
        </Field>
        <Field label="Subject (optional)">
          <Input name="subject" maxLength={80} placeholder="e.g. Quantitative Aptitude" />
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Questions">
            <Input name="count" type="number" min={1} max={60} defaultValue={20} />
          </Field>
          <Field label="Marks each">
            <Input name="marks" type="number" min={0.5} step={0.5} defaultValue={1} />
          </Field>
          <Field label="Negative">
            <Input name="negative" type="number" min={0} step={0.25} defaultValue={0.25} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Difficulty">
            <Select name="difficulty" defaultValue="hard">
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
              <option value="mixed">Mixed</option>
            </Select>
          </Field>
          <Field label="Duration (minutes)" hint="Empty: one minute a question.">
            <Input name="durationMin" type="number" min={1} max={300} />
          </Field>
        </div>
        <Field label="Language">
          <Select name="language" defaultValue="en">
            <option value="en">English</option>
            <option value="hi">Hindi</option>
            <option value="hinglish">Hinglish</option>
          </Select>
        </Field>
        <label className="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" name="useWeb" value="1" className="size-4" /> Also look at the web (needs a search key)
        </label>
        <Field label="Anything else? Say it in your own words" className="sm:col-span-2">
          <Textarea name="instructions" maxLength={1500} rows={3} data-testid="gen-instructions" placeholder="e.g. Make it like the last 5 years of SSC papers, a bit harder, more percentage and time-and-work questions." />
        </Field>
        <div className="flex items-center gap-3 sm:col-span-2">
          <Button type="submit" loading={pending} data-testid="gen-submit">
            Generate draft test
          </Button>
          {pending && <span className="text-sm text-muted">Working. Please keep this page open.</span>}
        </div>
        <div className="sm:col-span-2">
          <FormMessage state={state} />
        </div>
      </form>
    </Card>
  );
}

export function SourceForm({ branches }: { branches: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState(addSourceAction, init);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.reset();
  }, [state]);
  return (
    <Card className="p-5">
      <h2 className="mb-1 text-base font-bold">Add a past paper or notes</h2>
      <p className="mb-3 text-xs text-muted">Upload a text PDF (up to 3 MB), or paste the text. Scanned pages are not read: the page will say so and no questions are made up.</p>
      <form ref={ref} {...keepForm(action)} className="grid gap-3 sm:grid-cols-2" data-testid="source-form">
        <input type="hidden" name="branchId" value={branches[0]?.id ?? ""} />
        <Field label="Title">
          <Input name="title" required maxLength={160} placeholder="e.g. SSC CGL 2023 Tier 1" />
        </Field>
        <Field label="Kind">
          <Select name="kind" defaultValue="past_paper">
            <option value="past_paper">Past paper</option>
            <option value="notes">Notes</option>
          </Select>
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Exam">
            <Input name="exam" maxLength={80} placeholder="SSC CGL" />
          </Field>
          <Field label="Year">
            <Input name="year" type="number" min={1990} max={2100} />
          </Field>
          <Field label="Subject">
            <Input name="subject" maxLength={80} />
          </Field>
        </div>
        <Field label="PDF file">
          <Input name="file" type="file" accept="application/pdf" data-testid="source-file" />
        </Field>
        <Field label="Or paste the text">
          <Textarea name="text" rows={3} maxLength={120000} />
        </Field>
        <div className="sm:col-span-2">
          <Button type="submit" loading={pending} data-testid="source-submit">
            Add to the paper bank
          </Button>
        </div>
        <div className="sm:col-span-2">
          <FormMessage state={state} />
        </div>
      </form>
    </Card>
  );
}

export function EditQuestionForm({ testId, q }: { testId: string; q: { id: string; type: "mcq_single" | "numeric"; body: string; options: string[]; answer: string; explanation: string } }) {
  const [state, action, pending] = useActionState(editGeneratedQuestionAction, init);
  return (
    <form {...keepForm(action)} className="mt-3 grid gap-3" data-testid="edit-question-form">
      <input type="hidden" name="testId" value={testId} />
      <input type="hidden" name="id" value={q.id} />
      <input type="hidden" name="type" value={q.type} />
      <Field label="Question">
        <Textarea name="body" required rows={3} maxLength={2000} defaultValue={q.body} data-testid="edit-body" />
      </Field>
      {q.type === "mcq_single" && (
        <Field label="Options (one per line, A first)">
          <Textarea name="options" required rows={4} defaultValue={q.options.join("\n")} />
        </Field>
      )}
      <Field label={q.type === "numeric" ? "Correct number" : "Correct option letter"}>
        <Input name="answer" required defaultValue={q.answer} className="max-w-40" />
      </Field>
      <Field label="Explanation">
        <Textarea name="explanation" rows={2} maxLength={2000} defaultValue={q.explanation} />
      </Field>
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" loading={pending} data-testid="edit-save">
          Save changes
        </Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
