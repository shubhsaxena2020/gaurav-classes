"use client";

import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button, IconButton, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { manageChat } from "@/actions/assistant-chats";
import type { ChatSummary } from "@/server/ai/agent/chat-history";

export function PastChats({ chats, open, close, pick, change }: {
  chats: ChatSummary[]; open: boolean; close: () => void; pick: (id: string) => void;
  change: (id: string, title: string | null) => void;
}) {
  const [query, search] = useState("");
  const [edit, setEdit] = useState<{ id: string; title: string | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const matches = chats.filter(chat => chat.title.toLowerCase().includes(query.trim().toLowerCase()));
  async function save() {
    if (!edit || busy) return;
    const title = edit.title?.trim() ?? null;
    setBusy(true);
    try {
      await manageChat(edit.id, title);
      change(edit.id, title);
      setEdit(undefined);
      search("");
      setError("");
    } catch { setError("Couldn’t save. Check your connection and try again."); }
    finally { setBusy(false); }
  }
  return <Dialog title="Past chats" open={open} onClose={close}>
    <Input type="search" data-autofocus placeholder="Search by title" aria-label="Search past chats" value={query} onChange={e => search(e.target.value)} />
    <ul className="mt-3 divide-y divide-line [&_button]:min-h-[44px]">
      {matches.map(({ id, title }) => <li key={id} className="py-1">
        {edit?.id === id ? <form className="space-y-2 py-2" onSubmit={e => { e.preventDefault(); void save(); }}>
          {edit.title === null ? <p>Delete “{title}” and its files? This can’t be undone.</p>
            : <Input aria-label="Chat title" autoFocus maxLength={80} value={edit.title} onChange={e => setEdit({ id, title: e.target.value })} />}
          <div className="flex gap-2">
            <Button type="submit" variant={edit.title === null ? "danger" : "primary"} loading={busy} disabled={edit.title?.trim() === ""}>{edit.title === null ? "Delete chat" : "Save title"}</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setEdit(undefined)}>Cancel</Button>
          </div>
        </form> : <div className="flex items-center">
          <button className="min-h-12 min-w-0 flex-1 py-2 text-left font-semibold wrap-anywhere hover:text-brand" disabled={busy} onClick={() => pick(id)}>{title}</button>
          <IconButton label={"Rename " + title} disabled={busy} onClick={() => setEdit({ id, title })}><Pencil size={17} /></IconButton>
          <IconButton label={"Delete " + title} disabled={busy} onClick={() => setEdit({ id, title: null })}><Trash2 size={17} /></IconButton>
        </div>}
      </li>)}
    </ul>
    {!matches.length && <p className="py-4 text-sm text-muted">{chats.length ? "No matching chats." : "Your first chat will appear here."}</p>}
    {error && <p role="alert">{error}</p>}
    <p className="mt-3 text-xs text-muted">Messages are kept for 30 days.</p>
  </Dialog>;
}
