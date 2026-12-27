"use client";

import { useState } from "react";
import { ArrowRight, CheckCircle2, FileImage, FileText, Link2, PlayCircle } from "lucide-react";
import Link from "@/components/ui/link";
import { Badge, Card, EmptyState, Input, Select } from "@/components/ui";
import { clock } from "@/components/player";
import type { studentLibraries } from "@/server/content";

type Library = Awaited<ReturnType<typeof studentLibraries>>[number] & { attendance?: number | null };

export function StudentMaterial({ list, initial }: { list: Library[]; initial: string }) {
  const [filter, setFilter] = useState(initial);
  const [query, setQuery] = useState("");
  const chapters = list.filter(l => !filter || l.batch.id === filter).flatMap(l => l.chapters.map(c => ({
    ...c, batch: l.batch.name, attendance: l.attendance, items: c.items.filter(i =>
      [l.batch.name, c.subject, c.title, i.title].join(" ").toLowerCase().includes(query.trim().toLowerCase())),
  }))).filter(c => c.items.length).sort((a, b) => a.subject.localeCompare(b.subject));
  const last = chapters.flatMap(c => c.items).filter(i => i.lastOpened && !i.completed)
    .sort((a, b) => Number(b.lastOpened) - Number(a.lastOpened))[0];
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">
      <Input type="search" className="h-11 min-w-0 flex-1 basis-60" aria-label="Search study material" placeholder="Search by title, subject or chapter" value={query} onChange={e => setQuery(e.target.value)} />
      {list.length > 1 && <Select className="h-11 sm:w-60" aria-label="Filter by class" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">All classes</option>{list.map(l => <option key={l.batch.id} value={l.batch.id}>{l.batch.name}</option>)}
      </Select>}
    </div>
    {last && !query && <Link prefetch={false} href={"/learn/item/" + last.id} className="flex items-center gap-3 rounded-xl bg-brand-tint p-4 text-brand">
      <span className="min-w-0 flex-1 wrap-anywhere"><span className="block text-xs font-semibold">Continue where you stopped{last.seconds > 3 && " · " + clock(last.seconds)}</span>
        <strong>{last.title}</strong></span><ArrowRight size={20} />
    </Link>}
    {!chapters.length && <EmptyState title={query ? "No matches" : "Nothing shared yet"} body={query ? "Try another title or chapter." : "Material will appear here when your teacher shares it."} />}
    {chapters.map(c => <Card key={c.id}>
      <div className="border-b border-line px-4 py-3 wrap-anywhere">
        <p className="text-xs font-semibold text-muted">{c.batch}{c.attendance != null && " · " + c.attendance + "% attendance this month"}</p>
        <h2 className="mt-1 text-lg font-bold">{c.subject && c.subject + " · "}{c.title}</h2>
      </div>
      <ul className="divide-y divide-line">
        {c.items.map(i => {
          const Icon = i.type === "video" ? PlayCircle : i.type === "link" ? Link2 : i.picture ? FileImage : FileText;
          const kind = i.type === "video" ? "Video" : i.type === "link" ? "Link" : i.picture ? "Picture" : "PDF";
          return <li key={i.id}>
            <Link href={"/learn/item/" + i.id} prefetch={false} className="flex min-h-16 items-center gap-3 px-4 py-3 hover:bg-background">
              <Icon className="size-5 shrink-0 text-brand" />
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block font-semibold">{i.title}</span>
                <span className="text-xs text-muted">{kind} · {i.lang === "hi" ? "Hindi" : "English"}{i.allowDownload && " · Download available"}</span>
              </span>
              {i.completed ? <Badge tone="ok"><CheckCircle2 size={14} />Done</Badge> :
                i.seconds > 3 ? <Badge tone="brand">{clock(i.seconds)}</Badge> : !i.lastOpened && <Badge tone="brand">New</Badge>}
            </Link>
          </li>;
        })}
      </ul>
    </Card>)}
  </div>;
}
