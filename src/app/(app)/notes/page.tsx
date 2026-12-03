import type { Metadata } from "next";
import { FileText, Image as ImageIcon } from "lucide-react";
import { getDb } from "@/db";
import { moderateNoteAction } from "@/actions/comms";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { reviewQueue } from "@/server/notes";
import { narrow } from "@/server/scope";
import { ActionForm, Badge, Button, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Student notes" };
export const dynamic = "force-dynamic";

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export default async function NotesReviewPage() {
  const user = await requirePath("/notes");
  const rows = await reviewQueue(await getDb(), narrow(scopeOf(user), await selectedBranchId()));
  const pending = rows.filter((r) => r.status === "pending");
  const shared = rows.filter((r) => r.status === "shared");
  const list = (items: typeof rows, withActions: boolean) => (
    <Card className="divide-y divide-line overflow-hidden" data-testid={withActions ? "notes-pending" : "notes-shared"}>
      {items.map((n) => {
        const Icon = n.fileType === "pdf" ? FileText : ImageIcon;
        return (
          <div key={n.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand">
              <Icon className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1 basis-56">
              <a href={`/api/notes/${n.id}/file`} target="_blank" rel="noopener noreferrer" className="font-bold hover:text-brand">
                {n.title}
              </a>
              <p className="text-xs text-muted">
                {n.studentName} &middot; {n.batchName} &middot; {n.fileType.toUpperCase()} {kb(n.sizeBytes)} &middot; {formatDateTime(n.createdAt)}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {withActions ? (
                <ActionForm action={moderateNoteAction} success="Note reviewed" className="flex gap-2">
                  <input type="hidden" name="id" value={n.id} />
                  <Button type="submit" name="decision" value="approve" size="sm">
                    Share with batch
                  </Button>
                  <Button type="submit" name="decision" value="reject" size="sm" variant="secondary">
                    Not approved
                  </Button>
                </ActionForm>
              ) : (
                <ActionForm action={moderateNoteAction} success="Note reviewed">
                  <input type="hidden" name="id" value={n.id} />
                  <Button type="submit" name="decision" value="reject" size="sm" variant="ghost">
                    Stop sharing
                  </Button>
                </ActionForm>
              )}
            </div>
          </div>
        );
      })}
    </Card>
  );
  return (
    <>
      <PageHeader title="Student notes" subtitle="Notes students asked to share with their batch. Open one, then share it or turn it down. Notes a student keeps private never appear here." />
      {!rows.length ? (
        <EmptyState title="Nothing to review" body="When a student asks to share a note it will wait here for you." />
      ) : (
        <div className="space-y-6">
          <section>
            <h2 className="mb-2 flex items-center gap-2 text-base font-bold">
              Waiting for review <Badge tone={pending.length ? "warn" : "neutral"}>{pending.length}</Badge>
            </h2>
            {pending.length ? list(pending, true) : <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">No notes waiting.</p>}
          </section>
          {shared.length > 0 && (
            <section>
              <h2 className="mb-2 flex items-center gap-2 text-base font-bold">
                Shared with the batch <Badge tone="ok">{shared.length}</Badge>
              </h2>
              {list(shared, false)}
            </section>
          )}
        </div>
      )}
    </>
  );
}
