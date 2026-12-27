"use client";
import { ClassDraft } from "@/components/class-draft";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Hand, Radio } from "lucide-react";
import { Badge, Button, Card, Field, FormMessage, Input, LinkButton, PageHeader, Panel, Select, buttonClass } from "@/components/ui";
import { VideoPlayer } from "@/components/player";
import { appendMarks, choices, indiaTime, replaySize, type BoardMark, type Command, type Snapshot, type Stroke } from "@/lib/live";
import { formatDate, todayIST } from "@/lib/money";
import type { Room, rollCall } from "@/server/live-classes";
import { Board } from "./board";
import { Camera } from "./camera";

async function post(id: string, cmd: Command) {
  const res = await fetch("/api/live/" + id, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(cmd.type === "sync" ? 12000 : 30000) });
  if (!res.ok) throw Error((await res.json().catch(() => null))?.error ?? "Cannot reach the room. Sign in again or check your connection.");
  return await res.json() as Snapshot;
}

type Props = { room: Room; staff: boolean; roster: Awaited<ReturnType<typeof rollCall>>; userId: string; watermark: string };
export function Classroom({ room, staff, roster, userId, watermark }: Props) {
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
  const queue = useRef(Promise.resolve());
  const finishing = useRef(false);
  const missedMark = useRef(false);
  const [saving, setSaving] = useState(false);
  const chat = useRef<HTMLDivElement>(null);
  const status = room.endedAt ? "ended" : room.startedAt ? "live" : "planned";
  useEffect(() => {
    if (status === "ended") return;
    let after = 0, lastBeat = 0, timer = 0, failures = 0, busy = false, stopped = false, requested = false;
    const board = room.source === "board" && status === "live";
    async function read() {
      if (document.hidden || stopped) return;
      if (busy) { requested = true; return; }
      busy = true;
      clearTimeout(timer);
      const started = Date.now();
      const heartbeat = !board || requested || started - lastBeat >= 2700;
      let more = false;
      requested = false;
      try {
        const data = await post(room.id, { type: "sync", after, heartbeat });
        if (stopped) return;
        failures = 0;
        setOffline(false);
        if (data.status !== status) { refreshStatus(); return; }
        if (status === "planned") return;
        if (heartbeat) lastBeat = started;
        if (data.updates.length) {
          after = data.updates.at(-1)!.id;
          more = data.updates.length === replaySize;
          const added = data.updates.filter(u => u.kind === "stroke").map(u => ({ ...u.body as Stroke, author: u.userId }));
          const point = data.updates.findLast(u => u.kind === "laser" && u.userId !== userId);
          if (point) setLaser(point.body as Stroke);
          if (added.length) setStrokes(old => appendMarks(old, added));
        }
        if (heartbeat || data.updates.length) setState(old => ({ ...old, ...data }));
      } catch {
        if (!stopped) setOffline(true);
        failures++;
      } finally {
        busy = false;
        if (!stopped && !document.hidden) timer = window.setTimeout(read, failures ? Math.min(30000, 2000 * 2 ** failures) : requested || more ? 0 : board ? 1000 : 3000);
      }
    }
    refresh.current = () => { requested = true; void read(); };
    const resume = () => { clearTimeout(timer); refresh.current(); };
    document.addEventListener("visibilitychange", resume);
    void read();
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", resume); };
  }, [room.id, room.source, status, refreshStatus, userId]);
  const send = useCallback(async (cmd: Command) => {
    try {
      await post(room.id, cmd);
      setError("");
      if (cmd.type === "start" || cmd.type === "end") refreshStatus();
      else if (cmd.type === "confirm" || cmd.type === "recording") router.refresh();
      else if (cmd.type !== "signal" && cmd.type !== "stroke") refresh.current();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Try again.");
      return false;
    }
  }, [room.id, router, refreshStatus]);
  const lastMessage = state.messages.at(-1)?.id;
  useEffect(() => {
    if (chat.current) chat.current.scrollTop = chat.current.scrollHeight;
  }, [lastMessage, tab]);
  const poll = state.poll;
  const count = poll?.counts.reduce((a, b) => a + b, 0) ?? 0;
  const muted = state.people.find(p => p.id === userId)?.muted;
  return <>
    {!staff && status === "live" ? <header className="mb-3">
      <h1 className="t-page wrap-anywhere">{room.title}</h1>
      <div className="mt-1 flex items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-2 font-semibold text-brand"><Radio className="size-4" /> Live now · {indiaTime(room.startedAt!)} IST</span>
        <LinkButton size="sm" variant="secondary" href="/classes">Live classes</LinkButton>
      </div>
    </header> : <PageHeader title={room.title} subtitle={status === "ended" ? "Class ended" : status === "planned" ? formatDate(todayIST(room.plannedAt)) + " · " + indiaTime(room.plannedAt) + " IST" : "Live now · " + indiaTime(room.startedAt!) + " IST"}
      actions={<div className="flex flex-wrap gap-2">
        <LinkButton size="sm" variant="secondary" href="/classes">Live classes</LinkButton>
        {staff && status === "live" && <Button size="sm" disabled={saving} onClick={() => setEnding(!ending)}>{ending ? "Keep teaching" : "End class"}</Button>}
        {staff && status === "planned" && <Button onClick={() => send({ type: "start" })}>Start class</Button>}
      </div>} />}
    {offline && <p role="status" className="mb-3 text-warn">Updates paused. Reconnecting…</p>}
    <FormMessage state={{ error }} />
    {status === "planned" && <Card className="p-5">Waiting for the teacher to start this class.</Card>}
    {staff && (ending || (status === "ended" && !room.recording)) &&
      <form className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-4" action={async fd => {
        const recording = String(fd.get("recording") ?? "");
        if (!ending) { await send({ type: "recording", recording }); return; }
        if (finishing.current) return;
        finishing.current = true;
        setSaving(true);
        await queue.current;
        if (missedMark.current) {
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
      {room.recording && <LinkButton href={staff ? "/content/" + room.batchId : "/learn/" + room.batchId}>View recording in study material</LinkButton>}
      {staff && (room.confirmedAt ? <p className="font-bold text-ok">Attendance confirmed</p> :
        <Panel title="Review attendance">
          <p className="mb-3 text-sm text-muted">Checked students attended at least half the class. Adjust the marks before saving. Approved leave is respected.</p>
          <form action={async fd => { await send({ type: "confirm", present: fd.getAll("present").map(String) }); }}>
            {roster.map(p => <label key={p.id} className="flex items-center gap-3 border-t border-line py-3">
              <input className="size-5 accent-brand" type="checkbox" name="present" value={p.id} defaultChecked={p.present} />
              {p.name}<span className="ml-auto text-muted">{Math.floor(p.ms / 60000)}m {Math.floor(p.ms / 1000) % 60}s</span>
            </label>)}
            <Button type="submit" disabled={!roster.length}>Confirm attendance</Button>
          </form>
        </Panel>)}
    </div>}
    {status === "live" && <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,27%)]">
      <div className="min-w-0 space-y-4">
        {room.source === "board" ? <Card className="overflow-hidden">
          <Board staff={staff && !saving} strokes={strokes} laser={laser} userId={userId} cameraOff={!staff && !state.camera} send={stroke => {
            if (finishing.current) return;
            if (stroke.tool === "laser") { void send({ type: "stroke", stroke }); return; }
            queue.current = queue.current.then(async () => { if (!await send({ type: "stroke", stroke })) missedMark.current = true; });
          }} />
          {(staff || state.camera) && <Camera host={userId === room.hostId} student={!staff} userId={userId} state={state} send={send} />}
        </Card> : room.source === "youtube" ? <VideoPlayer itemId={room.id} videoId={room.link} start={0} track={false} watermark={watermark} /> :
          <Card className="p-6"><a href={room.link} className={buttonClass("primary", "md")} target="_blank" rel="noopener noreferrer">Open meeting in a new tab ↗</a>
            <p className="mt-3 text-muted">Return here for polls, doubts and attendance. Only time with this room visible counts automatically.</p></Card>}
      </div>
      <div className="min-w-0 space-y-3">
        <nav className="flex gap-1 rounded-xl border border-line bg-surface p-1" aria-label="Classroom">
          {["Chat", "Poll", "People"].map(label => <button key={label} onClick={() => setTab(label)} aria-pressed={tab === label}
            className="min-h-10 flex-1 rounded-lg font-bold text-muted aria-pressed:bg-brand-tint aria-pressed:text-brand">
            {label}{label === "People" && " " + state.people.length}
            {label === "Poll" && poll && !poll.closed && <span className="ml-2 inline-block size-2 rounded-full bg-brand" />}
          </button>)}
        </nav>
        <div hidden={tab !== "Poll"}>
          <Panel title="Quick poll" actions={poll && <Badge tone={poll.closed ? "ok" : "brand"}>{poll.closed ? "Closed · " : ""}{count} {count === 1 ? "vote" : "votes"}</Badge>}>
            {poll ? <>
              <h3 className="mb-3 text-lg font-semibold wrap-anywhere">{poll.question}</h3>
              <div className="grid grid-cols-2 gap-2 lg:grid-cols-1">
                {choices.map((v, i) => {
                  const pct = count ? Math.round(poll.counts[i] * 100 / count) : 0;
                  const right = poll.correct === v;
                  return <button key={v} disabled={staff || poll.closed}
                    aria-pressed={poll.vote === v} onClick={() => send({ type: "vote", pollId: poll.id, vote: v })}
                    className={"relative overflow-hidden rounded-xl border p-3 text-left " + (right ? "border-ok bg-ok/10 text-ok" : "border-line enabled:hover:border-brand aria-pressed:border-brand aria-pressed:bg-brand-tint")}>
                    <span className="sr-only">Vote </span><span className="flex items-start gap-2"><strong>{v}</strong><span className="min-w-0 flex-1 wrap-anywhere">{poll.options[i]}{right && " ✓ Correct"}</span><strong>{pct}%</strong></span>
                    <span className={"absolute bottom-0 left-0 h-1 transition-[width] " + (right ? "bg-ok" : "bg-brand")} style={{ width: pct + "%" }} />
                  </button>;
                })}
              </div>
              {staff && !poll.closed && <Button className="mt-3 w-full" variant="secondary" onClick={() => send({ type: "closePoll", pollId: poll.id })}>Close poll</Button>}
            </> : !staff && <p className="text-sm text-muted">Your teacher’s next question will appear here.</p>}
            {staff && (!poll || poll.closed) && <form className="mt-3 space-y-2" action={async fd => {
              await send({ type: "poll", question: String(fd.get("question")), options: choices.map(v => String(fd.get(v))), correct: fd.get("correct") as typeof choices[number] });
            }}>
              <Input required name="question" aria-label="Poll question" maxLength={360} placeholder="Ask a question" />
              {choices.map(v => <label key={v} className="flex items-center gap-3 font-semibold">{v}
                <Input name={v} required maxLength={100} aria-label={"Option " + v} placeholder={"Option " + v} /></label>)}
              <label className="flex items-center gap-2 text-sm"><span className="shrink-0">Correct answer</span>
                <Select name="correct" required>{choices.map(v => <option key={v}>{v}</option>)}</Select>
              </label>
              <Button className="w-full" type="submit">Ask poll</Button>
            </form>}
          </Panel>
        </div>
        <div hidden={tab !== "Chat"}>
        <Panel title="Class chat" actions={staff ? <Button variant="ghost" size="sm" onClick={() => send({ type: "clear" })}>Clear chat</Button> :
          <Button variant="secondary" size="sm" disabled={muted} onClick={() => send({ type: "chat", kind: "hand", text: "Raised a hand" })}><Hand className="size-4" />Raise hand</Button>}>
          <div role="log" ref={chat} className="mb-3 max-h-32 space-y-2 overflow-y-auto lg:max-h-72 lg:min-h-32">
            {!state.messages.length && <p className="text-sm text-muted">No messages yet.</p>}
            {state.messages.map(m => <div key={m.id} className="rounded-xl bg-surface-2 p-2 text-sm wrap-anywhere lg:p-3">
              <strong>{m.name}</strong> {m.kind === "doubt" && <Badge tone="warn">Doubt</Badge>}
              <p>{m.text}</p>
              {m.answered ? <span className="font-bold text-ok">Answered</span> : staff && m.kind !== "chat" &&
                <button className="mt-1 font-bold text-brand" onClick={() => send({ type: "answer", id: m.id })}>Mark answered</button>}
            </div>)}
          </div>
          {muted ? <p role="status">Your teacher has muted you.</p> :
            <form action={async () => { if (await send({ type: "chat", text: message, kind })) setMessage(""); }} className="space-y-2">
              <Input required value={message} onChange={e => setMessage(e.target.value)} maxLength={360} aria-label="Message" placeholder="Write a message" />
              <div className="flex gap-2">
                <Select aria-label="Message type" value={kind} onChange={e => setKind(e.target.value === "doubt" ? "doubt" : "chat")}><option value="chat">Chat</option><option value="doubt">Doubt</option></Select>
                <Button type="submit">Send</Button>
              </div>
            </form>}
        </Panel>
        </div>
        <div hidden={tab !== "People"}>
        <Panel title={"Here now · " + state.people.length} actions={<Radio aria-hidden className="size-5 text-ok" />}>
          {state.people.map(p => <div key={p.id} className="flex items-center justify-between gap-2 border-t border-line py-2 text-sm">
            <span>{p.name} {!p.student && <Badge>Staff</Badge>}</span>
            {staff && p.student && <Button variant="ghost" size="sm" onClick={() => send({ type: "mute", userId: p.id, muted: !p.muted })}>{p.muted ? "Unmute" : "Mute"}</Button>}
          </div>)}
        </Panel>
        </div>
      </div>
    </div>}
  </>;
}
