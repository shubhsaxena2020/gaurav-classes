import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { listEvents } from "@/server/notifications";
import { narrow } from "@/server/scope";
import { Pager } from "@/components/pager";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Sent notices" };
export const dynamic = "force-dynamic";

/** Every schedule change and announcement that was sent to families, with how many are still not informed (no WhatsApp sent, nobody opened it in the app). */
export default async function NotificationsPage({ searchParams }: { searchParams: Promise<{ after?: string }> }) {
  const user = await requirePath("/notifications");
  const { after } = await searchParams;
  const db = await getDb();
  const scope = narrow(scopeOf(user), await selectedBranchId());
  const page = await listEvents(db, scope, { cursor: after });
  return (
    <>
      <PageHeader title="Sent notices" subtitle="Schedule changes and announcements, and which families still need a WhatsApp message. Nothing is sent automatically: you press each link." />
      {page.rows.length === 0 ? (
        <EmptyState title="Nothing sent yet" body="Cancel or move a class, or post an announcement, and it will show here." />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="event-list">
          {page.rows.map((e) => (
            <article key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4" data-testid="event-row">
              <div className="min-w-0 flex-1 basis-64">
                <h2 className="break-words text-sm font-extrabold">{e.title}</h2>
                <p className="mt-0.5 line-clamp-2 break-words text-sm text-muted">{e.body}</p>
                <p className="mt-1 text-xs text-muted">
                  {e.createdByName} &middot; {formatDateTime(e.createdAt)}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {e.pending > 0 ? <Badge tone="warn">{e.pending} not yet informed</Badge> : <Badge tone="ok">All informed</Badge>}
                <Badge>{e.sent} on WhatsApp</Badge>
                <Link href={`/notifications/${e.id}`} className="text-sm font-bold text-brand hover:underline" prefetch={false}>
                  Open
                </Link>
              </div>
            </article>
          ))}
        </Card>
      )}
      <Pager path="/notifications" after={after} next={page.next} />
    </>
  );
}
