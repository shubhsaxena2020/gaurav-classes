import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Eye, FileText, Link2, PlayCircle, Trash2 } from "lucide-react";
import { getDb, isDemoMode } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError } from "@/lib/errors";
import { removeChapterAction, removeItemAction, setPublicationAction } from "@/actions/content";
import { getLibrary, type ItemRow } from "@/server/content";
import { r2Config } from "@/server/storage";
import { AddChapterForm, AddItemForm } from "@/components/content-forms";
import { ActionForm, Badge, Button, Card, EmptyState, Input } from "@/components/ui";

export const metadata: Metadata = { title: "Batch content" };
export const dynamic = "force-dynamic";

const ICON = { video: PlayCircle, notes: FileText, dpp: FileText, link: Link2 } as const;
const when = (d: Date) => new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(d);

function Row({ item }: { item: ItemRow }) {
  const Icon = ICON[item.type];
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="content-item">
      <Icon className="size-5 shrink-0 text-brand" aria-hidden />
      <div className="min-w-0 flex-1 basis-48">
        <Link href={`/learn/item/${item.id}`} prefetch={false} className="block truncate font-semibold hover:text-brand">
          {item.title}
        </Link>
        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <span className="uppercase">{item.type}</span>
          <span>&middot; {item.lang === "hi" ? "Hindi" : "English"}</span>
          <span className="inline-flex items-center gap-1">
            <Eye className="size-3.5" aria-hidden /> {item.views} views by {item.viewers}
          </span>
        </p>
      </div>
      {item.visibility === "live" && <Badge tone="ok">Live</Badge>}
      {item.visibility === "draft" && <Badge tone="neutral">Draft (hidden)</Badge>}
      {item.visibility === "scheduled" && item.publishAt && <Badge tone="warn">Scheduled {when(item.publishAt)}</Badge>}
      <div className="flex flex-wrap items-center gap-1.5">
        {item.visibility !== "live" ? (
          <ActionForm action={setPublicationAction} success="Publication updated">
            <input type="hidden" name="id" value={item.id} />
            <input type="hidden" name="mode" value="now" />
            <Button type="submit" size="sm" variant="secondary">
              Publish now
            </Button>
          </ActionForm>
        ) : (
          <ActionForm action={setPublicationAction} success="Publication updated">
            <input type="hidden" name="id" value={item.id} />
            <input type="hidden" name="mode" value="draft" />
            <Button type="submit" size="sm" variant="secondary">
              Unpublish
            </Button>
          </ActionForm>
        )}
        {item.visibility === "scheduled" && (
          <ActionForm action={setPublicationAction} success="Publication updated">
            <input type="hidden" name="id" value={item.id} />
            <input type="hidden" name="mode" value="draft" />
            <Button type="submit" size="sm" variant="ghost">
              Cancel schedule
            </Button>
          </ActionForm>
        )}
        <ActionForm action={setPublicationAction} success="Publication updated" className="flex items-center gap-1">
          <input type="hidden" name="id" value={item.id} />
          <input type="hidden" name="mode" value="schedule" />
          <Input type="datetime-local" name="publishAt" required aria-label={`Schedule ${item.title}`} className="h-8 w-44 text-xs" />
          <Button type="submit" size="sm" variant="ghost">
            Schedule
          </Button>
        </ActionForm>
        <ActionForm action={removeItemAction} success="Item removed" confirm={{ title: "Remove this item?", body: "Students will lose access to it." }}>
          <input type="hidden" name="id" value={item.id} />
          <Button type="submit" size="sm" variant="ghost" aria-label={`Delete ${item.title}`}>
            <Trash2 className="size-4 text-bad" aria-hidden />
          </Button>
        </ActionForm>
      </div>
    </li>
  );
}

export default async function BatchContentPage({ params }: { params: Promise<{ batchId: string }> }) {
  const user = await requirePath("/content");
  const { batchId } = await params;
  let lib;
  try {
    lib = await getLibrary(await getDb(), scopeOf(user), batchId);
  } catch (e) {
    if (e instanceof AuthzError) notFound();
    throw e;
  }
  const canUpload = !!r2Config() || isDemoMode();
  return (
    <>
      <Link href="/content" className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> All batches
      </Link>
      <div className="mb-5">
        <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">{lib.batch.name}</h1>
        <p className="text-sm text-muted">
          {lib.batch.programmeName} &middot; {lib.batch.branchName}. Students see only published items whose time has come.
        </p>
      </div>
      <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          {!lib.chapters.length ? (
            <EmptyState title="No chapters yet" body="Add a chapter on the right, then add videos and notes to it." />
          ) : (
            lib.chapters.map((c) => (
              <Card key={c.id} className="overflow-hidden">
                <div className="flex items-center justify-between gap-2 border-b border-line bg-background/60 px-4 py-2.5">
                  <h2 className="font-bold">{c.title}</h2>
                  {!c.items.length && (
                    <ActionForm action={removeChapterAction} success="Chapter removed" confirm={{ title: "Remove this chapter?" }}>
                      <input type="hidden" name="id" value={c.id} />
                      <Button type="submit" size="sm" variant="ghost">
                        Remove chapter
                      </Button>
                    </ActionForm>
                  )}
                </div>
                {c.items.length ? (
                  <ul className="divide-y divide-line">
                    {c.items.map((i) => (
                      <Row key={i.id} item={i} />
                    ))}
                  </ul>
                ) : (
                  <p className="px-4 py-3 text-sm text-muted">Empty chapter.</p>
                )}
              </Card>
            ))
          )}
        </div>
        <div className="space-y-4">
          <Card className="p-5">
            <h2 className="mb-3 text-base font-bold">Add a chapter</h2>
            <AddChapterForm batchId={lib.batch.id} />
          </Card>
          <AddItemForm batchId={lib.batch.id} chapters={lib.chapters.map((c) => ({ id: c.id, title: c.title }))} canUpload={canUpload} />
        </div>
      </div>
    </>
  );
}
