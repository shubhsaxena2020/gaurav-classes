"use client";
import { clientId } from "@/lib/client-id";

import dynamic from "next/dynamic";
import { memo, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "@/components/ui/link";
import { Copy, Pencil, ArrowDown, ArrowUpRight, BookOpen, ChartColumn, Check, ClipboardCheck, ClipboardList, Clock3, GraduationCap, History, IndianRupee, MessageSquarePlus, NotebookText, Paperclip, Sparkles, Users, X, type LucideIcon } from "lucide-react";
import { cancelAssistantAction, confirmAssistantAction } from "@/actions/assistant";
import type { ChatCard } from "@/server/ai/agent/loop";
import type { Role } from "@/lib/permissions";
import { Badge, Button, Card } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { emptyReply, requestTurn, watchReply, type Reply } from "./assistant-stream";
import { Answer as Markdown, answerText, DataTable } from "./assistant-markdown";
import { allowedPage, nextButtons } from "./assistant-buttons";
import { chatHome, openChat } from "@/actions/assistant-chats";
import { Composer } from "./assistant-composer";
import { WorkSteps } from "./assistant-steps";

const Answer = memo(Markdown);
const RichResult = memo(dynamic(() => import("./assistant-cards").then(m => m.RichResult), { loading: () => <p role="status">Opening card…</p> }));
const PastChats = dynamic(() => import("./assistant-history").then(m => m.PastChats));
type Home = Awaited<ReturnType<typeof chatHome>>;
type Viewer = { name: string; role: Role };
type Msg = { id: string; working?: boolean; stopped?: boolean } & ({ role: "user"; content: string; files?: string[] } | ({ role: "assistant" } & Reply));
type Settled = { ok: boolean; text: string; link?: { href: string; label: string } };

function starters(role: Role, day: Home["day"]): [LucideIcon, string][] {
  const batch = day.batch ? " for " + day.batch : "";
  const topic = day.subject ? " in " + day.subject : "";
  const schedule: [LucideIcon, string] = [Clock3, day.count ? "Show today’s class times" + batch : "When is the next class" + batch + "?"];
  if (role === "super_admin") return [
    [ChartColumn, "Show today’s net fee collections"], [ClipboardList, "What needs my attention today?"],
    [IndianRupee, "Which fees are overdue today?"], [Users, "Compare attendance across my batches this week"],
  ];
  if (role === "branch_admin") return [
    [ClipboardList, "Which enquiries need a call today?"], [IndianRupee, "Show fees overdue" + batch], schedule, [Users, "List this week’s new admissions"],
  ];
  if (role === "teacher") return [schedule, [ClipboardCheck, "Show today’s attendance" + batch],
    [ChartColumn, "Which topics need revision" + batch + "?"], [NotebookText, "Show pending homework" + batch]];
  if (role === "student") return [schedule, [GraduationCap, "Help me practise my weak topics" + topic],
    [NotebookText, "What homework is due today?"], [ChartColumn, "Show my latest test scores"]];
  return [schedule, [ClipboardCheck, "Show my child’s attendance this month"],
    [IndianRupee, "What fees are due as of today?"], [ChartColumn, "Show my child’s latest results"]];
}

function ResultCard({ c }: { c: Extract<ChatCard, { type: "result" }> }) {
  return <Card className="space-y-2 p-3" data-testid="assistant-result">
    <h3 className="font-bold">{c.title}</h3>
    {c.text && <Answer text={c.text} />}
    {!!c.rows?.length && <DataTable label={c.title} columns={c.columns} rows={c.rows} />}
  </Card>;
}

function PreviewCard({ c, settled, onSettled, role }: { role: Role; c: Extract<ChatCard, { type: "preview" }>; settled?: Settled; onSettled: (id: string, s: Settled) => void }) {
  const [busy, setBusy] = useState<"confirm" | "cancel">();
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [token, setToken] = useState(c.actionId);
  const [omit, setOmit] = useState<number[]>([]);
  const [live, setLive] = useState(c.preview); // rebuilt from the live state when the server says what it showed has changed
  const act = async (kind: "confirm" | "cancel") => {
    if (lock.current) return;
    lock.current = true;
    setBusy(kind);
    setError("");
    try {
      if (kind === "cancel") {
        const result = await cancelAssistantAction(token);
        if (!result.ok) return setError("Couldn’t cancel this preview. Check its status before trying again.");
        onSettled(c.actionId, { ok: false, text: "Cancelled. Nothing was changed." });
      } else {
        const r = await confirmAssistantAction(token, omit);
        if (r.refreshed) {
          setToken(r.refreshed.actionId);
          setOmit([]);
          setLive(r.refreshed.preview);
          setError("Details have changed. Check the updated preview before confirming.");
          return;
        }
        onSettled(c.actionId, r.ok ? { ok: true, text: r.message ?? "Done.", link: r.link } : { ok: false, text: r.error ?? "That did not go through." });
      }
    } catch {
      setError("Couldn’t check the result. Check your connection and try again.");
    } finally {
      lock.current = false;
      setBusy(undefined);
    }
  };
  return (
    <Card className="mt-2 overflow-hidden border-brand" data-testid="assistant-preview" data-tool={c.tool}>
      <div className="flex items-center gap-2 border-b border-line bg-brand-tint px-3 py-2">
        <span className="shrink-0"><Badge tone="brand">Preview</Badge></span>
        <span className="min-w-0 break-words text-sm font-bold">{live.title}</span>
      </div>
      <dl className="grid grid-cols-[minmax(0,35%)_1fr] gap-x-4 gap-y-1 px-3 py-2 text-sm">
        {live.lines.map((l, i) => (
          <div key={i} className="contents">
            <dt className="break-words text-muted">
              {c.tool === "do_action" && live.lines.length > 1 && <label>
                <input type="checkbox" aria-label={"Include line " + (i+1)} checked={!omit.includes(i)} disabled={!!busy || !!settled}
                  onChange={e => setOmit(e.target.checked ? omit.filter(n => n !== i) : [...omit,i])} /> {i+1}. </label>}
              {l.label}</dt>
            <dd className={"whitespace-pre-wrap break-words font-medium" + (omit.includes(i) ? " line-through opacity-60" : "")}>{l.value.includes(" → ") ? <>
                <span className="block text-muted"><span className="sr-only">Before </span>{l.value.split(" → ")[0]}</span>
                <span className="block font-bold"><span aria-hidden>→ </span><span className="sr-only">After </span>{l.value.slice(l.value.indexOf(" → ") + 3)}</span>
              </> : l.value}</dd>
          </div>
        ))}
      </dl>
      {live.warnings?.map((w, i) => (
        <p key={i} className="mx-3 mb-2 rounded-lg bg-warn-tint px-3 py-1.5 text-xs font-medium text-warn">
          {w}
        </p>
      ))}
      {error && <p role="alert" className="px-3 py-2 text-sm text-warn">{error}</p>}
      {settled ? (
        <p role="status" data-testid="assistant-settled" className={`px-3 py-2 text-sm font-medium ${settled.ok ? "text-ok" : "text-muted"}`}>
          {settled.ok && <Check className="mr-1 inline size-4" aria-hidden />}
          {settled.text}{" "}
          {settled.link && allowedPage(role, settled.link.href) && (
            <Link href={settled.link.href} className="font-bold underline">
              {settled.link.label}
            </Link>
          )}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
          <Button type="button" className="min-h-11 flex-1" loading={busy === "confirm"} disabled={!!busy || omit.length === live.lines.length} onClick={() => act("confirm")} data-testid="assistant-confirm">
            <Check className="size-4" aria-hidden /> Confirm
          </Button>
          <Button variant="secondary" type="button" className="min-h-11 flex-1" loading={busy === "cancel"} disabled={!!busy} onClick={() => act("cancel")} data-testid="assistant-cancel">
            <X className="size-4" aria-hidden /> Cancel
          </Button>
          {busy && <span role="status" className="w-full text-sm text-muted">{busy === "cancel" ? "Cancelling…" : "Saving your changes…"}</span>}
        </div>
      )}
    </Card>
  );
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

const offlineMessage = "AI is offline right now. Your message will stay here.";

function CopyAnswer({ text }: { text: string }) {
  const [label, setLabel] = useState("Copy");
  async function copy() {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(text);
      else {
        const input = document.createElement("textarea");
        input.value = text;
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.append(input);
        try {
          input.select();
          if (!document.execCommand("copy")) throw new Error();
        } finally { input.remove(); }
      }
      setLabel("Copied");
    } catch { setLabel("Select the text to copy"); }
    setTimeout(() => setLabel("Copy"), 2000);
  }
  return <button type="button" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted hover:text-foreground" onClick={copy}>
    <Copy size={15} aria-hidden /> {label}
  </button>;
}

export function AssistantChat({ name, role, initial, compact = false }: Viewer & { initial?: Home; compact?: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>(initial?.messages ?? []);
  const [chats, setChats] = useState(initial?.chats ?? []);
  const [day, setDay] = useState(initial?.day);
  const [history, setHistory] = useState(false);
  const [thread, setThread] = useState(initial?.chats[0]?.id);
  const [focus, setFocus] = useState(0);
  const [editing, setEditing] = useState(false);
  const cache = useRef(new Map<string, Msg[]>());
  const root = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState<Record<string, Settled>>({});
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [loaded, setLoaded] = useState(!!initial);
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

  const hydrated = !!initial;
  useEffect(() => {
    let live = true;
    const streams = running.current;
    if (!hydrated) chatHome().then(data => {
      if (!live) return;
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
    if (!thread || !follow.current) return;
    // Keep the start of a long paper or report in view as it arrives.
    const last = thread.lastElementChild;
    if (last && last.clientHeight > thread.clientHeight) {
      thread.scrollTop += last.getBoundingClientRect().top - thread.getBoundingClientRect().top;
    } else thread.scrollTop = thread.scrollHeight;
  }, [msgs, pending]);

  // A reload loses the response stream, but the server still owns the claimed turn.
  useEffect(() => {
    if (!waiting || thread === undefined) return;
    return watchReply(() => openChat(thread), next => {
      const tail = next.at(-1);
      if (tail?.working) { setNotice(""); return false; }
      setMsgs(next);
      setNotice(!tail ? "This chat is no longer available." : tail.role === "user" && !tail.stopped ? "The reply was interrupted. Edit your message to try again." : "");
      return true;
    }, expired => {
      setNotice(expired ? "Couldn’t reconnect after a minute. Check your connection and reopen this chat to see if the reply was saved." : "Reconnecting to this chat…");
      if (expired) setMsgs(prev => prev.map(m => m.id === waiting ? { ...m, working: false } : m));
    });
  }, [waiting, thread]);

  const activeId = useRef("");
  async function stopTurn() {
    const id = waiting ?? activeId.current;
    if (!id) return;
    request.current?.abort();
    if (thread !== undefined) running.current.delete(thread);
    request.current = null;
    activeId.current = "";
    setStreaming(false);
    setMsgs(prev => prev.map(m => m.id !== id ? m : m.role === "user" ? { ...m, stopped: true, working: false } :
      { ...m, cards: m.cards.filter(c => c.type !== "preview" && c.type !== "paper"), steps: [], suggestions: [], stopped: true }));
    setFocus(n => n + 1);
    try {
      const response = await fetch("/api/assistant/turn", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cancel: id }), keepalive: true });
      if (!response.ok || !(await response.json()).stopped) setNotice("Couldn’t confirm Stop. Check the chat before sending again.");
    } catch { setNotice("Couldn’t reach the server to stop this message."); }
  }
  const retries = useRef(new Map<string, { reply: Reply; id: string; message: string; files: File[]; attachments: string[] }>());
  async function send(prompt?: string, retryLast = false) {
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
    const update = (next: Reply) => {
      if (signal.aborted) return;
      const replace = (prev: Msg[]) => prev.map((m): Msg => m.id === id ? { ...next, id, role: "assistant" } : m);
      if (controller === request.current) setMsgs(replace);
      const saved = cache.current.get(conversation);
      if (saved) cache.current.set(conversation, replace(saved));
    };
    follow.current = true;
    setAway(false);
    setStreaming(true);
    setNotice("");
    if (!prompt && (!retryLast || text.trim() === message)) { setText(""); setFiles([]); }
    if (resume) setMsgs(prev => prev.map(m => m.id === id && m.role === "assistant" ? { ...m, error: undefined, offline: false } : m));
    else setMsgs(prev => [...prev, { id: id + "-user", role: "user", content: message, files: attached.map(f => f.name) }, { ...emptyReply, role: "assistant", id }]);
    try {
      const reply = await requestTurn(message, attached, signal, update, id, attachments, conversation, resume ? previous.reply : undefined);
      if (signal.aborted) return;
      update(reply);
      if (reply.offline || reply.error) {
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

  const active = msgs.length > 0;
  const lastUser = msgs.findLast(m => m.role === "user");
  const last = msgs.at(-1);
  const onSettled = (id: string, s: Settled) => setSettled(o => ({ ...o, [id]: s }));
  const tasks = day ? starters(role, day) : [];
  const first = name.trim().split(/\s+/)[0];
  return (
    <div ref={root} data-testid="assistant-chat" className={"mx-auto flex min-h-0 w-full max-w-[50rem] flex-col [&_button]:min-h-[44px] [&_a]:min-h-[44px] [overflow-wrap:anywhere] " +
      (compact ? "h-[calc(100dvh-5.5rem-env(safe-area-inset-bottom))]" : "h-[calc(100dvh-10.5rem-env(safe-area-inset-bottom))] lg:h-[calc(100dvh-8.5rem)]")}>
      <div className="flex shrink-0 items-center gap-2 border-b border-line pb-1">
        {!compact && <h1 className="flex shrink-0 items-center gap-1 text-base font-bold"><Sparkles className="size-5 text-brand" aria-hidden /> Ask AI</h1>}
        <span className="hidden items-center gap-1.5 text-xs font-medium text-muted sm:inline-flex" role="status">
          <span className={"size-2 rounded-full " + (status === undefined ? "bg-muted" : status ? "bg-warn" : "bg-ok")} />
          {status === undefined ? "Checking…" : status ? "Offline" : "Connected"}
        </span>
        <div className="ml-auto" />
        {compact && <Link className="grid size-10 place-items-center rounded-xl text-muted hover:bg-surface-2" href="/assistant" aria-label="Open full chat" title="Open full chat"><ArrowUpRight size={19} aria-hidden /></Link>}
        <Button variant="ghost" className="px-2" disabled={clearing || !loaded} onClick={() => setHistory(true)}>
          <History size={17} aria-hidden /> Past chats
        </Button>
        <Button type="button" variant="ghost" className="px-2" onClick={() => selectChat()} disabled={!active || clearing}>
          <MessageSquarePlus size={17} aria-hidden /> New chat
        </Button>
      </div>
      {history && <PastChats open chats={chats} pick={selectChat} change={changeChat} close={() => setHistory(false)} />}
      <span className="sr-only" aria-live="polite" aria-atomic="true">{waiting ? "Still working" : pending ? last?.role === "assistant" && last.steps.findLast(s => s.status === "running")?.label || "Reading your request" :
        last?.role === "assistant" ? last.stopped ? "Stopped" : last.error ? "Reply interrupted" : "Reply ready" : ""}</span>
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
              {m.content && <Answer text={m.content} standalone={!m.cards.length && !m.error && !m.stopped && (!pending || m !== last)} />}
              {m.cards.map((c, i) => c.type === "result" ? <ResultCard key={i} c={c} />
                : c.type === "preview" ? <PreviewCard role={role} key={c.actionId} c={c} settled={settled[c.actionId]} onSettled={onSettled} />
                : c.type === "choices" ? m === last && !m.stopped && !pending && <ChoicesCard key={i} c={c} onPick={send} disabled={disabled} />
                : <RichResult key={i} card={c} role={role} />)}
              <div className="flex flex-wrap items-center gap-3">
              {(!pending || m !== last) && <WorkSteps steps={m.steps} seconds={m.seconds} pending={false} />}
              {m.content && !!answerText(m.content).trim() && !m.offline && (!pending || index !== msgs.length - 1) && <CopyAnswer text={answerText(m.content)} />}
              {m === last && !pending && lastUser && !m.stopped && !m.cards.some(c => c.type === "preview" || c.type === "paper") &&
                (!lastUser.files?.length || !!m.error || !!m.offline) && <Button variant="ghost" disabled={disabled} onClick={() => {
                  if (m.error || m.offline) void send(undefined, true);
                  else void send(lastUser.content);
                }}>Retry</Button>}
              </div>
              {m.error && <p className="text-sm text-muted" role="status">{m.error}</p>}
              {index === msgs.length - 1 && !pending && !m.error && !m.offline && !!m.suggestions.length &&
                <div className="flex flex-wrap gap-2">{nextButtons(role, m.cards, m.suggestions).map(({ label, href }) =>
                  href ? <Link key={label} className="inline-flex items-center gap-1 rounded-xl border border-line bg-surface px-4 font-semibold" href={href}>{label}<ArrowUpRight size={16} /></Link> :
                  <Button key={label} variant="secondary" className="h-auto min-h-11 whitespace-normal rounded-2xl py-2 text-left" disabled={disabled} onClick={() => send(label)}>{label}</Button>)}</div>}
            </div>
          ))}
          {waiting && <WorkSteps steps={[{ id: "resume", label: "Still working", status: "running" }]} pending />}
        </div>
        {away && <button aria-label="Latest message" title="New messages" className="absolute bottom-1 right-2 grid size-11 place-items-center rounded-full border border-line bg-surface text-brand shadow-pop" onClick={() => {
          follow.current = true;
          setAway(false);
          if (log.current) log.current.scrollTop = log.current.scrollHeight;
        }}><ArrowDown size={19} aria-hidden /></button>}
      </div>}
      <div className={active ? "shrink-0 pt-3" : "my-auto overflow-y-auto px-1 py-4"}>
        {loaded && !active && day && <p className="mb-2 text-center text-sm font-semibold text-brand">{new Date(day.date + "T12:00:00+05:30").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" })} · {day.count} {day.count === 1 ? "class" : "classes"} today</p>}
        {loaded && !active && <h2 className={(compact ? "text-2xl" : "text-3xl sm:text-4xl") + " mb-6 text-center font-bold"}>Hello, {first}</h2>}
        {editing && <p className="mb-1 text-sm text-muted">Edit and resend as a follow-up. Your original stays in the chat.</p>}
        <Composer {...{ focus, text, setText, files, setFiles, disabled, pending, active }} send={() => send()} stop={stopTurn} />
        {loaded && !active && <div className="mx-auto mt-4 max-w-xl divide-y divide-line">
          {tasks.map(([Icon, label]) => <button type="button" key={label} disabled={disabled} onClick={() => send(label)}
            className="group flex min-h-13 w-full items-center gap-3 rounded-lg px-2 py-3 text-left text-[15px] font-medium hover:bg-surface disabled:opacity-65">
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

export function AssistantDock(viewer: Viewer) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => {
    function toggle(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j" && path !== "/assistant") {
        e.preventDefault();
        setOpen(o => !o);
      }
    }
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, [path]);

  if (path === "/assistant") return null;
  return <>
    <button type="button" onClick={() => setOpen(true)} data-testid="assistant-open" title="Ask AI (Ctrl+J)" aria-keyshortcuts="Control+j"
      className="no-print fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-20 inline-flex min-h-12 items-center gap-2 rounded-full border border-brand/20 bg-surface px-4 text-sm font-bold text-brand shadow-pop hover:bg-brand-tint lg:right-6 lg:bottom-6">
      <Sparkles className="size-5" aria-hidden /> Ask AI
    </button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Ask AI" side="right" className="w-full max-w-none rounded-none sm:w-[min(34rem,96vw)] sm:rounded-l-2xl">
      <div onClick={e => { if ((e.target as Element).closest("a")) setOpen(false); }}>
        <AssistantChat compact {...viewer} />
      </div>
    </Dialog>
  </>;
}
