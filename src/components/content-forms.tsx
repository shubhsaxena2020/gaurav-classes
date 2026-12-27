"use client";
import { clientId } from "@/lib/client-id";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, CheckCircle, FileImage, FileText, Link2, Pencil, PlayCircle, Plus, Upload, X } from "lucide-react";
import Link from "@/components/ui/link";
import { Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, Select, buttonClass } from "@/components/ui";
import type { staffLibraries } from "@/server/content";

type Library = Awaited<ReturnType<typeof staffLibraries>>[number];
type Entry = { id: string; file?: File; title: string; error?: string; progress?: number; done?: boolean };
type Notice = { message: string; preview?: string; undo?: { action: string; ids: string[] } };
const accept = "application/pdf,image/jpeg,image/png";
const limit = "PDF, JPG or PNG, up to 3 MB each.";
const connection = "Upload interrupted. Check your connection and retry.";
const labels = { notes: "PDF", dpp: "Practice sheet", video: "Video", link: "Link" };
const shared = (l: Library) => `Shared with ${l.count} ${l.count === 1 ? "student" : "students"} in ${l.batch.name}.`;

function post(fields: Record<string, string>, file?: File, progress?: (n: number) => void) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  if (file) data.set("file", file);
  return new Promise<{ id: string; chapterId: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/content");
    xhr.responseType = "json";
    xhr.timeout = 60000;
    xhr.upload.onprogress = e => { if (e.lengthComputable) progress?.(Math.round(100 * e.loaded / e.total)); };
    xhr.onerror = xhr.ontimeout = () => reject(new Error(connection));
    xhr.onload = () => {
      if (xhr.status === 200 && xhr.response?.id) resolve(xhr.response);
      else reject(new Error(xhr.response?.error ?? (xhr.status === 413 ? limit : "Could not save. Check your connection and try again.")));
    };
    xhr.send(data);
  });
}

function invalid(file: File) {
  return (!file.size || file.size > 3 * 1024 * 1024 || !/\.(pdf|png|jpe?g)$/i.test(file.name))
    ? file.size > 3 * 1024 * 1024 ? "Over 3 MB. Choose a smaller file." : "Choose a PDF, JPG or PNG with content." : "";
}

function entry(file?: File): Entry {
  const title = file?.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 160) ?? "";
  return { id: clientId(), file, title, error: file && invalid(file) };
}

type Draft = { entries: Entry[]; url: string; batchId: string; chapterId: string; chapter: string; subject: string; download: boolean; lang: string };
// Retain File objects across in-app Back without writing student material to disk.
const drafts = new Map<string, Draft>();

