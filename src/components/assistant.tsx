"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "@/components/ui/link";
import { ArrowDown, ArrowUpRight, BookOpen, ChartColumn, Check, ClipboardCheck, ClipboardList, Clock3, FilePenLine, GraduationCap, History, IndianRupee, MessageSquarePlus, NotebookText, Paperclip, Sparkles, Users, X, type LucideIcon } from "lucide-react";
import { assistantHistoryAction, cancelAssistantAction, clearAssistantHistoryAction, confirmAssistantAction } from "@/actions/assistant";
import { assistantStatus } from "@/app/(app)/assistant/status";
import type { ChatCard } from "@/server/ai/agent/loop";
import type { Role } from "@/lib/permissions";
import { Badge, Button, Card, IconButton } from "@/components/ui";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { applyEvent, readTurn, type Reply } from "./assistant-stream";
import { Answer, DataTable } from "./assistant-markdown";
import { RichResult } from "./assistant-cards";
import { Composer } from "./assistant-composer";
import { WorkSteps } from "./assistant-steps";

type Viewer = { name: string; role: Role };
type Msg = { id: string } & ({ role: "user"; content: string; files?: string[] } | ({ role: "assistant" } & Reply));
type Settled = { ok: boolean; text: string; link?: { href: string; label: string } };

const starters: Record<Role, [LucideIcon, string][]> = {
  super_admin: [
    [ChartColumn, "Show this month’s fees in a graph."],
    [ClipboardList, "Give me a report on the centre."],
    [IndianRupee, "Who should I call about unpaid fees?"],
    [Users, "Compare attendance across batches."],
  ],
  branch_admin: [
    [ClipboardList, "What do I need to do today?"],
    [IndianRupee, "List students with fees due."],
    [Users, "Help me admit a new student."],
    [NotebookText, "Draft a fee reminder for parents."],
  ],
  teacher: [
    [FilePenLine, "Make a 10 question SSC CGL test on percentages."],
    [Clock3, "Show my classes for today."],
    [ChartColumn, "Which topics need more practice?"],
    [NotebookText, "Write revision notes on simple interest."],
  ],
  student: [
    [ChartColumn, "Show me how my test scores have changed."],
    [GraduationCap, "Make a practice test on my weak topics."],
    [Clock3, "When is my next class?"],
    [BookOpen, "Explain percentages step by step."],
  ],
  parent: [
    [ChartColumn, "Show my child’s progress report."],
    [ClipboardCheck, "How often did my child attend this month?"],
    [IndianRupee, "What fees are still due?"],
    [Clock3, "When is my child’s next class?"],
  ],
};

function ResultCard({ c }: { c: Extract<ChatCard, { type: "result" }> }) {
  return <Card className="space-y-2 p-3" data-testid="assistant-result">
    <h3 className="font-bold">{c.title}</h3>
    {c.text && <Answer text={c.text} />}
    {!!c.rows?.length && <DataTable label={c.title} columns={c.columns} rows={c.rows} />}
  </Card>;
}

