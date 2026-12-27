"use client";

import { useActionState, useState } from "react";
import { ExternalLink, MonitorPlay, Presentation, Video, PlayCircle } from "lucide-react";
import { Button, Field, FormMessage, Input, LinkButton, Select, Textarea, buttonClass } from "@/components/ui";
import { keepForm } from "@/components/keep-form";
import { parseMeeting } from "@/lib/meeting";
import type { savedMeetings } from "@/server/live-classes";

type Result = { error?: string; roomId?: string };
const choices = [
  ["meet", "Google Meet", Video], ["zoom", "Zoom", MonitorPlay],
  ["youtube", "YouTube Live", PlayCircle], ["board", "In-app board", Presentation],
] as const;

export function NewClass({ action, batches, slot, subject, saved, initial, request }: {
  request: string;
  action: (state: Result, data: FormData) => Promise<Result>;
  batches: { id: string; name: string }[]; slot?: string; subject?: string;
  saved: Awaited<ReturnType<typeof savedMeetings>>; initial: string;
}) {
  const [state, submit, pending] = useActionState(action, {});
  const [requestId] = useState(request);
  const [dismissed, dismiss] = useState<Result>();
  const [source, setSource] = useState(initial);
  const [batch, setBatch] = useState(batches[0].id);
  const [time, setTime] = useState("");
  const meeting = source === "meet" || source === "zoom";
  const stored = saved.find(m => m.batchId === batch && meeting && parseMeeting(m.link, source));
  const defaultText = stored ? [stored.link, stored.meetingId && "Meeting ID: " + stored.meetingId, stored.passcode && "Passcode: " + stored.passcode].filter(Boolean).join("\n") : "";
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const key = batch + source;
  const text = drafts[key] ?? defaultText;
  const info = meeting && parseMeeting(text, source);
  return <form {...keepForm(submit)} onChange={() => dismiss(state)} className="space-y-3.5">
    <h2 className="text-xl font-bold">Where will you teach?</h2>
    <input type="hidden" name="slot" value={slot ?? ""} />
    <input type="hidden" name="requestId" value={requestId} />
    <input type="hidden" name="source" value={meeting ? "meeting" : source} />
    {meeting && <input type="hidden" name="provider" value={source} />}
    <div className="grid grid-cols-2 gap-2">
      {choices.map(([value, name, Icon]) => <button type="button" key={value} aria-pressed={source === value}
        onClick={() => { dismiss(state); setSource(value); }} className="flex min-h-12 items-center gap-2 rounded-xl border border-line px-3 text-left text-sm font-bold hover:border-brand aria-pressed:border-brand aria-pressed:bg-brand-tint aria-pressed:text-brand">
        <Icon size={18} className="shrink-0" /> {name}
      </button>)}
    </div>
    <Field label="Batch"><Select name="batchId" value={batch} onChange={e => setBatch(e.target.value)}>{batches.map(b => <option value={b.id} key={b.id}>{b.name}</option>)}</Select></Field>
    {meeting && <div key={key} className="space-y-3 rounded-xl bg-background p-3">
      <a href={source === "meet" ? "https://meet.google.com/new" : "https://zoom.us/start/videomeeting"} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "md", "w-full")}>
        {source === "meet" ? "Create a Meet link" : "Start a Zoom meeting"} <ExternalLink size={15} />
      </a>
      <Field label="Paste the meeting link or full invitation" hint={info ? "Found " + (info.provider === "meet" ? "Google Meet" : "Zoom") + (info.meetingId ? " · ID " + info.meetingId : "") + (info.passcode ? " · Passcode included" : "") : "Copy the invitation from the new tab, then paste it here."}>
        <Textarea name="link" required maxLength={12000} rows={2} value={text} onChange={e => setDrafts({ ...drafts, [key]: e.target.value })} placeholder={source === "meet" ? "https://meet.google.com/…" : "https://zoom.us/j/…"} />
      </Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="reuse" value="yes" defaultChecked={!!stored} className="size-5 accent-brand" />Use the same link every day</label>
    </div>}
    {source === "youtube" && <Field label="YouTube Live link or ID"><Input required name="link" /></Field>}
    <Field label="Class title"><Input name="title" required minLength={2} maxLength={100} defaultValue={subject} /></Field>
    {!slot && <Field label="Start time (IST)" hint="Leave blank to start now."><Input type="datetime-local" name="time" value={time} onChange={e => setTime(e.target.value)} /></Field>}
    {dismissed !== state && <FormMessage state={state} />}
    {dismissed !== state && state.roomId && <LinkButton href={"/classes/" + state.roomId} variant="secondary">Open running class</LinkButton>}
    <Button type="submit" loading={pending} className="w-full" size="lg">{time ? "Schedule class" : "Start live class"}</Button>
  </form>;
}