function AddMaterial({ libraries, initial, userId, canUpload, finish }: {
  libraries: Library[]; initial: string; userId: string; canUpload: boolean; finish: (notice?: Notice) => void;
}) {
  const key = "gc.material." + userId;
  const [draft, setDraft] = useState<Draft>(() => {
    const old = drafts.get(key);
    if (old && libraries.some(l => l.batch.id === old.batchId)) return old;
    let last = "";
    try { last = localStorage.getItem(key) ?? ""; } catch {}
    const [batch, chapter] = last.split("/");
    const l = libraries.find(l => l.batch.id === (initial || batch)) ?? libraries[0];
    return { entries: [], url: "", batchId: l.batch.id, chapterId: l.chapters.find(c => c.id === chapter)?.id ?? l.chapters[0]?.id ?? "",
      chapter: "", subject: "", download: true, lang: "en" };
  });
  const { entries, url, batchId, chapterId, chapter, subject, download, lang } = draft;
  const current = libraries.find(l => l.batch.id === batchId)!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retryShare, setRetryShare] = useState(true);
  const locked = useRef(false);
  const done = entries.filter(e => e.done);
  const files = entries.filter(e => e.file);
  const link = entries.find(e => !e.file);
  useEffect(() => {
    drafts.set(key, draft);
    if (!entries.length && !chapter) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft, key, entries, chapter]);
  const change = (update: Partial<Draft>) => { setError(""); setDraft(d => ({ ...d, ...update })); };
  const update = (id: string, patch: Partial<Entry>) => setDraft(d => ({ ...d, entries: d.entries.map(e => e.id === id ? { ...e, ...patch } : e) }));
  function choose(list: FileList | null) {
    if (!list || busy) return;
    change({ entries: [...entries, ...Array.from(list).map(entry)] });
  }
  function close(notice?: Notice) { drafts.delete(key); finish(notice); }
  async function save(share: boolean, only?: string) {
    if (locked.current) return;
    if (!entries.length) return setError("Choose a file or paste a link.");
    if (!chapterId && chapter.trim().length < 2) return setError("Enter a chapter name with at least two characters.");
    const pending = entries.filter(e => !e.done && (!only || e.id === only));
    if (!pending.length) {
      if (done.length) close({ message: share ? shared(current) : "Saved for later.", preview: done[0].id,
        undo: { action: share ? "draft" : "remove", ids: done.map(e => e.id) } });
      return;
    }
    setRetryShare(share);
    locked.current = true;
    setBusy(true);
    setError("");
    const ids = done.map(e => e.id);
    let destination = chapterId;
    for (const item of pending) {
      if (item.title.trim().length < 2) { update(item.id, { error: "Enter at least two characters for the title." }); continue; }
      if (item.file && invalid(item.file)) { update(item.id, { error: invalid(item.file) }); continue; }
      update(item.id, { error: "", progress: 0 });
      try {
        const result = await post({ action: "add", id: item.id, batchId, chapterId: destination, chapter, subject, lang,
          title: item.title, source: item.file ? "" : url, share: share ? "yes" : "no", download: download ? "yes" : "no" },
          item.file, progress => update(item.id, { progress }));
        destination = result.chapterId;
        ids.push(result.id);
        update(item.id, { done: true });
        try { localStorage.setItem(key, batchId + "/" + destination); } catch {}
      } catch (err) { update(item.id, { error: (err as Error).message, progress: undefined }); }
    }
    locked.current = false;
    setBusy(false);
    if (ids.length === entries.length) close({ message: share ? shared(current) : "Saved for later. Students cannot see this yet.",
      preview: ids[0], undo: { action: share ? "draft" : "remove", ids } });
    else setError("Check the highlighted files or link. You can retry or remove them.");
  }
  function row(e: Entry) {
    return <div key={e.id} className="space-y-1">
      <div className="flex items-end gap-1">
        <Field className="min-w-0 flex-1" label={e.file ? "Title for " + e.file.name : "Link title"}>
          <Input maxLength={160} disabled={e.done} value={e.title} onChange={ev => update(e.id, { title: ev.target.value })} />
        </Field>
        {e.done ? <CheckCircle className="mb-2 text-ok" aria-label="Saved" /> :
          <IconButton type="button" label={"Remove " + (e.file?.name ?? "link")} onClick={() => change({ entries: entries.filter(x => x !== e), url: e.file ? url : "" })}><X /></IconButton>}
      </div>
      {e.error && <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-bad" role="alert">{e.error}
        {(!e.file || !invalid(e.file)) && <Button type="button" variant="secondary" onClick={() => save(retryShare, e.id)}>Retry</Button>}
      </div>}
      {!e.done && e.progress !== undefined && <div className="flex items-center gap-2 text-xs">
        <progress aria-label={e.title} className="w-full accent-brand" value={e.progress} max={100} />{e.progress === 100 ? "Saving…" : e.progress + "%"}
      </div>}
    </div>;
  }
  const step = "mb-3 text-base font-bold";
  return <Card className="mb-5 p-4 sm:p-6">
    <fieldset disabled={busy} className="grid min-w-0 gap-6 lg:grid-cols-2">
      <div className="min-w-0 space-y-3 wrap-anywhere">
        <h2 className={step}>1. Choose files or paste a link</h2>
        {canUpload ? <div className="rounded-xl border-2 border-dashed border-brand/30 bg-brand-tint p-4 text-center"
          onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); choose(e.dataTransfer.files); }}>
          <p className="mb-3 text-sm">Drop files here or choose several at once.<br />{limit}</p>
          <div className="flex flex-wrap justify-center gap-2">
            <label className={buttonClass("secondary", "md", "cursor-pointer focus-within:ring-2")}><Upload size={17} /> Choose files
              <input className="sr-only" type="file" multiple accept={accept} onChange={e => { choose(e.target.files); e.target.value = ""; }} />
            </label>
            <label className={buttonClass("secondary", "md", "cursor-pointer focus-within:ring-2")}><Camera size={17} /> Camera
              <input className="sr-only" type="file" accept="image/jpeg,image/png" capture="environment" onChange={e => { choose(e.target.files); e.target.value = ""; }} />
            </label>
          </div>
        </div> : <p>File storage is unavailable. Paste a link instead.</p>}
        {files.map(row)}
        <Field label="Website or YouTube link"><Input placeholder="https://" type="url" value={url} disabled={link?.done} onChange={e => {
          const url = e.target.value;
          let title = "";
          try { title = new URL(url).hostname.replace(/^www\./, ""); } catch {}
          change({ url, entries: url ? [...files, { ...(link ?? entry()), title: link?.title || title }] : files });
        }} /></Field>
        {link && row(link)}
      </div>
      <div className="min-w-0 space-y-4">
        <h2 className={step}>2. Choose a class and chapter</h2>
        <fieldset disabled={!!done.length} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Field label="Class"><Select value={batchId} onChange={e => {
            const next = libraries.find(l => l.batch.id === e.target.value)!;
            change({ batchId: next.batch.id, chapterId: next.chapters[0]?.id ?? "" });
          }}>{libraries.map(l => <option key={l.batch.id} value={l.batch.id}>{l.batch.name}</option>)}</Select></Field>
          <Field label="Chapter"><Select value={chapterId} onChange={e => change({ chapterId: e.target.value })}>
            {current.chapters.map(c => <option key={c.id} value={c.id}>{c.subject && c.subject + " · "}{c.title}</option>)}
            <option value="">+ New chapter</option>
          </Select></Field>
          {!chapterId && <>
            <Field label="Subject"><Input placeholder="e.g. Maths" value={subject} maxLength={80} onChange={e => change({ subject: e.target.value })} /></Field>
            <Field label="New chapter name"><Input placeholder="e.g. Fractions" value={chapter} maxLength={120} onChange={e => change({ chapter: e.target.value })} /></Field>
          </>}
        </fieldset>
        <h2 className="border-t border-line pt-4 text-base font-bold">3. Share with your class</h2>
        {files.length > 0 && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-brand" checked={download} onChange={e => change({ download: e.target.checked })} /> Allow students to download files</label>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-brand" checked={lang === "hi"} onChange={e => change({ lang: e.target.checked ? "hi" : "en" })} /> Material is in Hindi</label>
        {error && <p role="alert" className="text-sm font-semibold text-bad">{error}</p>}
        {done.length > 0 && <p role="status">{done.length} {retryShare ? "shared" : "saved"} so far.</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="lg" disabled={!!done.length && !retryShare} onClick={() => save(true)}>Share now</Button>
          <Button size="lg" variant="secondary" disabled={!!done.length && retryShare} onClick={() => save(false)}>Save for later</Button>
          <Button variant="ghost" onClick={() => close()}>{done.length ? "Finish" : "Cancel"}</Button>
        </div>
      </div>
    </fieldset>
  </Card>;
}

export function StudyMaterial({ libraries, initial, userId, canUpload }: {
  libraries: Library[]; initial: string; userId: string; canUpload: boolean;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState(initial);
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState("");
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const visible = libraries.filter(l => !filter || l.batch.id === filter);
  const rows = visible.flatMap(l => l.chapters.flatMap(c => c.items.map(item => ({ l, c, item }))))
    .filter(({ l, c, item }) => [item.title, l.batch.name, c.title, c.subject].join(" ").toLowerCase().includes(query.trim().toLowerCase()));

  function finish(message?: Notice) {
    setAdding(false);
    setNotice(message);
    setEdit("");
    setError("");
    if (message) { setFilter(""); setQuery(""); }
    router.refresh();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  async function run(action: string, ids: string[], success: Notice, fields: Record<string, string> = {}, file?: File) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      for (const id of ids) await post({ action, id, ...fields }, file);
      setEdit("");
      setNotice(success);
      router.refresh();
      window.scrollTo({ top: 0, behavior: "instant" });
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  return <>
    <PageHeader title="Study material" subtitle="Share files, videos and links with your students."
      actions={!adding && libraries.length > 0 && <Button size="lg" onClick={() => { setAdding(true); setNotice(undefined); setEdit(""); setError(""); }}>
        <Plus size={20} /> Add material
      </Button>} />
    {adding && <AddMaterial {...{ libraries, initial: filter, userId, canUpload, finish }} />}
    {notice && <Card role="status" className="mb-4 flex flex-wrap items-center gap-2 border-ok/30 bg-ok-tint p-3">
      <CheckCircle size={19} className="text-ok" /><strong className="mr-auto text-sm">{notice.message}</strong>
      {notice.preview && <Link className={buttonClass("secondary")} href={"/learn/item/" + notice.preview + "?preview=1"}>View as student</Link>}
      {notice.undo && <Button disabled={busy} variant="secondary" onClick={() => run(notice.undo!.action, notice.undo!.ids, { message: "Change undone." })}>Undo</Button>}
    </Card>}
    {!edit && error && <p role="alert" className="mb-3 text-bad">{error}</p>}
    {!libraries.length ? <EmptyState title="No classes yet" body="Ask the centre to assign you a class first." /> : <fieldset disabled={busy || adding} className="min-w-0">
      <div className="mb-4 grid gap-2 sm:grid-cols-[1fr_16rem]">
        <Input type="search" aria-label="Search study material" placeholder="Search titles, subjects or chapters" value={query} onChange={e => setQuery(e.target.value)} />
        <Select aria-label="Filter by class" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">All classes</option>
          {libraries.map(l => <option key={l.batch.id} value={l.batch.id}>{l.batch.name} · {l.batch.branchName}</option>)}
        </Select>
      </div>
      {!rows.length ? <EmptyState title={query ? "No matches" : "No material yet"} body={query ? "Try another title or clear the class filter." : "Choose Add material to share your first file or link."} /> :
      <Card className="divide-y divide-line">
        {rows.map(({ l, c, item }) => {
          const Icon = item.picture ? FileImage : item.type === "video" ? PlayCircle : item.type === "link" ? Link2 : FileText;
          const sharedNow = item.visibility === "live";
          const act = (a: string, message: string, fields?: Record<string, string>, file?: File) => run(a, [item.id], { message }, fields, file);
          return <div key={item.id} data-testid="content-item" className="p-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="grid size-10 place-items-center rounded-xl bg-brand-tint text-brand"><Icon size={19} /></span>
              <div className="min-w-0 flex-1 basis-48 wrap-anywhere">
                <Link prefetch={false} className="font-bold hover:text-brand" href={"/learn/item/" + item.id}>{item.title}</Link>
                <p className="mt-1 text-xs text-muted">{l.batch.name} · {c.subject && c.subject + " · "}{c.title} · {item.picture ? "Picture" : labels[item.type]} · {item.viewers} viewers</p>
              </div>
              <Badge tone={sharedNow ? "ok" : "neutral"}>{sharedNow ? "Shared" : "Not shared"}</Badge>
              {item.visibility === "scheduled" && item.publishAt && <span className="text-xs">Scheduled for {item.publishAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST</span>}
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => run(sharedNow ? "draft" : "now", [item.id], sharedNow ?
                  { message: "Hidden from students.", undo: { action: "now", ids: [item.id] } } :
                  { message: shared(l), preview: item.id, undo: { action: "draft", ids: [item.id] } })}>{sharedNow ? "Stop sharing" : "Share now"}</Button>
                <Button variant="ghost" aria-expanded={edit === item.id} onClick={() => { setEdit(edit === item.id ? "" : item.id); setError(""); setNotice(undefined); }}><Pencil size={15} /> Edit</Button>
              </div>
            </div>
            {edit === item.id && <div className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
              <form className="flex items-end gap-2" onSubmit={e => { e.preventDefault(); void act("rename", "Title changed.", { title: String(new FormData(e.currentTarget).get("title")) }); }}>
                <Field label="Title" className="min-w-0 flex-1"><Input required minLength={2} maxLength={160} name="title" defaultValue={item.title} /></Field>
                <Button variant="secondary">Rename</Button>
              </form>
              <form className="flex items-end gap-2" onSubmit={e => { e.preventDefault(); void act("move", "Material moved.", { chapterId: String(new FormData(e.currentTarget).get("chapterId")) }); }}>
                <Field label="Class and chapter" className="min-w-0 flex-1"><Select name="chapterId" defaultValue={c.id}>
                  {libraries.filter(v => v.batch.branchId === l.batch.branchId).map(v => <optgroup key={v.batch.id} label={v.batch.name}>
                    {v.chapters.map(ch => <option key={ch.id} value={ch.id}>{v.batch.name} · {ch.title}</option>)}
                  </optgroup>)}
                </Select></Field>
                <Button variant="secondary">Move</Button>
              </form>
              {canUpload && ["notes","dpp"].includes(item.type) && <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void act("replace", "File replaced.", {}, new FormData(e.currentTarget).get("file") as File); }}>
                <Field label={limit} className="min-w-0 flex-1 basis-40"><input type="file" name="file" required className="w-full text-sm file:mr-2 file:rounded-lg file:bg-brand-tint file:p-2" accept={accept} /></Field>
                <Button variant="secondary">Replace file</Button>
              </form>}
              <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void act("schedule", "Sharing scheduled.", { at: String(new FormData(e.currentTarget).get("at")) }); }}>
                <Field label="Share at (India time)" className="min-w-0 flex-1 basis-44"><Input type="datetime-local" required name="at" /></Field>
                <Button variant="secondary">Schedule</Button>
                {item.visibility === "scheduled" && <Button type="button" variant="ghost" onClick={() => act("draft", "Schedule cancelled.")}>Cancel schedule</Button>}
              </form>
              <div><Button variant="ghost" className="text-bad" onClick={() => run("remove", [item.id], { message: "Material removed.", undo: { action: "restore", ids: [item.id] } })}>Remove</Button></div>
              {error && <p className="text-sm text-bad" role="alert">{error}</p>}
            </div>}
          </div>;
        })}
      </Card>}
      {visible.flatMap(l => l.chapters.filter(c => !c.items.length).map(c => <div className="mt-3 flex flex-wrap items-center justify-between text-sm text-muted" key={c.id}>
        {l.batch.name} · {c.title} (empty)
        <Button variant="ghost" onClick={() => run("removeChapter", [c.id], { message: "Empty chapter removed." })}>Remove empty chapter</Button>
      </div>))}
    </fieldset>}
  </>;
}