function PreviewCard({ c, settled, onSettled }: { c: Extract<ChatCard, { type: "preview" }>; settled?: Settled; onSettled: (id: string, s: Settled) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [token, setToken] = useState(c.actionId);
  const [omit, setOmit] = useState<number[]>([]);
  const [live, setLive] = useState(c.preview); // rebuilt from the live state when the server says what it showed has changed
  const act = async (kind: "confirm" | "cancel") => {
    if (busy) return;
    setBusy(true);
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
      setBusy(false);
    }
  };
  return (
    <Card className="mt-2 overflow-hidden border-brand" data-testid="assistant-preview" data-tool={c.tool}>
      <div className="flex items-center gap-2 border-b border-line bg-brand-tint px-3 py-2">
        <Badge tone="brand">Preview</Badge>
        <span className="text-sm font-bold">{live.title}</span>
      </div>
      <dl className="grid grid-cols-[minmax(0,35%)_1fr] gap-x-4 gap-y-1 px-3 py-2 text-sm">
        {live.lines.map((l, i) => (
          <div key={i} className="contents">
            <dt className="break-words text-muted">
              {c.tool === "do_action" && live.lines.length > 1 && <label>
                <input type="checkbox" aria-label={"Include line " + (i+1)} checked={!omit.includes(i)} disabled={busy || !!settled}
                  onChange={e => setOmit(e.target.checked ? omit.filter(n => n !== i) : [...omit,i])} /> {i+1}. </label>}
              {l.label}</dt>
            <dd className={"whitespace-pre-wrap break-words font-medium" + (omit.includes(i) ? " line-through opacity-60" : "")}>{l.value}</dd>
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
          {settled.link && (
            <Link href={settled.link.href} className="font-bold underline">
              {settled.link.label}
            </Link>
          )}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
          <Button type="button" loading={busy} disabled={omit.length === live.lines.length} onClick={() => act("confirm")} data-testid="assistant-confirm">
            <Check className="size-4" aria-hidden /> Confirm
          </Button>
          <Button variant="secondary" type="button" disabled={busy} onClick={() => act("cancel")} data-testid="assistant-cancel">
            <X className="size-4" aria-hidden /> Cancel
          </Button>
          {busy && <span className="text-xs text-muted">Working. Test papers can take a minute or two.</span>}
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

class AttachmentError extends Error {}

async function upload(file: File, signal: AbortSignal) {
  const data = new FormData();
  data.set("file", file);
  const response = await fetch("/api/assistant/files", { method: "POST", body: data, signal });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.id) throw new AttachmentError(result?.error || "Couldn’t attach " + file.name + ". Try a different file.");
  return result.id as string;
}

const emptyReply: Reply = { content: "", cards: [], steps: [], suggestions: [] };

async function requestTurn(text: string, files: File[], signal: AbortSignal, render: (reply: Reply) => void) {
  const started = performance.now();
  let reply = emptyReply;
  try {
    const attachments: string[] = [];
    for (const file of files) attachments.push(await upload(file, signal));
    const response = await fetch("/api/assistant/turn", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, attachments }), signal,
    });
    if (!response.ok || !response.body) {
      const result = await response.json().catch(() => null);
      reply = { ...reply, error: result?.error || "Couldn’t send this message. Please try again." };
    } else {
      await readTurn(response.body, event => {
        reply = applyEvent(reply, event);
        render(reply);
      });
    }
  } catch (error) {
    if (signal.aborted) reply = { ...reply, error: "Stopped." };
    else if (error instanceof TypeError || !navigator.onLine) reply = { ...reply, offline: true };
    else reply = { ...reply, error: error instanceof AttachmentError ? error.message : "The answer was interrupted. Please try again." };
  }
  return { ...reply, seconds: Math.round((performance.now() - started) / 1000) };
}

export function AssistantChat({ name, role, compact = false }: Viewer & { compact?: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [settled, setSettled] = useState<Record<string, Settled>>({});
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<string | null>();
  const [reset, setReset] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState("");
  const [away, setAway] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const request = useRef<AbortController | null>(null);
  const disabled = !loaded || pending || clearing || status !== null;

  useEffect(() => {
    let live = true;
    assistantHistoryAction().then(history => {
      if (live) setMsgs(history.map(m => ({ ...m, steps: [], suggestions: [] })));
    }).catch(() => {
      if (live) setNotice("Couldn’t load earlier messages. Refresh to try again.");
    }).finally(() => { if (live) setLoaded(true); });

    function check() {
      assistantStatus().then(reason => {
        if (live) setStatus(navigator.onLine ? reason : offlineMessage);
      }).catch(() => { if (live) setStatus(offlineMessage); });
    }
    function offline() { setStatus(offlineMessage); }
    if (navigator.onLine) check(); else offline();
    window.addEventListener("offline", offline);
    window.addEventListener("online", check);
    return () => {
      live = false;
      request.current?.abort();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", check);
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

  async function send(prompt?: string) {
    const message = (prompt ?? text).trim();
    if (!message || disabled || request.current) return;
    const attached = prompt ? [] : files;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const id = crypto.randomUUID();
    const update = (next: Reply) => {
      setMsgs(prev => prev.map(m => m.id === id ? { ...next, id, role: "assistant" } : m));
    };
    follow.current = true;
    setAway(false);
    setPending(true);
    setNotice("");
    if (!prompt) { setText(""); setFiles([]); }
    setMsgs(prev => [...prev, { id: id + "-user", role: "user", content: message, files: attached.map(f => f.name) }, { ...emptyReply, role: "assistant", id }]);
    const reply = await requestTurn(message, attached, signal, update);
    update(reply);
    if (reply.offline) setStatus(offlineMessage);
    if (!prompt && (reply.offline || reply.error)) {
      setText(current => current || message);
      setFiles(attached);
    }
    request.current = null;
    setPending(false);
  }

  async function newChat() {
    setClearing(true);
    try {
      if (!(await clearAssistantHistoryAction()).ok) throw new Error();
      setMsgs([]);
      setSettled({});
      setText("");
      setFiles([]);
      setNotice("");
      setAway(false);
      follow.current = true;
    } catch {
      setNotice("Couldn’t clear this chat. Try again.");
    } finally {
      setClearing(false);
    }
  }

  const active = msgs.length > 0;
  const onSettled = (id: string, s: Settled) => setSettled(o => ({ ...o, [id]: s }));
  const tasks = starters[role];
  const first = name.trim().split(/\s+/)[0];
  return (
    <div data-testid="assistant-chat" className={"mx-auto flex min-h-0 max-w-[50rem] flex-col [overflow-wrap:anywhere] " +
      (compact ? "h-[calc(100dvh-5.5rem-env(safe-area-inset-bottom))]" : "h-[calc(100dvh-10.5rem-env(safe-area-inset-bottom))] lg:h-[calc(100dvh-8.5rem)]")}>
      <div className="flex shrink-0 flex-wrap items-center gap-1 pb-2">
        {!compact && <h1 className="mr-2 flex items-center gap-2 text-lg font-bold"><Sparkles className="size-5 text-brand" aria-hidden /> Ask AI</h1>}
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted" role="status">
          <span className={"size-2 rounded-full " + (status === undefined ? "bg-muted" : status ? "bg-warn" : "bg-ok")} />
          {status === undefined ? "Checking…" : status ? "Offline" : "Online"}
        </span>
        <div className="ml-auto" />
        {compact && <Link className="grid size-10 place-items-center rounded-xl text-muted hover:bg-surface-2" href="/assistant" aria-label="Open full chat" title="Open full chat"><ArrowUpRight size={19} aria-hidden /></Link>}
        {active && (away
          ? <IconButton label="Latest message" className="bg-brand-tint text-brand" onClick={() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }}><ArrowDown size={18} aria-hidden /></IconButton>
          : <IconButton label="Earlier messages" onClick={() => { if (log.current) log.current.scrollTop = 0; }}><History size={18} aria-hidden /></IconButton>)}
        <Button type="button" variant="ghost" className="px-2" onClick={() => setReset(true)} disabled={pending || !active || clearing}>
          <MessageSquarePlus size={17} aria-hidden /> New chat
        </Button>
      </div>
      <ConfirmDialog open={reset} onClose={() => setReset(false)} onConfirm={newChat} title="Start a new chat?" body="This clears your earlier messages and cancels unconfirmed previews." confirmLabel="Start new chat" />
      {notice && <p role="alert" className="mb-2 text-sm text-warn">{notice}</p>}
      {status && <div role="alert" className="mb-3 flex items-center justify-between gap-2 rounded-xl bg-warn-tint px-3 py-2 text-sm text-warn">
        <span>{status}</span><Button variant="secondary" onClick={async () => {
          setStatus(undefined);
          setStatus(navigator.onLine ? await assistantStatus().catch(() => offlineMessage) : offlineMessage);
        }}>Try again</Button>
      </div>}
      {!loaded && <p role="status" className="my-auto text-center text-sm text-muted">Opening chat…</p>}
      {active && <div className="relative min-h-0 flex-1">
        <div ref={log} role="log" aria-label="Conversation" data-testid="assistant-log" className="h-full space-y-6 overflow-y-auto overscroll-contain px-1 py-4"
          onScroll={e => {
            const t = e.currentTarget;
            follow.current = t.scrollHeight - t.scrollTop - t.clientHeight < 45;
            setAway(!follow.current);
          }}>
          {msgs.map((m, index) => m.role === "user" ? (
            <div key={m.id} className="flex justify-end" data-testid="assistant-user-msg">
              <div className="max-w-[85%] rounded-3xl rounded-br-lg bg-surface-2 px-4 py-3 ring-1 ring-line">
                {m.files?.map((file, i) => <p key={i} className="mb-1 text-sm font-semibold text-muted"><Paperclip className="mr-1 inline size-4" aria-hidden />{file}</p>)}
                <p className="whitespace-pre-wrap">{m.content}</p>
              </div>
            </div>
          ) : (
            <div key={m.id} className="space-y-3" data-testid="assistant-reply" data-offline={m.offline || undefined}>
              <WorkSteps steps={m.steps} seconds={m.seconds} pending={pending && index === msgs.length - 1} />
              {m.content && <Answer text={m.content} />}
              {m.cards.map((c, i) => c.type === "result" ? <ResultCard key={i} c={c} />
                : c.type === "preview" ? <PreviewCard key={c.actionId} c={c} settled={settled[c.actionId]} onSettled={onSettled} />
                : c.type === "choices" ? <ChoicesCard key={i} c={c} onPick={send} disabled={disabled} />
                : <RichResult key={i} card={c} />)}
              {index === msgs.length - 1 && !pending && m.cards.map((c, i) =>
                c.type === "report" && c.source?.tool === "person_report" && <div key={i} className="flex flex-wrap gap-2">
                  <Button variant="secondary" disabled={disabled} onClick={() => send("Make a PDF of this person report.")}>Make PDF</Button>
                  {c.source.args.kind === "student" && <>
                    {role !== "student" && role !== "parent" && <Button variant="secondary" disabled={disabled} onClick={() => send("Draft a message to the parent about this report. Do not send it.")}>Draft parent message</Button>}
                    <Button variant="secondary" disabled={disabled} onClick={() => send("Make a practice test on the weak topics in this report.")}>Practise weak topics</Button>
                  </>}
                </div>)}
              {m.error && <p className="text-sm text-muted" role="status">{m.error}</p>}
              {index === msgs.length - 1 && !pending && !m.error && !m.offline && !!m.suggestions.length &&
                <div className="flex flex-wrap gap-2">{m.suggestions.map((item, j) =>
                  <Button key={j} variant="secondary" className="h-auto min-h-11 whitespace-normal rounded-2xl py-2 text-left" disabled={disabled} onClick={() => send(item)}>{item}</Button>)}</div>}
            </div>
          ))}
        </div>
      </div>}
      <div className={active ? "shrink-0 pt-3" : "my-auto overflow-y-auto px-1 py-4"}>
        {loaded && !active && <h2 className={(compact ? "text-2xl" : "text-3xl sm:text-4xl") + " mb-6 text-center font-bold"}>Hello, {first}</h2>}
        <Composer {...{ text, setText, files, setFiles, disabled, pending, active }} send={() => send()} stop={() => request.current?.abort()} />
        {loaded && !active && <div className="mx-auto mt-4 max-w-xl divide-y divide-line">
          {tasks.map(([Icon, label]) => <button type="button" key={label} disabled={disabled} onClick={() => send(label)}
            className="group flex min-h-13 w-full items-center gap-3 rounded-lg px-2 py-3 text-left text-[15px] font-medium hover:bg-surface disabled:opacity-65">
            <Icon size={18} className="shrink-0 text-brand" aria-hidden />{label}
            <ArrowUpRight size={16} className="ml-auto shrink-0 text-muted group-hover:text-brand" aria-hidden />
          </button>)}
        </div>}
        {role === "student" && <Link href="/study" className="mx-auto mt-2 flex min-h-10 w-fit items-center gap-2 text-sm font-semibold text-brand"><BookOpen size={16} aria-hidden /> Open study tutor</Link>}
      </div>
      <p className="mt-2 text-center text-xs text-muted">AI can make mistakes. Check details before you confirm.</p>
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
