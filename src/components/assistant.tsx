"use client";
import { clientId } from "@/lib/client-id";

import dynamic from "next/dynamic";
import { memo, useEffect, useRef, useState } from "react";
import Link from "@/components/ui/link";
import { Pencil, ArrowDown, ArrowUpRight, BookOpen, ChartColumn, ClipboardCheck, ClipboardList, Clock3, GraduationCap, History, IndianRupee, MessageSquarePlus, NotebookText, Paperclip, Circle, CircleCheck, Sparkles, Users, type LucideIcon } from "lucide-react";
import type { ChatCard } from "@/server/ai/agent/loop";
import type { Role } from "@/lib/permissions";
import { Button, Card } from "@/components/ui";
import { emptyReply, requestTurn, watchReply, type Reply } from "./assistant-stream";
import { chatHome, openChat } from "@/actions/assistant-chats";
import { Composer } from "./assistant-composer";
import type { Settled } from "./assistant-preview";
import { WorkSteps } from "./assistant-steps";

const Answer = memo(dynamic(() => import("./assistant-markdown").then(m => m.Answer), { loading: () => <p role="status">Opening answer…</p> }));
const DataTable = dynamic(() => import("./assistant-markdown").then(m => m.DataTable));
const CopyAnswer = memo(dynamic(() => import("./assistant-markdown").then(m => m.CopyAnswer)));
const FollowUps = dynamic(() => import("./assistant-markdown").then(m => m.FollowUps));
const RichResult = memo(dynamic(() => import("./assistant-cards").then(m => m.RichResult)));
const PreviewCard = dynamic(() => import("./assistant-preview").then(m => m.PreviewCard), { loading: () => <p role="status">Opening preview…</p> });
const PastChats = dynamic(() => import("./assistant-history").then(m => m.PastChats), { loading: () => <p role="status">Opening past chats…</p> });
type Home = NonNullable<Awaited<ReturnType<typeof chatHome>>>;
type Viewer = { name: string; role: Role };
type Msg = { id: string; working?: boolean; stopped?: boolean } & ({ role: "user"; content: string; files?: string[] } | ({ role: "assistant" } & Reply));

function starters(role: Role, day: Home["day"]): [LucideIcon, string, string?][] {
  const batch = day.batch ? " for " + day.batch : "";
  const topic = day.subject ? " in " + day.subject : "";
  const schedule: [LucideIcon, string] = [Clock3, day.count ? "Show today’s class times" + batch : "When is the next class" + batch + "?"];
  if (role === "super_admin") return [
    [ChartColumn, "Show today’s net fee collections", "Reading the fee records"], [ClipboardList, "What needs my attention today?"],
    [IndianRupee, "Which fees are overdue today?", "Reading the fee records"], [Users, "Compare attendance across my batches this week"],
  ];
  if (role === "branch_admin") return [
    [ClipboardList, "Which enquiries need a call today?"], [IndianRupee, "Show fees overdue" + batch, "Reading the fee records"], schedule, [Users, "List this week’s new admissions"],
  ];
  if (role === "teacher") return [schedule, [ClipboardCheck, "Show today’s attendance" + batch, "Reading the attendance sheet"],
    [ChartColumn, "Which topics need revision" + batch + "?"], [NotebookText, "Show pending homework" + batch]];
  if (role === "student") return [schedule, [GraduationCap, "Help me practise my weak topics" + topic],
    [NotebookText, "What homework is due today?"], [ChartColumn, "Show my latest test scores"]];
  return [schedule, [ClipboardCheck, "Show my child’s attendance this month", "Reading the attendance sheet"],
    [IndianRupee, "What fees are due as of today?", "Reading the fee records"], [ChartColumn, "Show my child’s latest results"]];
}

function ResultCard({ c }: { c: Extract<ChatCard, { type: "result" }> }) {
  return <Card className="space-y-2 p-3" data-testid="assistant-result">
    <h3 className="font-bold">{c.title}</h3>
    {c.text && <Answer text={c.text} />}
    {!!c.rows?.length && <DataTable label={c.title} columns={c.columns} rows={c.rows} />}
  </Card>;
}

