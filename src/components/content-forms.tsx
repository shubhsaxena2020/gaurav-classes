"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { addChapterAction, addItemAction } from "@/actions/content";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { fileLimit } from "@/components/file-limit";
import { Button, Card, Field, FormMessage, Input, Select } from "@/components/ui";

const init: ActionState = {};

export function AddChapterForm({ batchId }: { batchId: string }) {
  const [state, action, pending] = useActionState(addChapterAction, init);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.reset();
  }, [state]);
  return (
    <form ref={ref} {...keepForm(action)} className="flex flex-wrap items-start gap-2">
      <input type="hidden" name="batchId" value={batchId} />
      <div className="min-w-48 flex-1">
        <Input name="title" required maxLength={120} placeholder="New chapter, e.g. Quadratic equations" aria-label="Chapter title" />
        {state.error && <p className="mt-1 text-xs text-bad">{state.error}</p>}
      </div>
      <Button type="submit" variant="secondary" disabled={pending}>
        Add chapter
      </Button>
    </form>
  );
}

const TYPES = [
  { v: "video", label: "Video (YouTube)" },
  { v: "notes", label: "Notes (PDF)" },
  { v: "dpp", label: "DPP (PDF)" },
  { v: "link", label: "Link (live class)" },
];

export function AddItemForm({ batchId, chapters, canUpload }: { batchId: string; chapters: { id: string; title: string }[]; canUpload: boolean }) {
  const [state, action, pending] = useActionState(addItemAction, init);
  const [type, setType] = useState("video");
  const [publish, setPublish] = useState("draft");
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.querySelectorAll<HTMLInputElement>("input[name=title], input[name=source], input[name=file]").forEach((i) => (i.value = ""));
  }, [state]);
  const isFile = type === "notes" || type === "dpp";
  return (
    <Card className="p-5">
      <h2 className="mb-3 text-base font-bold">Add an item</h2>
      <form ref={ref} {...keepForm(action)} className="grid gap-3 sm:grid-cols-2">
        <input type="hidden" name="batchId" value={batchId} />
        <Field label="Chapter" error={state.fieldErrors?.chapterId}>
          <Select name="chapterId" required defaultValue={chapters[0]?.id}>
            {chapters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Type">
          <Select name="type" value={type} onChange={(e) => setType(e.target.value)}>
            {TYPES.map((t) => (
              <option key={t.v} value={t.v}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Title" className="sm:col-span-2">
          <Input name="title" required minLength={2} maxLength={160} placeholder="e.g. Completing the square" />
        </Field>
        {isFile ? (
          <Field label="PDF file" hint={canUpload ? "Up to 3 MB. Checked to be a real PDF." : "Uploads need Cloudflare R2 (not set up). Add a link instead."} className="sm:col-span-2">
            <input name="file" type="file" onChange={fileLimit(3 * 1024 * 1024, "The PDF is larger than 3 MB.")} accept="application/pdf,.pdf" disabled={!canUpload} className="block w-full text-sm file:mr-3 file:h-10 file:rounded-lg file:border-0 file:bg-brand-tint file:px-4 file:text-sm file:font-semibold file:text-brand" />
          </Field>
        ) : (
          <Field label={type === "video" ? "YouTube link or video id (unlisted is fine)" : "Link (https)"} className="sm:col-span-2">
            <Input name="source" required placeholder={type === "video" ? "https://youtu.be/..." : "https://meet.google.com/..."} />
          </Field>
        )}
        <Field label="Language">
          <Select name="lang" defaultValue="en">
            <option value="en">English</option>
            <option value="hi">Hindi</option>
          </Select>
        </Field>
        <Field label="Visibility to students">
          <Select name="publish" value={publish} onChange={(e) => setPublish(e.target.value)}>
            <option value="draft">Draft (hidden)</option>
            <option value="now">Publish now</option>
            <option value="schedule">Schedule</option>
          </Select>
        </Field>
        {publish === "schedule" && (
          <Field label="Publish at (India time)" className="sm:col-span-2">
            <Input name="publishAt" type="datetime-local" required />
          </Field>
        )}
        {isFile && (
          <label className="flex items-center gap-2 text-sm font-medium sm:col-span-2">
            <input type="checkbox" name="allowDownload" value="1" defaultChecked className="size-4 accent-[var(--brand)]" /> Students may download this file
          </label>
        )}
        <div className="space-y-2 sm:col-span-2">
          <FormMessage state={state} />
          <Button type="submit" disabled={pending || !chapters.length}>
            {pending ? "Saving..." : "Add item"}
          </Button>
          {!chapters.length && <p className="text-xs text-muted">Add a chapter first.</p>}
        </div>
      </form>
    </Card>
  );
}
