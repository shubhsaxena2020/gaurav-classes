"use client";
import { clientId } from "@/lib/client-id";
import dynamic from "next/dynamic";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Hand, Radio } from "lucide-react";
import { Badge, Button, Card, Field, FormMessage, Input, LinkButton, PageHeader, Panel, Select, buttonClass } from "@/components/ui";
import { appendMarks, choices, indiaTime, queueCommand, replaySize, type BoardMark, type Command, type PendingCommand, type Snapshot, type Stroke } from "@/lib/live";
import { keepDraft, readDraft } from "@/lib/device-drafts";
import { formatDate, todayIST } from "@/lib/money";
import type { Room, rollCall } from "@/server/live-classes";
import { JoinMeeting } from "./join";
import { meetingNames, parseMeeting } from "@/lib/meeting";

const VideoPlayer = dynamic(() => import("@/components/player").then(m => m.VideoPlayer), {
  loading: () => <p role="status" className="grid aspect-video place-items-center">Opening video…</p>,
});
const Board = dynamic(() => import("./board").then(m => m.Board));
const Camera = dynamic(() => import("./camera").then(m => m.Camera));
const StreamSetup = dynamic(() => import("./stream-setup").then(m => m.StreamSetup));
const ClassDraft = dynamic(() => import("@/components/class-draft").then(m => m.ClassDraft));

class Refused extends Error { constructor(message: string, readonly roomId?: string) { super(message); } }
async function post(id: string, cmd: Command, cancel?: AbortSignal) {
  const timeout = AbortSignal.timeout(cmd.type === "sync" ? cmd.version ? 145000 : 35000 : 55000);
  const res = await fetch("/api/live/" + id, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cmd), signal: cancel ? AbortSignal.any([timeout, cancel]) : timeout });
  if (res.status === 409) {
    const { error, roomId } = await res.json();
    throw new Refused(error, roomId);
  }
  if (res.status === 400 || res.status === 403) throw new Refused((await res.json().catch(() => null))?.error ?? "This action is no longer available.");
  if (!res.ok) throw Error((await res.json().catch(() => null))?.error ?? "Cannot reach the room. Sign in again or check your connection.");
  return await res.json() as Snapshot & { warning?: string; version?: string; bell?: unknown };
}