function ChoicesCard({ c, onPick, disabled }: { c: Extract<ChatCard, { type: "choices" }>; onPick: (text: string) => void; disabled: boolean }) {
  return (
    <Card className="mt-2 p-3" data-testid="assistant-choices">
      <p className="mb-2 text-sm font-semibold">{c.question}</p>
      <div className="flex flex-wrap gap-2">
        {c.options.map((o, i) => (
          <Button key={i} className="h-auto min-h-11 whitespace-normal py-2" variant="secondary" type="button" disabled={disabled} onClick={() => onPick(o)}>
            {o}
          </Button>
        ))}
      </div>
    </Card>
  );
}

const jobStatus = { running: "Working on your order", waiting: "Not finished yet", stopped: "Stopped. What was finished is kept.", done: "Order finished",
  limit: "This order reached its limit. Ask for what is open as a new order." };

/** The parts of a long order, ticked as each is really done. */
function JobPanel({ job, busy, disabled, onContinue }: { job: NonNullable<Reply["job"]>; busy: boolean; disabled: boolean; onContinue: () => void }) {
  return <Card className="space-y-2 p-3" data-testid="assistant-job" data-status={job.status}>
    <p className="text-sm font-semibold" role="status">{busy ? "Working on your order" : job.status === "done" && job.parts.some(x => !x.done) ? "Closed with parts still open. Ask for them again." : jobStatus[job.status]}</p>
    <ul className="space-y-1">{job.parts.map((p, i) => <li key={i} className="flex gap-2 text-sm">
      {p.done ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-label="Done" /> : <Circle className="mt-0.5 size-4 shrink-0 text-muted" aria-label="Open" />}
      <span className="min-w-0">{p.part}{p.detail && <span className="block text-muted">{p.detail}</span>}</span>
    </li>)}</ul>
    {!busy && (job.status === "waiting" || job.status === "stopped") && <Button type="button" disabled={disabled} onClick={onContinue}>Continue</Button>}
  </Card>;
}

const offlineMessage = "AI is offline right now. Your message will stay here.";

