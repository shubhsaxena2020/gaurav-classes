"use client";

import { useActionState, useState, useTransition } from "react";
import { createMeetLink, loadBroadcasts } from "./google";
import { ExternalLink, MonitorPlay, Presentation, Video, PlayCircle } from "lucide-react";
import { Button, Field, FormMessage, Input, LinkButton, Select, Textarea, buttonClass } from "@/components/ui";
import { keepForm } from "@/components/keep-form";
import { parseMeeting } from "@/lib/meeting";
import type { savedMeetings } from "@/server/live-classes";

type Result = { error?: string; roomId?: string; privateId?: string };
const choices = [
  ["meet", "Google Meet", Video], ["zoom", "Zoom", MonitorPlay],
  ["youtube", "YouTube Live", PlayCircle], ["board", "In-app board", Presentation],
] as const;

export function NewClass({ action, batches, slot, timetable, saved, initial, request, youtube, meet }: {
  timetable: { id: string; batchId: string; subject: string; time: string; now: boolean; future: boolean }[];
  youtube: boolean; meet: boolean;
  request: string;
  action: (state: Result, data: FormData) => Promise<Result>;
  batches: { id: string; name: string }[]; slot?: string;
  saved: Awaited<ReturnType<typeof savedMeetings>>; initial: string;
}) {
  const [state, submit, pending] = useActionState(action, {});
  const [requestId] = useState(request);
  const [dismissed, dismiss] = useState<Result>();
  const [source, setSource] = useState(initial);
  const [plan, setPlan] = useState(false);
  const [chosen, setBatch] = useState("");
  const [busy, run] = useTransition();
  const [error, setError] = useState("");
  const [mode, setMode] = useState(youtube ? "create" : "manual");
  const [video, setVideo] = useState("");
  const [broadcasts, setBroadcasts] = useState<Awaited<ReturnType<typeof loadBroadcasts>>["value"]>();
  const [title, setTitle] = useState<string>();
  const [when, setTime] = useState<string>();
  const lesson = timetable.find(o => slot ? o.id === slot : (!chosen || o.batchId === chosen) && (plan ? o.future : o.now));
  const batch = chosen || lesson?.batchId || batches[0].id;
  const time = plan ? when ?? lesson?.time ?? "" : "";
  const selected = batches.find(b => b.id === batch)!;
  const meeting = source === "meet" || source === "zoom";
  const stored = saved.find(m => m.batchId === batch && meeting && parseMeeting(m.link, source));
  const defaultText = stored ? [stored.link, stored.meetingId && "Meeting ID: " + stored.meetingId, stored.passcode && "Passcode: " + stored.passcode].filter(Boolean).join("\n") : "";
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const key = batch + source;
  const text = drafts[key] ?? defaultText;
  const info = meeting && parseMeeting(text, source);
  return <form {...keepForm(submit)} onChange={() => dismiss(state)} className="space-y-2.5 sm:space-y-3.5">
    {!slot && <div className="flex gap-1 rounded-xl bg-background p-1">
      {["Start a class now", "Plan a class"].map((label, i) => <button type="button" key={label} aria-pressed={plan === !!i}
        onClick={() => { setPlan(!!i); setTime(undefined); dismiss(state); }}
        className="min-h-11 flex-1 rounded-lg px-1 text-sm font-bold text-muted aria-pressed:bg-surface aria-pressed:text-brand aria-pressed:shadow-sm">{label}</button>)}
    </div>}
    <input type="hidden" name="slot" value={slot ?? (plan && time === lesson?.time ? lesson.id : "")} />
    <input type="hidden" name="requestId" value={requestId} />
    <input type="hidden" name="source" value={meeting ? "meeting" : source} />
    {meeting && <input type="hidden" name="provider" value={source} />}
    <div className="grid grid-cols-2 gap-2">
      {choices.map(([value, name, Icon]) => <button type="button" key={value} aria-pressed={source === value}
        onClick={() => { dismiss(state); setSource(value); setError(""); }} className="flex min-h-11 items-center gap-2 rounded-xl border border-line px-3 text-left text-sm font-bold hover:border-brand aria-pressed:border-brand aria-pressed:bg-brand-tint aria-pressed:text-brand">
        <Icon size={18} className="shrink-0" /> {name}
      </button>)}
    </div>
    <Field label="Batch"><Select name="batchId" value={batch} onChange={e => { setBatch(e.target.value); setTime(undefined); }}>{batches.map(b => <option value={b.id} key={b.id}>{b.name}</option>)}</Select></Field>
    {meeting && <div key={key} className="space-y-3 rounded-xl bg-background p-3">
      {meet && source === "meet" ? <Button type="button" variant="secondary" loading={busy} className="w-full" onClick={() => run(async () => {
        const res = await createMeetLink();
        setError(res.error ?? "");
        if (res.value) setDrafts(old => ({ ...old, [key]: res.value! }));
      })}>Create a Meet link</Button> : <a href={source === "meet" ? "https://meet.google.com/new" : "https://zoom.us/start/videomeeting"} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", "md", "w-full")}>
        {source === "meet" ? "Create a Meet link" : "Start a Zoom meeting"} <ExternalLink size={15} />
      </a>}
      <Field label="Paste the meeting link or full invitation" hint={info ? "Found " + (info.provider === "meet" ? "Google Meet" : "Zoom") + (info.meetingId ? " · ID " + info.meetingId : "") + (info.passcode ? " · Passcode included" : "") : meet && source === "meet" ? "Create a link above or paste your own." : "Copy the invitation from the new tab, then paste it here."}>
        <Textarea name="link" required maxLength={12000} rows={2} value={text} onChange={e => setDrafts({ ...drafts, [key]: e.target.value })} placeholder={source === "meet" ? "https://meet.google.com/…" : "https://zoom.us/j/…"} />
      </Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="reuse" value="yes" defaultChecked={!!stored} className="size-5 accent-brand" />Use the same link every day</label>
    </div>}
    {source === "youtube" && <div className="space-y-1.5">
      {youtube && <Field label="YouTube broadcast"><Select name="youtubeMode" value={mode} onChange={e => {
        setMode(e.target.value); setError("");
        if (e.target.value === "existing") run(async () => {
          const res = await loadBroadcasts();
          setBroadcasts(res.value); setError(res.error ?? "");
        });
      }}>
        <option value="create">Create an unlisted stream</option>
        <option value="existing">Use a stream I already made</option>
        <option value="manual">Paste a link · manual start</option>
      </Select></Field>}
      {mode === "existing" && <Select aria-label="My broadcasts" value={broadcasts?.some(b => b.id === video) ? video : ""} onChange={e => {
        const b = broadcasts?.find(b => b.id === e.target.value);
        setVideo(e.target.value);
        if (!b) return;
        setTitle(b.title);
        const start = new Date(Date.parse(b.time) + 330 * 60000);
        if (!slot && !b.live && +start > Date.now() + 330 * 60000) { setPlan(true); setTime(start.toISOString().slice(0, 16)); }
        else setPlan(false);
      }}>
        <option value="">{busy ? "Loading…" : broadcasts?.length ? "Choose a broadcast or paste below" : "Paste a broadcast below"}</option>
        {broadcasts?.map(b => <option key={b.id} value={b.id}>{b.live ? "Live" : "Upcoming"} · {b.title} · {b.privacy}</option>)}
      </Select>}
      {mode !== "create" && <Field label="YouTube Live link or ID"><Input required name="link" value={video} onChange={e => setVideo(e.target.value)} /></Field>}
      <p className="text-xs text-muted">{mode === "manual" ? "Use an unlisted video with embedding on. Start and stop it on YouTube." : "The class opens when YouTube goes live. Anyone with an unlisted video link can forward it."}</p>
    </div>}
    <Field label="Class title"><Input name="title" required minLength={2} maxLength={100} value={title ?? (lesson?.subject || selected.name)} onChange={e => setTitle(e.target.value)} /></Field>
    {plan && <Field label="Start time (IST)"><Input type="datetime-local" required name="time" value={time} onChange={e => setTime(e.target.value)} /></Field>}
    {error && <FormMessage state={{ error }} />}
    {dismissed !== state && <FormMessage state={state} />}
    {dismissed !== state && state.privateId && <label className="flex items-center gap-2 text-sm font-bold">
      <input type="checkbox" name="unlist" value={state.privateId} required onChange={e => e.stopPropagation()} />Switch this broadcast to Unlisted
    </label>}
    {dismissed !== state && state.roomId && <LinkButton href={"/classes/" + state.roomId} variant="secondary">Open running class</LinkButton>}
    <Button type="submit" loading={pending} disabled={busy} className="w-full" size="lg">{plan ? "Schedule class" : source === "youtube" && mode === "create" ? "Set up YouTube Live" : "Start live class"}</Button>
  </form>;
}