function Countdown({ start }: { start: Date }) {
  const [seconds, setSeconds] = useState<number>();
  useEffect(() => {
    const tick = () => setSeconds(Math.max(0, Math.ceil((start.getTime() - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [start]);
  return <Card className="space-y-2 p-6 text-center">
    {!!seconds && <p className="text-sm font-semibold text-muted">Starts in</p>}
    {!!seconds && <p role="timer" className="text-4xl font-bold tabular-nums">
      {[Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, "0")).join(":")}
    </p>}
    <p>Waiting for the teacher to start this class. This page updates automatically.</p>
  </Card>;
}

type Props = { room: Room; staff: boolean; canEnd: boolean; roster: Awaited<ReturnType<typeof rollCall>>; userId: string; watermark: string };
export function Classroom({ room, staff, canEnd, roster, userId, watermark }: Props) {
  const router = useRouter();
  const [state, setState] = useState<Snapshot>({ status: "live", camera: null, people: [], poll: null, messages: [], updates: [] });
  const [strokes, setStrokes] = useState<BoardMark[]>([]);
  const [laser, setLaser] = useState<Stroke>();
  const [tab, setTab] = useState("Chat");
  useEffect(() => {
    if (!laser) return;
    const timer = setTimeout(() => setLaser(undefined), 1600);
    return () => clearTimeout(timer);
  }, [laser]);
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [running, setRunning] = useState("");
  const meeting = room.source === "meeting" ? parseMeeting(room.link) : null;
  const noteKey = "gc.notes." + userId + "." + room.id;
  const [notes, setNotes] = useState(() => readDraft<string>(noteKey) ?? "");
  const [noteSaved, setNoteSaved] = useState(true);
  const [offline, setOffline] = useState(false);
  const [ending, setEnding] = useState(false);
  const [message, setMessage] = useState("");
  const [kind, setKind] = useState<"chat" | "doubt">("chat");
  const refresh = useRef(() => {});
  const changing = useRef(0);
  const refreshStatus = useCallback(() => {
    // Let an in-flight navigation finish before retrying a failed transition.
    if (Date.now() - changing.current < 20000) return;
    changing.current = Date.now();
    router.refresh();
  }, [router]);
  const draftKey = "gc.live." + userId + "." + room.id;
  const queue = useRef<PendingCommand[]>([]);
  const [outbox, setOutbox] = useState<PendingCommand[]>([]);
  const [stored, setStored] = useState(true);
  const [sent, setSent] = useState(false);
  const saveQueue = useCallback((next: PendingCommand[]) => {
    queue.current = next;
    setStored(keepDraft(draftKey, next.length ? next : null));
    setOutbox(next);
  }, [draftKey]);
  const enqueue = (cmd: PendingCommand) => {
    const next = cmd.type === "vote" || cmd.type === "closePoll" ? cmd : { ...cmd, clientId: clientId() };
    saveQueue(queueCommand(queue.current, next));
    setSent(false);
    setError("");
    refresh.current();
  };
  const finishing = useRef(false);
  const missedMark = useRef(false);
  const [saving, setSaving] = useState(false);
  const chat = useRef<HTMLDivElement>(null);
  const status = room.endedAt ? "ended" : room.startedAt ? "live" : "planned";
  useEffect(() => {
    if (status === "ended") {
      keepDraft(draftKey, null);
      return;
    }
    queue.current = readDraft<PendingCommand[]>(draftKey) ?? [];
    let after = 0, lastBeat = 0, timer = 0, failures = 0, busy = false, stopped = false, requested = false;
    const waiting = !staff && room.source !== "board" && status === "live";
    const board = room.source !== "youtube" && !waiting && status === "live";
    let version = "", pending: AbortController | undefined;
    async function read() {
      if (document.hidden || stopped) return;
      if (!navigator.onLine) { setOffline(true); return; }
      if (busy) { requested = true; return; }
      busy = true;
      clearTimeout(timer);
      const started = Date.now();
      const heartbeat = !board || requested || queue.current.length > 0 || started - lastBeat >= 2700;
      let more = false;
      const cursor = waiting ? requested || queue.current.length ? "" : version : undefined;
      requested = false;
      try {
        pending = new AbortController();
        const data = await post(room.id, { type: "sync", after, heartbeat, version: cursor }, pending.signal);
        pending = undefined;
        version = data.version ?? "";
        if (!stopped && data.bell) window.dispatchEvent(new CustomEvent("live-bell", { detail: data.bell }));
        if (stopped) return;
        failures = 0;
        if (data.warning) setWarning(data.warning);
        setOffline(false);
        if (data.status !== status) {
          if (finishing.current) return;
          if (data.status === "ended" && queue.current.length) {
            saveQueue([]);
            setError("Class ended before your pending work could be sent.");
          }
          refreshStatus();
          return;
        }
        if (status === "planned") return;
        if (heartbeat) lastBeat = started;
        if (data.updates.length) {
          after = data.updates.at(-1)!.id;
          more = data.updates.length === replaySize;
          if (more) version = "";
          const added = data.updates.filter(u => u.kind === "stroke").map(u => ({ ...u.body as Stroke, author: u.userId }));
          const point = data.updates.findLast(u => u.kind === "laser" && u.userId !== userId);
          if (point) setLaser(point.body as Stroke);
          if (added.length) setStrokes(old => appendMarks(old, added));
        }
        if (heartbeat || data.updates.length) setState(old => ({ ...old, ...data }));
        // Restore presence before replay. Never transfer an old answer to a replacement poll.
        for (const item of heartbeat ? queue.current.slice(0, 20) : []) {
          if (stopped || !queue.current.includes(item)) continue;
          try {
            if (item.type === "vote" && "poll" in data && (!data.poll || data.poll.id !== item.pollId || data.poll.closed)) {
              throw new Refused("The poll closed or changed before your answer arrived.");
            }
            await post(room.id, item);
            setSent(true);
          } catch (e) {
            if (!(e instanceof Refused)) throw e;
            if (item.type === "stroke") missedMark.current = true;
            setError(e.message);
          }
          saveQueue(queue.current.filter(c => c !== item));
          requested = true;
        }
      } catch {
        if (pending?.signal.aborted) return;
        if (!stopped) setOffline(true);
        failures++;
      } finally {
        busy = false;
        if (!stopped && !document.hidden) timer = window.setTimeout(read, failures ? Math.min(30000, 2000 * 2 ** failures) + Math.random() * 1200 : requested || more ? 0 : waiting ? 300 + Math.random() * 1200 : board ? 1000 : 3000);
      }
    }
    refresh.current = () => { requested = true; pending?.abort(); void read(); };
    const resume = () => { clearTimeout(timer); pending?.abort(); if (!document.hidden) timer = window.setTimeout(refresh.current, Math.random() * 1800); };
    const pause = () => { pending?.abort(); clearTimeout(timer); setOffline(true); };
    window.addEventListener("online", resume);
    window.addEventListener("offline", pause);
    document.addEventListener("visibilitychange", resume);
    timer = window.setTimeout(() => { setOutbox(queue.current); void read(); }, 0);
    return () => {
      stopped = true;
      pending?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", pause);
    };
  }, [room.id, room.source, status, refreshStatus, userId, draftKey, saveQueue, staff]);
  const send = useCallback(async (cmd: Command) => {
    try {
      await post(room.id, cmd);
      setError("");
      if (cmd.type === "start" || cmd.type === "end") refreshStatus();
      else if (cmd.type === "confirm" || cmd.type === "recording" || cmd.type === "recreate") router.refresh();
      else if (cmd.type !== "signal" && cmd.type !== "stroke") refresh.current();
      return true;
    } catch (e) {
      setRunning(e instanceof Refused ? e.roomId ?? "" : "");
      setError(e instanceof Error ? e.message : "Try again.");
      return false;
    }
  }, [room.id, router, refreshStatus]);
  const lastMessage = state.messages.at(-1)?.id;
  useEffect(() => {
    if (chat.current) chat.current.scrollTop = chat.current.scrollHeight;
  }, [lastMessage, tab]);
  const poll = state.poll;
  const pendingVote = outbox.find(c => c.type === "vote" && c.pollId === poll?.id);
  const count = poll?.counts.reduce((a, b) => a + b, 0) ?? 0;
  const muted = state.people.find(p => p.id === userId)?.muted;
  const here = 1 + state.people.filter(p => p.here && p.id !== userId).length;
  return <>
    {status === "live" ? <header data-live-wait={!staff && room.source !== "board" || undefined} className="mb-3 sm:flex sm:items-center sm:justify-between sm:gap-4">
      <h1 className="t-page wrap-anywhere">{room.title}</h1>
      <div className="mt-1 flex shrink-0 flex-wrap items-center gap-2 text-sm">
        <span className="mr-auto flex items-center gap-1.5 font-semibold text-brand"><Radio className="size-4" /> Live now · {indiaTime(room.startedAt!)} IST</span>
        <LinkButton size="sm" variant="secondary" href="/classes">Live classes</LinkButton>
        {canEnd && <Button size="sm" disabled={saving} onClick={() => setEnding(!ending)}>{ending ? "Keep teaching" : "End class"}</Button>}
      </div>
    </header> : <PageHeader title={room.title} subtitle={status === "ended" ? "Class ended" : formatDate(todayIST(room.plannedAt)) + " · " + indiaTime(room.plannedAt) + " IST"}
      actions={<div className="flex flex-wrap gap-2">
        <LinkButton size="sm" variant="secondary" href="/classes">Live classes</LinkButton>
        {staff && !room.managed && status === "planned" && (room.source === "board" || room.link) && <Button onClick={() => send({ type: "start" })}>Start class</Button>}
      </div>} />}
    {status === "live" && (offline || outbox.length > 0 || sent) && <p role="status" data-testid="room-sync"
      className={"mb-3 rounded-xl p-3 text-sm font-semibold " + (offline || outbox.length ? "bg-warn-tint text-warn" : "bg-ok-tint text-ok")}>
      {offline && "Connection lost. Reconnecting… "}
      {outbox.length ? <>{outbox.length} pending · {stored ? "Saved on this device" : "Kept in memory only"}. Keep this tab open. Poll answers must arrive before the poll closes.</> :
        offline ? "Keep this tab open while you reconnect." : "Sent to class"}
    </p>}
    <FormMessage state={{ error }} />
    {warning && <FormMessage state={{ error: warning }} />}
    {room.managed && staff && userId === room.hostId && status === "planned" && <StreamSetup id={room.id} />}
    {staff && status === "planned" && !room.link && room.source !== "board" &&
      <div className="mb-4 space-y-2 rounded-xl bg-warn-tint p-4">
        <p>No joining link yet. You can also paste your link in Ask AI.</p>
        {userId === room.hostId && <Button disabled={saving} onClick={async () => {
          setSaving(true);
          try { await send({ type: "recreate" }); } finally { setSaving(false); }
        }}>Create the {room.source === "youtube" ? "YouTube" : "Meet"} link again</Button>}
      </div>}
    {running && <LinkButton href={"/classes/" + running}>Open running class</LinkButton>}
    {status === "planned" && <Countdown start={room.plannedAt} />}
    {staff && (ending || (status === "ended" && !room.recording)) &&
      <form className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-4" action={async fd => {
        const recording = String(fd.get("recording") ?? "");
        if (!ending) { await send({ type: "recording", recording }); return; }
        if (finishing.current) return;
        finishing.current = true;
        setSaving(true);
        // Marks wait on this device until the server has them. Give them up to 10 seconds.
        for (const until = Date.now() + 10000; queue.current.length && Date.now() < until;) {
          refresh.current();
          await new Promise(done => setTimeout(done, 400));
        }
        if (queue.current.length) {
          setError("Some changes are still being sent. Check the connection, then press Finish class again.");
        } else if (missedMark.current) {
          missedMark.current = false;
          setError("Some board marks did not save. Check the board and add them again before finishing.");
        } else if (await send({ type: "end", recording })) return;
        finishing.current = false;
        setSaving(false);
      }}>
        <Field className="min-w-0 flex-1 basis-64" label={room.source === "youtube" ? "Recording link (defaults to this YouTube live stream)" : "Recording link (optional at end, publish later if needed)"}>
          <Input name="recording" placeholder="https://" required={!ending} />
        </Field>
        <Button type="submit">{ending ? "Finish class" : "Publish recording"}</Button>
      </form>}
    {status === "ended" && <div className="space-y-4">
      {staff && <ClassDraft id={room.id}/>}
      {room.source === "youtube" && room.recording === room.link && <VideoPlayer itemId={room.id} videoId={room.link} start={0} track={false} watermark={watermark} />}
      {room.recording && <LinkButton href={staff ? "/content/" + room.batchId : "/learn/" + room.batchId}>View recording in study material</LinkButton>}
      {staff && (room.confirmedAt ? <p className="font-bold text-ok">Attendance confirmed</p> :
        <Panel title="Review attendance">
          <p className="mb-3 text-sm text-muted">{meeting ? "Attendance is an estimate from Join taps. Check the meeting roster before confirming." : "Checked students attended at least half the class. Adjust the marks before saving."} Approved leave is respected.</p>
          <form action={async fd => { await send({ type: "confirm", present: fd.getAll("present").map(String) }); }}>
            {roster.map(p => <label key={p.id} className="flex items-center gap-3 border-t border-line py-3">
              <input className="size-5 accent-brand" type="checkbox" name="present" value={p.id} defaultChecked={p.present} />
              {p.name}<span className="ml-auto text-muted">{meeting ? (p.joined ? "Joined" : "No join recorded") : `${Math.floor(p.ms / 60000)}m ${Math.floor(p.ms / 1000) % 60}s`}</span>
            </label>)}
            <Button type="submit" disabled={!roster.length}>Confirm attendance</Button>
          </form>
        </Panel>)}
    </div>}
    {status === "live" && <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(21rem,28%)] lg:gap-5">
      <div className="min-w-0 space-y-4">
        {meeting && <Card className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold">Class companion</h2>
            {staff ? <a href={meeting.url} className={buttonClass("primary", "lg")} target="_blank" rel="noopener noreferrer">
              Join on {meetingNames[meeting.provider]}</a> : <JoinMeeting id={room.id} provider={meeting.provider} />}
          </div>
          {!staff && <p className="font-semibold">{state.people.some(p => p.id === room.hostId && p.here) ? "Teacher present in the companion" : "Teacher not visible in the companion"}</p>}
          {(room.meetingId || room.passcode) && <p className="flex flex-wrap gap-x-5 text-sm wrap-anywhere">
            {room.meetingId && <span>Meeting ID <strong>{room.meetingId}</strong></span>}
            {room.passcode && <span>Passcode <strong>{room.passcode}</strong></span>}
          </p>}
          <p className="text-sm text-muted">{staff ? `${state.people.filter(p => p.student && p.joined).length} joined · ${state.people.filter(p => p.student && p.here).length} in the companion now. See People for names.` :
            "Join opens the meeting in another tab or app. We record the tap, not how long you attend. Return here for doubts, polls and notes."}</p>
        </Card>}
        {room.source !== "youtube" ? <Card className="overflow-hidden">
          <Board staff={staff && !saving} strokes={strokes} laser={laser} userId={userId} cameraOff={room.source === "board" && !staff && !state.camera} send={stroke => {
            if (finishing.current) return;
            if (stroke.tool === "laser") { void send({ type: "stroke", stroke }); return; }
            enqueue({ type: "stroke", stroke });
          }} />
          {room.source === "board" && (staff || state.camera) && <Camera host={userId === room.hostId} student={!staff} userId={userId} state={state} send={send} />}
        </Card> : <VideoPlayer live itemId={room.id} videoId={room.link} start={0} track={false} watermark={watermark} />}
      </div>
      <div className="min-w-0 space-y-3">
        <nav className="flex gap-1 rounded-xl border border-line bg-surface p-1" aria-label="Classroom">
          {["Chat", "Poll", "People"].map(label => <button key={label} onClick={() => setTab(label)} aria-pressed={tab === label}
            className="min-h-10 flex-1 rounded-lg font-bold text-muted aria-pressed:bg-brand-tint aria-pressed:text-brand">
            {label}{label === "People" && " " + here}
            {label === "Poll" && poll && !poll.closed && <span className="ml-2 inline-block size-2 rounded-full bg-brand" />}
          </button>)}
        </nav>
        <div hidden={tab !== "Poll"}>
          <Panel title="Quick poll" actions={poll && (staff || poll.closed) && <Badge tone={poll.closed ? "ok" : "brand"}>{poll.closed ? "Closed · " : ""}{count} {count === 1 ? "vote" : "votes"}</Badge>}>
            {poll ? <>
              <h3 className="mb-3 text-lg font-semibold wrap-anywhere">{poll.question}</h3>
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-1">
                {choices.map((v, i) => {
                  const pct = count ? Math.round(poll.counts[i] * 100 / count) : 0;
                  const right = poll.correct === v;
                  return <button key={v} disabled={staff || poll.closed}
                    aria-pressed={(pendingVote?.type === "vote" ? pendingVote.vote : poll.vote) === v} onClick={() => enqueue({ type: "vote", pollId: poll.id, vote: v })}
                    className={"relative overflow-hidden rounded-xl border p-3 text-left " + (right ? "border-ok bg-ok/10 text-ok" : "border-line enabled:hover:border-brand aria-pressed:border-brand aria-pressed:bg-brand-tint")}>
                    <span className="sr-only">Vote </span><span className="flex items-start gap-2"><strong>{v}</strong><span className="min-w-0 flex-1 wrap-anywhere">{poll.options[i]}{right && " ✓ Correct"}</span>{(staff || poll.closed) && <strong>{pct}%</strong>}</span>
                    <span className={"absolute bottom-0 left-0 h-1 transition-[width] " + (right ? "bg-ok" : "bg-brand")} style={{ width: pct + "%" }} />
                  </button>;
                })}
              </div>
              {staff && !poll.closed && <Button className="mt-3 w-full" variant="secondary" disabled={outbox.some(c => c.type === "closePoll")} onClick={() => enqueue({ type: "closePoll", pollId: poll.id })}>Close poll</Button>}
            </> : !staff && <p className="text-sm text-muted">Your teacher’s next question will appear here.</p>}
            {staff && (!poll || poll.closed) && <form className="mt-3 space-y-2" action={async fd => {
              enqueue({ type: "poll", previous: poll?.id ?? null, question: String(fd.get("question")), options: choices.map(v => String(fd.get(v))), correct: fd.get("correct") as typeof choices[number] });
            }}>
              <Input required name="question" aria-label="Poll question" maxLength={360} placeholder="Ask a question" />
              {choices.map(v => <label key={v} className="flex items-center gap-3 font-semibold">{v}
                <Input name={v} required maxLength={100} aria-label={"Option " + v} placeholder={"Option " + v} /></label>)}
              <label className="flex items-center gap-2 text-sm"><span className="shrink-0">Correct answer</span>
                <Select name="correct" required>{choices.map(v => <option key={v}>{v}</option>)}</Select>
              </label>
              <Button className="w-full" type="submit" disabled={outbox.some(c => c.type === "poll")}>Ask poll</Button>
            </form>}
          </Panel>
        </div>
        <div hidden={tab !== "Chat"}>
        <Panel title="Class chat" actions={staff ? <Button variant="ghost" size="sm" onClick={() => send({ type: "clear" })}>Clear chat</Button> :
          <Button variant="secondary" size="sm" disabled={muted} onClick={() => enqueue({ type: "chat", kind: "hand", text: "Raised a hand" })}><Hand className="size-4" />Raise hand</Button>}>
          <div role="log" aria-label="Class messages" tabIndex={0} ref={chat} className="mb-3 max-h-32 space-y-2 overflow-y-auto lg:max-h-72 lg:min-h-32">
            {!state.messages.length && <p className="text-sm text-muted">No messages yet.</p>}
            {state.messages.map(m => <div key={m.id} className="rounded-xl bg-surface-2 p-2 text-sm wrap-anywhere lg:p-3">
              <strong>{m.name}</strong> {m.kind === "doubt" && <Badge tone="warn">Doubt</Badge>}
              <p>{m.text}</p>
              {m.answered ? <span className="font-bold text-ok">Answered</span> : staff && m.kind !== "chat" &&
                <button className="mt-1 font-bold text-brand" onClick={() => send({ type: "answer", id: m.id })}>Mark answered</button>}
            </div>)}
          </div>
          {muted ? <p role="status">Your teacher has muted you.</p> :
            <form action={() => { if (message.trim()) { enqueue({ type: "chat", text: message, kind }); setMessage(""); } }} className="space-y-2">
              <Input required value={message} onChange={e => setMessage(e.target.value)} maxLength={360} aria-label="Message" placeholder="Write a message" />
              <div className="flex gap-2">
                <Select aria-label="Message type" value={kind} onChange={e => setKind(e.target.value === "doubt" ? "doubt" : "chat")}><option value="chat">Chat</option><option value="doubt">Doubt</option></Select>
                <Button type="submit">Send</Button>
              </div>
            </form>}
        </Panel>
        </div>
        <div hidden={tab !== "People"}>
        <Panel title={"Here now · " + here} actions={<Radio aria-hidden className="size-5 text-ok" />}>
          {!state.people.some(p => p.id === userId) && <p className="py-2 text-sm">You</p>}
          {state.people.map(p => <div key={p.id} className="flex items-center justify-between gap-2 border-t border-line py-2 text-sm">
            <span>{p.name} {!p.student && <Badge>Staff</Badge>} {meeting && p.joined && <Badge tone="ok">{p.here ? "Joined" : "Joined earlier"}</Badge>}</span>
            {staff && p.student && <Button variant="ghost" size="sm" onClick={() => send({ type: "mute", userId: p.id, muted: !p.muted })}>{p.muted ? "Unmute" : "Mute"}</Button>}
          </div>)}
        </Panel>
        </div>
        {meeting && <Panel title="My notes">
          <textarea aria-label="My notes" className="w-full rounded-xl border border-line bg-surface p-3 text-sm" rows={4} value={notes}
            onChange={e => { setNotes(e.target.value); setNoteSaved(keepDraft(noteKey, e.target.value)); }} />
          <p className="text-xs text-muted">{noteSaved ? "Private to this tab. Copy before closing." : "Could not save. Copy your notes before leaving."}</p>
        </Panel>}
      </div>
    </div>}
  </>;
}
