"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { NoticeMessage } from "@/components/shell/notification-bell";
import { MessageCircle } from "lucide-react";
import { draftRemindersAction, generateMcqAction, postAnnouncementAction, uploadNoteAction } from "@/actions/comms";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { fileLimit } from "@/components/file-limit";
import { Badge, Button, Card, Field, FormMessage, Input, Select } from "@/components/ui";
import { formatINR } from "@/lib/money";
import type { ReminderResult } from "@/server/ai/fee-reminders";

const init: ActionState = {};

// ---------------------------------------------------------------------------------------------
// Announcements
// ---------------------------------------------------------------------------------------------
const CATEGORY_OPTIONS = [
  { v: "general", label: "General" },
  { v: "exam", label: "Exam" },
  { v: "fee", label: "Fee" },
  { v: "holiday", label: "Holiday" },
  { v: "event", label: "Event" },
];

export function AnnouncementForm({ role, branches, batches, programmes = [] }: { role: string; branches: { id: string; name: string }[]; batches: { id: string; name: string; branchName: string }[]; programmes?: { id: string; name: string }[] }) {
  const [target, setTarget] = useState(role === "teacher" ? "batch" : role === "super_admin" ? "all" : "branch");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [important, setImportant] = useState(false);
  const [state, action, pending] = useActionState(async (previous: ActionState, data: FormData) => {
    const result = await postAnnouncementAction(previous, data);
    if (result.ok) {
      setTitle("");
      setBody("");
      setImportant(false);
    }
    return result;
  }, init);
  return (
    <Card className="min-w-0 self-start p-4">
      <h2 className="mb-3 text-base font-bold">Post an announcement</h2>
      <form {...keepForm(action)} className="grid gap-3">
        <Field label="Title" error={state.fieldErrors?.title}>
          <Input name="title" value={title} onChange={e => setTitle(e.target.value)} required minLength={2} maxLength={120} placeholder="e.g. Test on Friday" />
        </Field>
        <Field label="Message">
          <textarea name="body" value={body} onChange={e => setBody(e.target.value)} required minLength={2} maxLength={2000} rows={3} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm" placeholder="What should people know or do?" />
        </Field>
        <Field label="Who gets it?">
          <Select name="target" value={target} onChange={e => setTarget(e.target.value)}>
            {role === "super_admin" && <option value="all">Everybody</option>}
            {role !== "teacher" && <option value="branch">{role === "branch_admin" ? "Everybody at my branch" : "One branch"}</option>}
            <option value="batch">One batch</option>
            {role !== "teacher" && <option value="course">One course</option>}
          </Select>
        </Field>
        {(target === "branch" || target === "course") && <Field label="Branch">
          <Select name="branchId" required={target === "branch" || role !== "super_admin"}>
            {target === "course" && role === "super_admin" && <option value="">All branches</option>}
            {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>}
        {target === "batch" && <Field label="Batch">
          <Select name="batchId" required defaultValue="">
            <option value="" disabled>Choose a batch</option>
            {batches.map(b => <option key={b.id} value={b.id}>{b.name}{branches.length > 1 ? " · " + b.branchName : ""}</option>)}
          </Select>
        </Field>}
        {target === "course" && <Field label="Course">
          <Select name="programmeId" required>{programmes.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        </Field>}
        <fieldset className="flex flex-wrap gap-x-4 text-sm">
          <legend className="text-xs font-semibold">Include</legend>
          {[["forStudents", "Students"], ["forParents", "Parents"], ["forTeachers", "Staff"]].map(([name, label]) =>
            <label key={name} className="flex min-h-10 items-center gap-2">
              <input type="checkbox" name={name} value="1" defaultChecked className="size-4 accent-[var(--brand)]" />{label}
            </label>
          )}
          {(target === "batch" || target === "course") && <p className="w-full text-xs text-muted">Staff includes teachers assigned to this {target}.</p>}
        </fieldset>
        {role !== "teacher" && <label className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" name="pinned" value="1" checked={important} onChange={e => setImportant(e.target.checked)} className="size-4 accent-[var(--brand)]" />
          <b>Important</b> · Stays until opened
        </label>}
        <div className="grid grid-cols-2 gap-2">
          <Field label="Category" className="min-w-0">
            <Select name="category" defaultValue="general">{CATEGORY_OPTIONS.map(c => <option key={c.v} value={c.v}>{c.label}</option>)}</Select>
          </Field>
          <Field label="Last day (optional)" className="min-w-0"><Input name="expiresOn" type="date" className="min-w-0 px-2" /></Field>
        </div>
        {(title.trim() || body.trim()) && <section aria-label="Preview">
          <h3 className="mb-2 text-xs font-semibold">Preview</h3>
          <NoticeMessage title={title.trim()} body={body.trim()} important={important} />
        </section>}
        <FormMessage state={state} />
        <Button type="submit" loading={pending}>Post now</Button>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// Fee-reminder drafts
// ---------------------------------------------------------------------------------------------
export function ReminderPanel({ defaultBranch, providerName }: { defaultBranch: string; providerName: string }) {
  const [state, action, pending] = useActionState(draftRemindersAction, init);
  const result = state.data as ReminderResult | undefined;
  return (
    <div className="space-y-4">
      <Card className="p-5">
        <form {...keepForm(action)} className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="branchId" value={defaultBranch} />
          <label className="flex h-10 items-center gap-2 text-sm">
            <input type="checkbox" name="overdue" value="1" className="size-4 accent-[var(--brand)]" /> Overdue only
          </label>
          <Button type="submit" loading={pending}>
            {pending ? "Writing..." : "Write drafts"}
          </Button>
        </form>
        <p className="mt-3 text-xs text-muted">
          Names, amounts and dates are filled in from the dues list on this server; the AI only writes the wording and never receives a name or phone number. Nothing is sent: you press each WhatsApp button yourself.
          {providerName === "demo" ? " Right now the built-in demo writer is used (no AI key is connected)." : ""}
        </p>
        {state.error && (
          <div className="mt-3" data-testid="ai-message">
            <FormMessage state={state} />
          </div>
        )}
      </Card>
      {result && (
        <Card className="overflow-hidden" data-testid="reminder-drafts">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
            <h2 className="text-base font-bold">{result.drafts.length} drafts</h2>
            <Badge tone="brand">{result.provider === "demo" ? "Demo writer" : "AI wording"}</Badge>
            {result.usedStandard && <Badge tone="warn">AI wording was incomplete, standard message used</Badge>}
          </div>
          <ul className="divide-y divide-line">
            {result.drafts.map((d) => (
              <li key={d.enrolmentId} className="flex flex-wrap items-start gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1 basis-72">
                  <p className="text-sm font-bold">
                    {d.studentName} <span className="font-normal text-muted">&middot; {d.batchName}</span>
                  </p>
                  <p className="tabular text-xs text-muted">
                    {formatINR(d.amountPaise)} {d.overdue ? `overdue ${d.daysOverdue} d` : "balance"}
                  </p>
                  <p className="mt-1.5 whitespace-pre-wrap rounded-lg bg-background px-3 py-2 text-sm">
                    {d.message}
                  </p>
                </div>
                {d.link ? (
                  <a href={d.link} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-semibold text-ok hover:bg-ok-tint">
                    <MessageCircle className="size-4" aria-hidden /> WhatsApp
                  </a>
                ) : (
                  <Badge tone="neutral">No valid number</Badge>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// MCQ draft generator
// ---------------------------------------------------------------------------------------------
export function McqGenerateForm({ batches, subjects, providerName }: { batches: { id: string; name: string; branchName: string; aiOn: boolean }[]; subjects: { id: string; name: string; programmeName: string }[]; providerName: string }) {
  const [state, action, pending] = useActionState(generateMcqAction, init);
  return (
    <Card className="p-5">
      <h2 className="mb-1 text-base font-bold">Draft questions from notes</h2>
      <p className="mb-3 text-xs text-muted">
        Paste a chapter&apos;s notes. The AI drafts questions that stay in the list below until you approve each one. Student names and phone numbers in the text are removed before it is sent.
        {providerName === "demo" ? " The built-in demo writer makes fill-in-the-blank questions from your text (no AI key is connected)." : ""}
      </p>
      <form {...keepForm(action)} className="grid gap-3 sm:grid-cols-2">
        <Field label="Batch">
          <Select name="batchId" required>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}{b.aiOn ? "" : " - AI off"}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Subject">
          <Select name="subjectId" required>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.programmeName})
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Chapter">
          <Input name="chapter" maxLength={120} placeholder="e.g. Photosynthesis" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="How many">
            <Select name="count" defaultValue="5">
              {[3, 5, 8, 10].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Difficulty">
            <Select name="difficulty" defaultValue="medium">
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </Select>
          </Field>
        </div>
        <Field label="Chapter notes (200 to 8000 characters)" className="sm:col-span-2">
          <textarea name="notes" required rows={7} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/10" placeholder="Paste the text of the chapter or your notes here." />
        </Field>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button type="submit" loading={pending}>
            {pending ? "Drafting..." : "Draft questions"}
          </Button>
          <div data-testid="ai-message">
            <FormMessage state={state} />
          </div>
        </div>
      </form>
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// Student note upload (labels come from the message catalogue on the server)
// ---------------------------------------------------------------------------------------------
export function NoteUploadForm({ batches, labels }: { batches: { id: string; name: string }[]; labels: { title: string; batch: string; file: string; fileHint: string; share: string; save: string; heading: string } }) {
  const [state, action, pending] = useActionState(uploadNoteAction, init);
  const noteForm = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state.ok) noteForm.current?.reset(); }, [state]);
  return (
    <form ref={noteForm} {...keepForm(action)} className="space-y-3 rounded-2xl border border-line bg-surface p-4 shadow-card">
      <h2 className="text-base font-extrabold">{labels.heading}</h2>
      <Field label={labels.title}>
        <Input name="title" required minLength={2} maxLength={120} className="h-11" />
      </Field>
      {batches.length > 1 ? (
        <Field label={labels.batch}>
          <Select name="batchId" className="h-11">
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <input type="hidden" name="batchId" value={batches[0]?.id ?? ""} />
      )}
      <Field label={labels.file} hint={labels.fileHint}>
        <input name="file" type="file" required onChange={event => {
            fileLimit(3 * 1024 * 1024, "The file is larger than 3 MB.")(event);
            const title = noteForm.current?.querySelector<HTMLInputElement>("input[name=title]");
            const file = event.target.files?.[0];
            if (file && title && (!title.value || title.value === title.dataset.auto)) {
              title.value = file.name.replace(/\.[^.]+$/, "").slice(0, 120);
              title.dataset.auto = title.value;
            }
          }} accept="application/pdf,image/png,image/jpeg,.pdf,.png,.jpg,.jpeg" className="block w-full text-sm file:mr-3 file:h-11 file:rounded-lg file:border-0 file:bg-brand-tint file:px-4 file:text-sm file:font-semibold file:text-brand" />
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="share" value="1" className="mt-0.5 size-5 accent-[var(--brand)]" /> <span>{labels.share}</span>
      </label>
      <Button type="submit" className="h-11 w-full" loading={pending}>
        {labels.save}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
