"use client";

import { useState } from "react";
import { ArrowUpRight, FileText } from "lucide-react";
import Link from "@/components/ui/link";
import { Button, Card, buttonClass } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { parseIstLocal } from "@/lib/money";
import { can, type Role } from "@/lib/permissions";
import { previewDocument } from "@/actions/assistant-file-preview";
import { anotherSetAction, onlineDraftAction } from "@/server/ai/agent/documents/action";
import type { FileCard } from "@/server/ai/agent/events";

export type DocumentFile = FileCard & { origin?: string; answerKey?: FileCard };
export const fileId = (href: string) => /^\/api\/assistant\/files\/([\da-f-]{36})$/i.exec(href)?.[1];

/** The card as the turn last sent it. An extra set shows only over the card it was asked from. */
export const shownFile = (card: DocumentFile, extra?: { from: string; file: DocumentFile }) => extra?.from === card.href ? extra.file : card;

export function DocumentCard({ initial, role, download }: {
  initial: DocumentFile; role: Role; download: (file: DocumentFile) => React.ReactNode;
}) {
  const [extra, setExtra] = useState<{ from: string; file: DocumentFile }>();
  const file = shownFile(initial, extra);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  const [schedule, setSchedule] = useState(false);
  const [draft, setDraft] = useState("");
  const id = fileId(file.href);
  if (!id) return null;
  const bank = can(role, "tests.manage") && !!file.origin;
  async function run(task: "set" | "open" | "draft", data?: FormData) {
    if (busy || !id) return;
    setError("");
    setBusy(task);
    try {
      if (task === "open") {
        const text = await previewDocument(id);
        if (text) setPreview(text);
        else setError("No preview available. Try Download to check whether the file has expired.");
      } else if (task === "set") {
        const r = await anotherSetAction(id, !!file.answerKey);
        if ("error" in r) return setError(r.error);
        setExtra({ from: initial.href, file: r.card });
        setSchedule(false);
        setDraft("");
      } else {
        const start = parseIstLocal(String(data?.get("start")));
        const end = parseIstLocal(String(data?.get("end")));
        if (!start || !end || +start <= new Date().getTime() || end <= start)
          return setError("Choose a future start and a later end in India time.");
        const r = await onlineDraftAction(id, start.toISOString(), end.toISOString());
        if ("error" in r) return setError(r.error);
        setDraft(r.testId);
        setSchedule(false);
      }
    } catch { setError("Couldn’t finish that step. Check your connection and try again."); }
    finally { setBusy(""); }
  }
  return <Card data-testid="assistant-file" className="min-w-0 space-y-3 p-4">
    <header className="flex items-start gap-3">
      <FileText className="mt-1 size-5 shrink-0 text-brand" aria-hidden />
      <div className="min-w-0">
        <h3 className="font-bold">{file.title}</h3>
        <p className="mt-1 text-sm text-muted">{file.name} · {file.format.toUpperCase()} · {Math.max(1, Math.round(file.bytes / 1024))} KB</p>
      </div>
    </header>
    <div className="flex flex-wrap items-start gap-2">
      {file.format === "pdf" ? <a className={buttonClass("secondary")} href={file.href + "?view=1#page=1"} target="_blank" rel="noopener noreferrer">Open <ArrowUpRight size={16} aria-hidden /></a>
        : <Button variant="secondary" disabled={!!busy} onClick={() => run("open")}>Open</Button>}
      {download(can(role, "tests.manage") ? file : { ...file, answerKey: undefined })}
    </div>
    {file.format === "pdf" && file.bytes < 1500000 && <details key={id}>
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Preview page one</summary>
      <iframe loading="lazy" title={"Preview " + file.name} className="h-80 w-full rounded-lg border border-line" src={file.href + "?view=1#page=1&toolbar=0&view=FitH"} />
    </details>}
    <Dialog title={file.name} open={!!preview} onClose={() => setPreview("")}>
      <p className="mb-2 text-sm text-muted">Text preview · Download for the original layout</p>
      <pre className="overflow-auto whitespace-pre-wrap text-sm">{preview}</pre>
    </Dialog>
    {bank && <div className="flex flex-wrap gap-2 border-t border-line pt-3">
      <Button variant="secondary" disabled={!!busy} onClick={() => run("set")}>Another set</Button>
      {!draft && !schedule && <Button variant="secondary" disabled={!!busy} onClick={() => { setError(""); setSchedule(true); }}>Use as online test</Button>}
      {draft && <Link className={buttonClass()} href={"/tests/" + draft + "/edit"}>Review draft</Link>}
    </div>}
    {file !== initial && <p role="status" className="text-sm">Another set is ready. <button className="min-h-11 font-bold underline" disabled={!!busy} onClick={() => { setExtra(undefined); setSchedule(false); setDraft(""); setError(""); }}>Back to original</button></p>}
    {bank && schedule && <form className="space-y-3" onSubmit={e => { e.preventDefault(); void run("draft", new FormData(e.currentTarget)); }}>
      <p className="text-sm">Only a draft will be made. Students won’t see it until you publish.</p>
      {["start", "end"].map(field => <label key={field} className="block text-sm font-medium">{field === "start" ? "Starts" : "Ends"} (IST)
        <input className="mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-line bg-surface px-2" required type="datetime-local" name={field} onChange={() => setError("")} />
      </label>)}
      <div className="flex gap-2"><Button type="submit" disabled={!!busy}>Create draft</Button>
        <Button type="button" variant="secondary" disabled={!!busy} onClick={() => { setError(""); setSchedule(false); }}>Cancel</Button></div>
    </form>}
    {busy && <p role="status">{busy === "draft" ? "Creating draft…" : busy === "set" ? "Making another set…" : "Opening file…"}</p>}
    {error && <p role="alert" className="text-sm text-bad">{error}</p>}
  </Card>;
}
