"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Hand, Radio } from "lucide-react";
import { Badge, Button, Card, Field, FormMessage, Input, LinkButton, PageHeader, Panel, Select, buttonClass } from "@/components/ui";
import { VideoPlayer } from "@/components/player";
import { choices, indiaTime, type Command, type Snapshot, type Stroke } from "@/lib/live";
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
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [ending, setEnding] = useState(false);
  const [message, setMessage] = useState("");
  const [question, setQuestion] = useState("");
  const [kind, setKind] = useState<"chat" | "doubt">("chat");
  const refresh = useRef(() => {});
  const queue = useRef(Promise.resolve());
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
      requested = false;
      try {
        const data = await post(room.id, { type: "sync", after, heartbeat });
        if (stopped) return;
        failures = 0;
        setOffline(false);
        if (data.status !== status) { router.refresh(); return; }
        if (status === "planned") return;
        if (heartbeat) lastBeat = started;
        if (data.updates.length) {
          after = data.updates.at(-1)!.id;
          const added = data.updates.filter(u => u.kind === "stroke").map(u => u.body as Stroke);
          if (added.length) setStrokes(old => [...old, ...added]);
        }
        if (heartbeat || data.updates.length) setState(old => ({ ...old, ...data }));
      } catch {
        if (!stopped) setOffline(true);
        failures++;
      } finally {
        busy = false;
        if (!stopped && !document.hidden) timer = window.setTimeout(read, failures ? Math.min(30000, 2000 * 2 ** failures) : requested ? 0 : board ? 1000 : 3000);
      }
    }
    refresh.current = () => { requested = true; void read(); };
    const resume = () => { clearTimeout(timer); refresh.current(); };
    document.addEventListener("visibilitychange", resume);
    void read();
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", resume); };
  }, [room.id, room.source, status, router]);
  const send = useCallback(async (cmd: Command) => {
    try {
      await post(room.id, cmd);
      setError("");
      if (["start", "end", "confirm", "recording"].includes(cmd.type)) router.refresh();
      else if (cmd.type !== "signal" && cmd.type !== "stroke") refresh.current();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Try again.");
      return false;
    }
  }, [room.id, router]);
  const lastMessage = state.messages.at(-1)?.id;
  useEffect(() => {
    if (chat.current) chat.current.scrollTop = chat.current.scrollHeight;
  }, [lastMessage]);
  const poll = state.poll;
  const count = poll?.counts.reduce((a, b) => a + b, 0) ?? 0;
  const muted = state.people.find(p => p.id === userId)?.muted;
  return <>
    <PageHeader title={room.title} subtitle={status === "ended" ? "Class ended" : status === "planned" ? formatDate(todayIST(room.plannedAt)) + " · " + indiaTime(room.plannedAt) + " IST" : "Live now · " + indiaTime(room.startedAt!) + " IST"}
      actions={<div className="flex flex-wrap gap-2">
        <LinkButton size="sm" variant="secondary" href="/classes">Live classes</LinkButton>
        {staff && status === "live" && <Button size="sm" onClick={() => setEnding(!ending)}>{ending ? "Keep teaching" : "End class"}</Button>}
        {staff && status === "planned" && <Button onClick={() => send({ type: "start" })}>Start class</Button>}
      </div>} />
    {offline && <p role="status" className="mb-3 text-warn">Updates paused. Reconnecting…</p>}
    <FormMessage state={{ error }} />
    {status === "planned" && <Card className="p-5">Waiting for the teacher to start this class.</Card>}
    {staff && (ending || (status === "ended" && !room.recording)) &&
      <form className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-surface p-4" action={async fd => {
        await send({ type: ending ? "end" : "recording", recording: String(fd.get("recording") ?? "") });
      }}>
        <Field className="min-w-0 flex-1 basis-64" label={room.source === "youtube" ? "Recording link (defaults to this YouTube live stream)" : "Recording link (optional at end, publish later if needed)"}>
          <Input name="recording" placeholder="https://" required={!ending} />
        </Field>
        <Button type="submit">{ending ? "Finish class" : "Publish recording"}</Button>
      </form>}
    {status === "ended" && <div className="space-y-4">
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
    {status === "live" && <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-4">
        {room.source === "board" ? <Card className="overflow-hidden">
          <Board staff={staff} strokes={strokes} send={stroke => {
            queue.current = queue.current.then(async () => { await send({ type: "stroke", stroke }); });
          }} />
          <Camera host={userId === room.hostId} student={!staff} userId={userId} state={state} send={send} />
        </Card> : room.source === "youtube" ? <VideoPlayer itemId={room.id} videoId={room.link} start={0} track={false} watermark={watermark} /> :
          <Card className="p-6"><a href={room.link} className={buttonClass("primary", "md")} target="_blank" rel="noopener noreferrer">Open meeting in a new tab ↗</a>
            <p className="mt-3 text-muted">Return here for polls, doubts and attendance. Only time with this room visible counts automatically.</p></Card>}
        <Panel title="Quick poll" actions={poll && <Badge tone="brand">{count} votes</Badge>}>
          {poll ? <>
            <h3 className="mb-3 text-lg wrap-anywhere">{poll.question}</h3>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {choices.map((v, i) => {
                const pct = count ? Math.round(poll.counts[i] * 100 / count) : 0;
                return <button key={v} disabled={staff} aria-label={"Vote " + v} aria-pressed={poll.vote === v} onClick={() => send({ type: "vote", pollId: poll.id, vote: v })}
                  className="rounded-xl border border-line p-3 text-left enabled:hover:border-brand aria-pressed:border-brand aria-pressed:bg-brand-tint">
                  <span className="flex justify-between font-bold">{v}<span>{pct}%</span></span>
                  <span className="mt-2 block h-2 rounded-full bg-surface-2"><span className="block h-full rounded-full bg-brand transition-all" style={{ width: pct + "%" }} /></span>
                </button>;
              })}
            </div></> : !staff && <p className="text-sm text-muted">Your teacher’s next question will appear here.</p>}
          {staff && <form className="mt-3 flex gap-2" action={async () => { if (await send({ type: "poll", question })) setQuestion(""); }}>
            <Input required aria-label="Poll question" value={question} maxLength={360} onChange={e => setQuestion(e.target.value)} placeholder="Question with A, B, C and D options" />
            <Button type="submit">Ask poll</Button>
          </form>}
        </Panel>
      </div>
      <div className="min-w-0 space-y-4">
        <Panel title="Class chat" actions={staff ? <Button variant="ghost" size="sm" onClick={() => send({ type: "clear" })}>Clear chat</Button> :
          <Button variant="secondary" size="sm" disabled={muted} onClick={() => send({ type: "chat", kind: "hand", text: "Raised a hand" })}><Hand className="size-4" />Raise hand</Button>}>
          <div role="log" ref={chat} className="mb-3 max-h-72 min-h-32 space-y-3 overflow-y-auto">
            {!state.messages.length && <p className="text-sm text-muted">No messages yet.</p>}
            {state.messages.map(m => <div key={m.id} className="rounded-xl bg-surface-2 p-3 text-sm wrap-anywhere">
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
        <Panel title={"Here now · " + state.people.length} actions={<Radio aria-hidden className="size-5 text-ok" />}>
          {state.people.map(p => <div key={p.id} className="flex items-center justify-between gap-2 border-t border-line py-2 text-sm">
            <span>{p.name} {!p.student && <Badge>Staff</Badge>}</span>
            {staff && p.student && <Button variant="ghost" size="sm" onClick={() => send({ type: "mute", userId: p.id, muted: !p.muted })}>{p.muted ? "Unmute" : "Mute"}</Button>}
          </div>)}
        </Panel>
      </div>
    </div>}
  </>;
}
