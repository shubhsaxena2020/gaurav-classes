"use client";

import { useRef, useState } from "react";
import { Check, X } from "lucide-react";
import Link from "@/components/ui/link";
import { cancelAssistantAction, confirmAssistantAction } from "@/actions/assistant";
import type { ChatCard } from "@/server/ai/agent/loop";
import type { Role } from "@/lib/permissions";
import { Badge, Button, Card } from "@/components/ui";
import { allowedPage } from "./assistant-buttons";

export type Settled = { ok: boolean; text: string; link?: { href: string; label: string } };

export function PreviewCard({ c, settled, onSettled, role }: { role: Role; c: Extract<ChatCard, { type: "preview" }>; settled?: Settled; onSettled: (id: string, s: Settled) => void }) {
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
