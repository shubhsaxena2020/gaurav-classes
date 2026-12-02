import type { Metadata } from "next";
import { MessageCircle, Pin, Trash2 } from "lucide-react";
import { getDb } from "@/db";
import { removeAnnouncementAction } from "@/actions/comms";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { listBranches } from "@/server/branches";
import { workableBatches } from "@/server/access";
import { listStaffAnnouncements } from "@/server/announcements";
import { narrow } from "@/server/scope";
import { AnnouncementForm } from "@/components/comms-forms";
import { Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Announcements" };
export const dynamic = "force-dynamic";

export default async function AnnouncementsPage() {
  const user = await requirePath("/announcements");
  const db = await getDb();
  const scope = narrow(scopeOf(user), await selectedBranchId());
  const [list, batches, branches] = await Promise.all([listStaffAnnouncements(db, scope), workableBatches(db, scope), listBranches(db, scope, { includeInactive: false })]);
  return (
    <>
      <PageHeader title="Announcements" subtitle="Notices for everyone, one branch or one batch. Students and parents see them on their home screen." actions={<LinkButton href="/announcements/whatsapp" variant="secondary"><MessageCircle className="size-4" aria-hidden /> WhatsApp lists</LinkButton>} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,26rem)_1fr]">
        {batches.length || user.role !== "teacher" ? (
          <AnnouncementForm role={user.role} branches={branches.map((b) => ({ id: b.id, name: b.name }))} batches={batches.map((b) => ({ id: b.id, name: b.name, branchName: b.branchName }))} />
        ) : (
          <EmptyState title="No batches" body="You are not assigned to any batch yet." />
        )}
        <div>
          {!list.length ? (
            <EmptyState title="No announcements yet" body="Post the first one." />
          ) : (
            <Card className="divide-y divide-line overflow-hidden" data-testid="announcement-list">
              {list.map((a) => (
                <article key={a.id} className="px-5 py-4">
                  <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                    <h2 className="min-w-0 flex-1 basis-56 break-words text-base font-bold">
                      {a.pinned && <Pin className="mr-1 inline size-4 text-warn" aria-label="Pinned" />}
                      {a.title}
                    </h2>
                    <Badge tone={a.target === "all" ? "brand" : a.target === "branch" ? "ok" : "neutral"}>{a.target === "all" ? "Every branch" : a.target === "branch" ? a.branchName : `${a.batchName}`}</Badge>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-sm">{a.body}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    <span>
                      {a.createdByName} &middot; {formatDateTime(a.createdAt)}
                    </span>
                    {a.batchId && (
                      <a className="font-semibold text-ok hover:underline" href={`/announcements/whatsapp?batch=${a.batchId}&a=${a.id}`}>
                        Share on WhatsApp
                      </a>
                    )}
                    <form action={removeAnnouncementAction} className="ml-auto">
                      <input type="hidden" name="id" value={a.id} />
                      <Button type="submit" variant="ghost" size="sm" aria-label={`Remove ${a.title}`}>
                        <Trash2 className="size-3.5" aria-hidden /> Remove
                      </Button>
                    </form>
                  </div>
                </article>
              ))}
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