export function AssistantChat({ name, role, initial, compact = false }: Viewer & { initial?: Home | null; compact?: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>(initial?.messages ?? []);
  const [chats, setChats] = useState(initial?.chats ?? []);
  const [day, setDay] = useState(initial?.day);
  const [history, setHistory] = useState(false);
  const [thread, setThread] = useState(initial?.chats[0]?.id);
  const [focus, setFocus] = useState(0);
  const [editing, setEditing] = useState(false);
  const cache = useRef(new Map<string, Msg[]>());
  const channel = useRef<BroadcastChannel | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState<Record<string, Settled>>({});
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [loaded, setLoaded] = useState(!!initial);
  const [unavailable, setUnavailable] = useState(initial === null);
  const [streaming, setStreaming] = useState(false);
  const tail = msgs.at(-1);
  const waiting = tail?.working ? tail.id : undefined;
  const pending = streaming || !!waiting;
  const running = useRef(new Map<string, { id: string; controller: AbortController }>());
  const [status, setStatus] = useState<string | null>();
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState("");
  const [away, setAway] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const request = useRef<AbortController | null>(null);
  const disabled = !loaded || status === undefined || pending || clearing || !!status;

  const hydrated = initial !== undefined;
  useEffect(() => {
    let live = true;
    const streams = running.current;
    if (!hydrated) chatHome().then(data => {
      if (!live) return;
      if (!data) return setUnavailable(true);
      setChats(data.chats);
      setThread(data.chats[0]?.id);
      setDay(data.day);
      setMsgs(data.messages);
    }).catch(() => {
      if (live) setNotice("Couldn’t load earlier messages. Refresh to try again.");
    }).finally(() => { if (live) setLoaded(true); });

    function check() { setStatus(navigator.onLine ? null : offlineMessage); }
    function offline() { setStatus(offlineMessage); }
    if (navigator.onLine) check(); else offline();
    window.addEventListener("offline", offline);
    window.addEventListener("online", check);
    return () => {
      live = false;
      for (const run of streams.values()) run.controller.abort();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", check);
    };
  }, [hydrated]);

  useEffect(() => {
    const box = root.current, viewport = window.visualViewport;
    if (!viewport || !box) return;
    const fit = () => {
      const keyboard = window.innerHeight - viewport.height > 100;
      box.style.maxHeight = keyboard ? Math.max(210, viewport.height - Math.max(0, box.getBoundingClientRect().top - viewport.offsetTop) - 8) + "px" : "";
      if (keyboard && follow.current && log.current) log.current.scrollTop = log.current.scrollHeight;
    };
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
    };
  }, []);

  useEffect(() => {
    const thread = log.current;
    const last = thread?.lastElementChild;
    if (!thread || !last) return;
    // A file card can grow after the stream ends. Leave readers who scrolled up alone.
    const resize = new ResizeObserver(() => {
      if (!follow.current) return;
      if (last.clientHeight > thread.clientHeight) {
        thread.scrollTop += last.getBoundingClientRect().top - thread.getBoundingClientRect().top;
      } else thread.scrollTop = thread.scrollHeight;
    });
    resize.observe(last);
    resize.observe(thread);
    return () => resize.disconnect();
  }, [tail?.id, pending]);

  // A reload loses the response stream, but the server still owns the claimed turn.
  useEffect(() => {
    if (!waiting || thread === undefined || status !== null) return;
    return watchReply(() => openChat(thread), next => {
      const tail = next.at(-1);
      // A running order is shown as it grows.
      if (tail?.working) { setNotice(""); if (tail.role === "assistant") setMsgs(next); return false; }
      setMsgs(next);
      if (tail?.role === "assistant") channel.current?.postMessage(thread);
      setNotice(!tail ? "This chat is no longer available." : tail.role === "user" && !tail.stopped ? "The reply was interrupted. Edit your message to try again." : "");
      return true;
    }, expired => {
      setNotice(expired ? "Couldn’t reconnect after a minute. Check your connection and reopen this chat to see if the reply was saved." : "Reconnecting to this chat…");
      if (expired) setMsgs(prev => prev.map(m => m.id === waiting ? { ...m, working: false } : m));
    });
  }, [waiting, thread, status]);

  const activeId = useRef("");
  async function stopTurn() {
    const last = msgs.at(-1);
    const id = waiting ? last?.role === "assistant" && last.job ? last.job.id : waiting : activeId.current;
    if (!id) return;
    request.current?.abort();
    if (thread !== undefined) running.current.delete(thread);
    request.current = null;
    activeId.current = "";
    setStreaming(false);
    // A long order keeps its hidden drafts, so that Continue can finish them.
    setMsgs(prev => prev.map(m => m.id !== id && !(m.role === "assistant" && m.job?.id === id) ? m : m.role === "user" ? { ...m, stopped: true, working: false } :
      { ...m, cards: m.cards.filter(c => c.type !== "preview" && (!!m.job || c.type !== "paper")), steps: [], suggestions: [], stopped: true, working: false,
        job: m.job && { ...m.job, status: "stopped" as const, auto: false } }));
    setFocus(n => n + 1);
    try {
      const response = await fetch("/api/assistant/turn", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cancel: id }), keepalive: true });
      if (!response.ok || !(await response.json()).stopped) setNotice("Couldn’t confirm Stop. Check the chat before sending again.");
      else channel.current?.postMessage(thread);
    } catch { setNotice("Couldn’t reach the server to stop this message."); }
  }
  const retries = useRef(new Map<string, { reply: Reply; id: string; message: string; files: File[]; attachments: string[] }>());
  // Other tabs announce only an invalidation. Fetch all content under the current session.
  useEffect(() => {
    if (!("BroadcastChannel" in window)) return;
    const updates = new BroadcastChannel("assistant-chats");
    channel.current = updates;
    updates.onmessage = async ({ data: id }) => {
      if (typeof id !== "string" || running.current.has(id) || retries.current.has(id)) return;
      cache.current.delete(id);
      try {
        const home = await chatHome();
        if (updates !== channel.current || running.current.has(id) || retries.current.has(id)) return;
        if (!home) return setUnavailable(true);
        setChats(prev => [
          ...prev.filter(c => (running.current.has(c.id) || retries.current.has(c.id)) && !home.chats.some(h => h.id === c.id)),
          ...home.chats,
        ]);
        if (thread !== id || pending) return;
        const next = home.chats[0]?.id === id ? home.messages : await openChat(id);
        if (updates !== channel.current || request.current || retries.current.has(id)) return;
        setMsgs(next);
        if (!next.length) {
          setThread(undefined);
          setNotice("This chat was deleted in another tab.");
        }
      } catch { setNotice("Couldn’t refresh past chats. Reopen the chat to check for new messages."); }
    };
    return () => { channel.current = null; updates.close(); };
  }, [thread, pending]);

  const interrupted = tail?.role === "assistant" && tail.interrupted ? tail.id : undefined;
  // A lost response can still have been saved. Read it without issuing a third POST.
  useEffect(() => {
    if (!interrupted || thread === undefined || pending || status !== null) return;
    return watchReply(() => openChat(thread), next => {
      const failed = retries.current.get(thread);
      if (!failed || failed.id !== interrupted || request.current) return true;
      const index = next.findIndex(m => m.id === interrupted && m.role === "user");
      if (index < 0 || (!next[index].working && next[index + 1]?.role !== "assistant")) return true;
      retries.current.delete(thread);
      setMsgs(next);
      if (!next[index].working) channel.current?.postMessage(thread);
      setNotice("");
      setText(value => value === failed.message ? "" : value);
      setFiles(value => value === failed.files ? [] : value);
      return true;
    }, expired => { if (expired) setNotice("Couldn’t check for a saved reply. Reopen this chat to check again."); });
  }, [interrupted, pending, status, thread]);

  function updater(msgId: string, conversation: string, controller: AbortController) {
    return (next: Reply) => {
      if (controller.signal.aborted) return;
      const replace = (prev: Msg[]) => prev.map((m): Msg => m.id === msgId ? { ...next, id: msgId, role: "assistant" } : m);
      if (controller === request.current) setMsgs(replace);
      const saved = cache.current.get(conversation);
      if (saved) cache.current.set(conversation, replace(saved));
    };
  }

  // Carries a long order on without the person typing, one request at a time, in the same answer.
  async function goOn(reply: Reply, conversation: string, controller: AbortController, update: (next: Reply) => void) {
    while (!controller.signal.aborted && !reply.error && reply.job?.status === "waiting" && reply.job.auto) {
      update(reply);
      await new Promise(done => setTimeout(done, 2000));
      if (controller.signal.aborted) break;
      reply = await requestTurn("", [], controller.signal, update, reply.job.id, [], conversation, reply, undefined, reply.job.id);
    }
    return reply;
  }

  async function carryOn(msgId: string, from: Reply) {
    if (!from.job || thread === undefined || disabled || request.current) return;
    const conversation = thread, jobId = from.job.id, controller = new AbortController();
    running.current.set(conversation, { id: jobId, controller });
    request.current = controller;
    activeId.current = jobId;
    const update = updater(msgId, conversation, controller);
    setStreaming(true);
    setNotice("");
    try {
      let reply: Reply = await requestTurn("", [], controller.signal, update, jobId, [], conversation, from, undefined, jobId);
      reply = await goOn(reply, conversation, controller, update);
      if (controller.signal.aborted) return;
      // Refused or cut off: what the server holds is what is true.
      if (reply.error) {
        const next = await openChat(conversation);
        if (controller !== request.current) return;
        setMsgs(next);
        setNotice(reply.error);
      } else update(reply);
      channel.current?.postMessage(conversation);
    } finally {
      if (running.current.get(conversation)?.controller === controller) running.current.delete(conversation);
      if (controller === request.current) {
        activeId.current = "";
        request.current = null;
        setStreaming(false);
      }
    }
  }

  async function send(prompt?: string, retryLast = false, activity?: string) {
    const previous = thread === undefined ? undefined : retries.current.get(thread);
    const message = (retryLast && previous ? previous.message : prompt ?? text).trim();
    if (!message || disabled || request.current) return;
    const attached = retryLast && previous ? previous.files : prompt ? [] : files;
    const resume = !prompt && previous?.message === message && previous.files.length === attached.length && attached.every((f, i) => f === previous.files[i]);
    const { id, attachments } = resume ? previous : { id: clientId(), attachments: [] as string[] };
    const conversation = thread ?? clientId();
    retries.current.delete(conversation);
    setThread(conversation);
    setEditing(false);
    const controller = new AbortController();
    running.current.set(conversation, { id, controller });
    setChats(prev => [prev.find(c => c.id === conversation) ?? { id: conversation, title: message.slice(0, 72) }, ...prev.filter(c => c.id !== conversation)]);
    request.current = controller;
    activeId.current = id;
    const { signal } = controller;
    const update = updater(id, conversation, controller);
    follow.current = true;
    setAway(false);
    setStreaming(true);
    setNotice("");
    if (!prompt && (!retryLast || text.trim() === message)) { setText(""); setFiles([]); }
    if (resume) setMsgs(prev => prev.map(m => m.id === id && m.role === "assistant" ? { ...m, error: undefined, offline: false } : m));
    else setMsgs(prev => [...prev, { id: id + "-user", role: "user", content: message, files: attached.map(f => f.name) }, { ...emptyReply, role: "assistant", id }]);
    try {
      let reply: Reply = await requestTurn(message, attached, signal, update, id, attachments, conversation, resume ? previous.reply : undefined, activity);
      reply = await goOn(reply, conversation, controller, update);
      if (signal.aborted) return;
      update(reply);
      if (!reply.error && !reply.offline) void import("./assistant-history").catch(() => {});
      if (!reply.offline && !reply.error) channel.current?.postMessage(conversation);
      // A long order is kept by the server. It is continued from its job, never sent again.
      if (reply.job && reply.error) {
        const next = await openChat(conversation);
        if (controller === request.current) { setMsgs(next); setNotice(reply.error); }
      } else if (reply.offline || reply.error) {
        retries.current.set(conversation, { reply, id, message, files: attached, attachments });
        if (controller !== request.current) return;
        setText(current => current || message);
        if (attached.length) setFiles(attached);
      }
    } finally {
      if (running.current.get(conversation)?.controller === controller) running.current.delete(conversation);
      if (controller === request.current) {
        activeId.current = "";
        request.current = null;
        setStreaming(false);
      }
    }
  }

  async function selectChat(id?: string, discard = false) {
    if (clearing) return;
    if (!discard && thread !== undefined && msgs.length && !notice && !waiting) cache.current.set(thread, msgs);
    setHistory(false);
    setClearing(true);
    try {
      const next = id === undefined ? [] : cache.current.get(id) ?? await openChat(id);
      const existing = id === undefined ? undefined : running.current.get(id);
      request.current = existing?.controller ?? null;
      activeId.current = existing?.id ?? "";
      setStreaming(!!existing);
      if (id !== undefined) cache.current.delete(id);
      setMsgs(next);
      setThread(id);
      setText("");
      setFiles([]);
      setEditing(false);
      setNotice("");
      setAway(false);
      follow.current = true;
      setFocus(n => n + 1);
    } catch { setNotice("Couldn’t open that chat. Try again."); }
    finally { setClearing(false); }
  }
  function changeChat(id: string, title: string | null) {
    channel.current?.postMessage(id);
    if (title !== null) setChats(prev => prev.map(c => c.id === id ? { id, title } : c));
    else {
      setChats(prev => prev.filter(c => c.id !== id));
      running.current.get(id)?.controller.abort();
      running.current.delete(id);
      cache.current.delete(id);
      retries.current.delete(id);
      if (id === thread) void selectChat(undefined, true);
    }
  }

  if (unavailable) return <div className="space-y-2 p-4">
    {!compact && <h1 className="font-bold">Ask AI</h1>}
    <p role="status">Ask AI is unavailable for this account. Contact your centre to check access.</p>
  </div>;
  const active = msgs.length > 0;
  const lastUser = msgs.findLast(m => m.role === "user");
  const last = msgs.at(-1);
  const onSettled = (id: string, s: Settled) => {
    setSettled(o => ({ ...o, [id]: s }));
    channel.current?.postMessage(thread);
  };
  const tasks = day ? starters(role, day) : [];
  const first = name.trim().split(/\s+/)[0];
  return (
    <div ref={root} data-testid="assistant-chat" className={"mx-auto flex min-h-0 w-full max-w-[50rem] flex-col [&_button]:min-h-[44px] [&_a]:min-h-[44px] [overflow-wrap:anywhere] " +
      (compact ? "h-[calc(100dvh-5.5rem-env(safe-area-inset-bottom))]" : "h-[calc(100dvh-10.5rem-env(safe-area-inset-bottom))] lg:h-[calc(100dvh-8.5rem)]")}>
      <div className="@container flex shrink-0 flex-wrap items-center gap-2 border-b border-line pb-1">
        {!compact && <h1 className="flex shrink-0 items-center gap-1 text-base font-bold"><Sparkles className="size-5 text-brand" aria-hidden /> Ask AI</h1>}
        <span className="hidden items-center gap-1.5 text-xs font-medium text-muted sm:inline-flex" role="status">
          <span className={"size-2 rounded-full " + (status === undefined ? "bg-muted" : status ? "bg-warn" : "bg-ok")} />
          {status === undefined ? "Checking…" : status ? "Offline" : "Connected"}
        </span>
        <div className="ml-auto" />
        {away && <button aria-label="Latest message" title="Latest message" className="grid min-w-11 place-items-center rounded-full text-brand hover:bg-brand-tint" onClick={() => {
          follow.current = true;
          setAway(false);
          if (log.current) {
            log.current.scrollTop = log.current.scrollHeight;
            log.current.focus({ preventScroll: true });
          }
        }}><ArrowDown size={19} aria-hidden /></button>}
        {compact && <Link className="grid size-10 place-items-center rounded-xl text-muted hover:bg-surface-2" href="/assistant" aria-label="Open full chat" title="Open full chat"><ArrowUpRight size={19} aria-hidden /></Link>}
        <Button variant="ghost" className="min-w-11 px-2" title="Past chats" disabled={clearing || !loaded} onClick={() => setHistory(true)}>
          <History size={17} aria-hidden /> <span className="@max-[21rem]:sr-only">Past chats</span>
        </Button>
        <Button type="button" variant="ghost" className="min-w-11 px-2" title="New chat" onClick={() => selectChat()} disabled={!active || clearing}>
          <MessageSquarePlus size={17} aria-hidden /> <span className="@max-[21rem]:sr-only">New chat</span>
        </Button>
      </div>
      {history && <PastChats open chats={chats} pick={selectChat} change={changeChat} close={() => setHistory(false)} />}
      <span className="sr-only" aria-live="polite" aria-atomic="true">{waiting ? "Still working" : pending ? last?.role === "assistant" && last.steps.findLast(s => s.status === "running")?.label || "Reading your request" :
        last?.role === "assistant" ? last.stopped ? "Stopped" : last.offline ? "Assistant offline" : last.error ? "Reply interrupted" : "Reply ready" : ""}</span>
      {clearing && <p role="status" className="py-2 text-sm">Opening chat…</p>}
      {notice && <p role="alert" className="mb-2 text-sm text-warn">{notice}</p>}
      {status && <div role="alert" className="mb-3 flex items-center justify-between gap-2 rounded-xl bg-warn-tint px-3 py-2 text-sm text-warn">
        <span>{status}</span>
      </div>}
      {!loaded && <p role="status" className="my-auto text-center text-sm text-muted">Opening chat…</p>}
      {active && <div className="relative min-h-0 flex-1">
        <div ref={log} role="log" aria-live="off" tabIndex={0} aria-label="Conversation" data-testid="assistant-log" className="h-full min-w-0 space-y-4 overflow-y-auto overscroll-contain px-1 py-4"
          onScroll={e => {
            const t = e.currentTarget;
            follow.current = t.scrollHeight - t.scrollTop - t.clientHeight < 45;
            setAway(!follow.current);
          }}>
          {msgs.map((m, index) => m.role === "user" ? (
            <div key={m.id} className="flex justify-end" data-testid="assistant-user-msg">
              <div className="max-w-[88%] rounded-3xl rounded-br-lg bg-surface-2 px-4 py-3 ring-1 ring-line">
                {m.files?.map((file, i) => <p key={i} className="mb-1 text-sm font-semibold text-muted"><Paperclip className="mr-1 inline size-4" aria-hidden />{file}</p>)}
                <p className="whitespace-pre-wrap">{m.content}</p>
                {m.stopped && <span className="block text-sm text-muted">Stopped.</span>}
                {m === lastUser && !pending && <button className="inline-flex items-center gap-1.5 text-sm font-semibold text-muted hover:text-brand" type="button"
                  onClick={() => { setEditing(true); setText(m.content); setFocus(n => n + 1); }}>
                  <Pencil size={14} aria-hidden /> Edit
                </button>}
              </div>
            </div>
          ) : (
            <div key={m.id} className="space-y-3" data-testid="assistant-reply" data-offline={m.offline || undefined}>
              {m.stopped && <p className="text-sm text-muted">Stopped.</p>}
              {pending && m === last && <WorkSteps steps={m.steps} pending />}
              {m.job && !!m.job.parts.length && <JobPanel job={m.job} busy={pending && m === last} disabled={disabled} onContinue={() => carryOn(m.id, m)} />}
              {m.content && <Answer text={m.content} cards={m.cards} role={role} question={msgs[index - 1]?.role === "user" ? msgs[index - 1].content : undefined} standalone={!m.cards.length && !m.error && !m.stopped && (!pending || m !== last)} />}
              {m.cards.map((c, i) => c.type === "result" ? <ResultCard key={i} c={c} />
                : c.type === "preview" ? <PreviewCard role={role} key={c.actionId} c={c} settled={settled[c.actionId]} onSettled={onSettled} />
                : c.type === "choices" ? m === last && !m.stopped && !pending && <ChoicesCard key={i} c={c} onPick={send} disabled={disabled} />
                : <RichResult key={i} card={c} role={role} />)}
              <div className="flex flex-wrap items-center gap-3">
              {(!pending || m !== last) && <WorkSteps steps={m.steps} seconds={m.seconds} pending={false} />}
              {m.content && !m.offline && (!pending || index !== msgs.length - 1) && <CopyAnswer content={m.content} cards={m.cards} role={role} question={msgs[index - 1]?.role === "user" ? msgs[index - 1].content : undefined} />}
              {m === last && !pending && lastUser && !m.stopped && !m.job && !m.cards.some(c => c.type === "preview" || c.type === "paper") &&
                (!lastUser.files?.length || !!m.error || !!m.offline) && <Button variant="ghost" disabled={disabled} onClick={() => {
                  if (m.error || m.offline) void send(undefined, true);
                  else void send(lastUser.content);
                }}>Retry</Button>}
              </div>
              {m.error && <p className="text-sm text-muted" role="status">{m.error}</p>}
              {index === msgs.length - 1 && !pending && !m.error && !m.offline && !!m.suggestions.length &&
                <FollowUps role={role} cards={m.cards} suggestions={m.suggestions} disabled={disabled}
                  onPick={(label, activity) => send(label, false, activity)} />}
            </div>
          ))}
          {waiting && <WorkSteps steps={[{ id: "resume", label: "Still working", status: "running" }]} pending />}
        </div>
      </div>}
      <div className={active ? "max-h-[65%] shrink-0 overflow-y-auto px-1 pt-3" : "my-auto overflow-y-auto px-1 py-4"}>
        {loaded && !active && day && <p className="mb-2 text-center text-sm font-semibold text-brand">{new Date(day.date + "T12:00:00+05:30").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" })} · {day.count} {day.count === 1 ? "class" : "classes"} today</p>}
        {loaded && !active && <h2 className={(compact ? "text-2xl" : "text-3xl sm:text-4xl") + " mb-6 text-center font-bold"}>Hello, {first}</h2>}
        {editing && <p className="mb-1 text-sm text-muted">Edit and resend as a follow-up. Your original stays in the chat.</p>}
        <Composer {...{ focus, text, setText, files, setFiles, disabled, pending, active }} send={() => send()} stop={stopTurn} />
        {loaded && !active && <div className="mx-auto mt-4 max-w-xl divide-y divide-line">
          {tasks.map(([Icon, label, activity]) => <button type="button" key={label} disabled={disabled} onClick={() => send(label, false, activity)}
            className="group flex min-h-13 w-full items-center gap-3 rounded-lg px-2 py-3 text-left text-[1.03rem] font-medium hover:bg-surface disabled:opacity-65">
            <Icon size={18} className="shrink-0 text-brand" aria-hidden />{label}
            <ArrowUpRight size={16} className="ml-auto shrink-0 text-muted group-hover:text-brand" aria-hidden />
          </button>)}
        </div>}
        {!active && role === "student" && <Link href="/study" className="mx-auto mt-2 flex min-h-10 w-fit items-center gap-2 text-sm font-semibold text-brand"><BookOpen size={16} aria-hidden /> Open study tutor</Link>}
      </div>
      <p className="mt-2 text-center text-xs text-muted [@media(max-height:550px)]:hidden">AI can make mistakes. Check details before you confirm.</p>
    </div>
  );
}
