"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, Send, Sparkles, Trash2, X } from "lucide-react";
import { assistantHistoryAction, cancelAssistantAction, clearAssistantHistoryAction, confirmAssistantAction, sendAssistantChoice, sendAssistantMessage } from "@/actions/assistant";
import type { ChatCard } from "@/server/ai/agent/loop";
import { afterChoice, liveAssistant, type Msg } from "./assistant-state";
import { Badge, Button, Card } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";

type Settled = { ok: boolean; text: string; link?: { href: string; label: string } };

let seq = 0;
const nid = () => `local-${++seq}`;

function ResultCard({ c }: { c: Extract<ChatCard, { type: "result" }> }) {
  return (
    <Card className="mt-2 overflow-hidden" data-testid="assistant-result">
      <div className="border-b border-line px-3 py-2 text-sm font-bold">{c.title}</div>
      {c.text && <p className="px-3 py-2 text-sm">{c.text}</p>}
      {c.rows && c.rows.length > 0 && (
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-left text-xs">
            {c.columns && (
              <thead className="bg-surface-2 text-muted">
                <tr>
                  {c.columns.map((h) => (
                    <th key={h} className="px-3 py-1.5 font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody className="divide-y divide-line">
              {c.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((cell, j) => (
                    <td key={j} className="px-3 py-1.5">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function PreviewCard({ c, settled, onSettled }: { c: Extract<ChatCard, { type: "preview" }>; settled?: Settled; onSettled: (id: string, s: Settled) => void }) {
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(c.preview); // rebuilt from the live state when the server says what it showed has changed
  const [rev, setRev] = useState(c.rev); // the revision of the card as rendered: Confirm sends this one
  const act = async (kind: "confirm" | "cancel") => {
    if (busy) return;
    setBusy(true);
    try {
      if (kind === "cancel") {
        await cancelAssistantAction(c.actionId);
        onSettled(c.actionId, { ok: false, text: "Cancelled. Nothing was changed." });
      } else {
        const r = await confirmAssistantAction(c.actionId, rev);
        if (r.refreshed) {
          setLive(r.refreshed.preview);
          setRev(r.refreshed.rev);
          return;
        }
        onSettled(c.actionId, r.ok ? { ok: true, text: r.message ?? "Done.", link: r.link } : { ok: false, text: r.error ?? "That did not go through.", link: r.link });
      }
    } catch {
      onSettled(c.actionId, { ok: false, text: "That did not go through. Check your connection and try again." });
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
      <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 px-3 py-2 text-sm">
        {live.lines.map((l, i) => (
          <div key={i} className="contents">
            <dt className="text-muted">{l.label}</dt>
            <dd className="font-medium">{l.value}</dd>
          </div>
        ))}
      </dl>
      {Array.isArray(c.provenance?.badges) && c.provenance.badges.length ? (
        <p className="mx-3 mb-2 text-xs text-muted" data-testid="assistant-provenance">
          Where the details came from: {c.provenance.badges.join("; ")}.
        </p>
      ) : null}
      {live.warnings?.map((w, i) => (
        <p key={i} className="mx-3 mb-2 rounded-lg bg-warn-tint px-3 py-1.5 text-xs font-medium text-warn">
          {w}
        </p>
      ))}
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
        <div className="flex items-center gap-2 border-t border-line px-3 py-2">
          <Button size="sm" type="button" loading={busy} onClick={() => act("confirm")} data-testid="assistant-confirm">
            <Check className="size-4" aria-hidden /> Confirm
          </Button>
          <Button size="sm" variant="secondary" type="button" disabled={busy} onClick={() => act("cancel")} data-testid="assistant-cancel">
            <X className="size-4" aria-hidden /> Cancel
          </Button>
          {busy && <span className="text-xs text-muted">Working. Test papers can take a minute or two.</span>}
        </div>
      )}
    </Card>
  );
}

function ChoicesCard({ c, onPick, disabled }: { c: Extract<ChatCard, { type: "choices" }>; onPick: (choiceId: string, index: number, label: string) => void; disabled: boolean }) {
  return (
    <Card className="mt-2 p-3" data-testid="assistant-choices">
      <p className="mb-2 text-sm font-semibold">{c.question}</p>
      <div className="flex flex-wrap gap-2">
        {c.options.map((o, i) => (
          <Button key={i} size="sm" variant="secondary" type="button" disabled={disabled || !c.choiceId} onClick={() => onPick(c.choiceId, i, o)}>
            {o}
          </Button>
        ))}
      </div>
    </Card>
  );
}

/** The chat itself: used inside the side panel (Ctrl+J) and on the full /assistant page. */
export function AssistantChat({ compact = false }: { compact?: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [settled, setSettled] = useState<Record<string, Settled>>({});
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  const [loaded, setLoaded] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    assistantHistoryAction().then((h) => {
      if (!live) return;
      setMsgs(h.map((m) => ({ id: m.id, role: m.role as "user" | "assistant", content: m.content, cards: m.cards as ChatCard[] })));
      setLoaded(true);
    });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [msgs, pending]);

  const send = useCallback(
    (raw: string) => {
      const t = raw.trim();
      if (!t || pending) return;
      setMsgs((m) => [...m, { id: nid(), role: "user", content: t, cards: [] }]);
      setText("");
      start(async () => {
        try {
          const r = await sendAssistantMessage(t);
          setMsgs((m) => [...m, { id: nid(), role: "assistant", content: r.text, cards: r.cards, offline: r.offline }]);
        } catch {
          setMsgs((m) => [...m, { id: nid(), role: "assistant", content: "We could not reach the assistant. Nothing was changed. Please try again.", cards: [], offline: true }]);
        }
      });
    },
    [pending],
  );
  // A button sends the server's own id for the question and a position; the label shown here is only echoed into the chat.
  const sendChoice = useCallback(
    (choiceId: string, index: number, label: string) => {
      if (pending) return;
      start(async () => {
        let r: Awaited<ReturnType<typeof sendAssistantChoice>> | null = null;
        try {
          r = await sendAssistantChoice(choiceId, index);
        } catch {
          r = null;
        }
        // The pressed label is echoed as the user's message only when the server accepted the choice (see afterChoice).
        setMsgs((m) => afterChoice(m, r, label, { user: nid(), assistant: nid() }));
      });
    },
    [pending],
  );
  // Only the choices of the latest answer are live on the server; older cards stay readable but their buttons are off.
  const lastAssistant = liveAssistant(msgs);
  const onSettled = (id: string, s: Settled) => setSettled((o) => ({ ...o, [id]: s }));
  const clear = async () => {
    await clearAssistantHistoryAction();
    setMsgs([]);
    setSettled({});
  };

  return (
    <div className={`flex min-h-0 flex-col ${compact ? "h-[calc(100dvh-7rem)]" : "h-[calc(100dvh-14rem)] min-h-96"}`} data-testid="assistant-chat">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1" aria-live="polite" data-testid="assistant-log">
        {loaded && !msgs.length && (
          <div className="rounded-xl bg-surface-2 p-4 text-sm text-muted">
            <p className="mb-2 font-semibold text-foreground">Ask me to look something up or do a task.</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>Who has fees due in Class 10 Morning?</li>
              <li>Add student Riya Singh, phone 9876500001, class 9</li>
              <li>Kabir ko absent mark karo Class 12 Science Evening me</li>
              <li>Make a 20 question SSC mock test for Bank PO Foundation</li>
            </ul>
            <p className="mt-2 text-xs">Anything that changes data shows a preview first. Nothing is saved until you press Confirm.</p>
          </div>
        )}
        {msgs.map((m) => (
          <div key={m.id} className={m.role === "user" ? "flex justify-end" : ""} data-testid={m.role === "user" ? "assistant-user-msg" : "assistant-reply"} data-offline={m.offline || undefined}>
            <div className={m.role === "user" ? "max-w-[85%] rounded-2xl rounded-br-sm bg-brand px-3 py-2 text-sm text-brand-fg" : "w-full"}>
              {m.role === "assistant" && (
                <div className="mb-1 flex items-center gap-1.5 text-xs text-muted">
                  <Sparkles className="size-3.5" aria-hidden />
                  <Badge tone="neutral">AI</Badge>
                </div>
              )}
              <p className={m.role === "assistant" ? "whitespace-pre-wrap text-sm" : "whitespace-pre-wrap"}>{m.content}</p>
              {m.cards.map((c, i) =>
                c.type === "result" ? (
                  <ResultCard key={i} c={c} />
                ) : c.type === "preview" ? (
                  <PreviewCard key={c.actionId} c={c} settled={settled[c.actionId] ?? (c.closed ? { ok: !!c.closed.link, text: c.closed.message, link: c.closed.link } : undefined)} onSettled={onSettled} />
                ) : (
                  <ChoicesCard key={i} c={c} onPick={sendChoice} disabled={pending || m !== lastAssistant} />
                ),
              )}
            </div>
          </div>
        ))}
        {pending && (
          <p className="flex items-center gap-2 text-sm text-muted" role="status" data-testid="assistant-thinking">
            <Sparkles className="size-4 animate-pulse" aria-hidden /> Working on it
          </p>
        )}
        <div ref={bottom} />
      </div>
      <form
        className="mt-3 flex items-end gap-2 border-t border-line pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <textarea
          data-autofocus
          data-testid="assistant-input"
          aria-label="Message the assistant"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send(text);
            }
          }}
          rows={2}
          maxLength={2000}
          placeholder="Type what you need, in English"
          className="min-h-11 flex-1 resize-none rounded-lg border border-line bg-surface px-3 py-2 text-sm"
        />
        <Button type="submit" loading={pending} disabled={!text.trim()} data-testid="assistant-send" aria-label="Send">
          <Send className="size-4" aria-hidden />
        </Button>
        <Button type="button" variant="ghost" onClick={clear} disabled={pending || !msgs.length} aria-label="Clear history" title="Clear history">
          <Trash2 className="size-4" aria-hidden />
        </Button>
      </form>
      <p className="mt-1 text-xs text-muted">AI can make mistakes. Check every preview before you confirm.</p>
    </div>
  );
}

/** Floating button plus a side panel, opened with Ctrl+J. Mounted once in the staff layout. */
export function AssistantDock() {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  if (path === "/assistant") return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="assistant-open"
        aria-label="Open the AI assistant (Ctrl+J)"
        title="AI assistant (Ctrl+J)"
        className="fixed bottom-20 right-4 z-30 grid size-12 place-items-center rounded-full bg-brand text-brand-fg shadow-pop transition hover:scale-105 lg:bottom-6"
      >
        <Sparkles className="size-5" aria-hidden />
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="AI assistant" description="Staff only. Changes always need your Confirm." side="right" className="sm:w-[min(32rem,96vw)]">
        <AssistantChat compact />
      </Dialog>
    </>
  );
}
