import Link from "@/components/ui/link";
import type { Metadata } from "next";
import { Bell } from "lucide-react";
import { getDb } from "@/db";
import { requirePath } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { listInbox, unreadCount } from "@/server/notifications";
import { pushEnabled } from "@/server/push";
import { Pager } from "@/components/pager";
import { Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Inbox" };
export const dynamic = "force-dynamic";

const KIND_LABEL = { class_cancelled: "Cancelled", class_moved: "Moved", class_extra: "Extra class", class_substitute: "Substitute", class_room: "Room", class_restored: "Update", announcement: "Notice", request_new: "Request", request_decided: "Reply", homework_reminder: "Homework", class_planned: "Scheduled class", class_started: "Live class" } as const;
const KIND_TONE = { class_cancelled: "bad", class_moved: "warn", class_extra: "brand", class_substitute: "warn", class_room: "warn", class_restored: "ok", announcement: "brand", request_new: "warn", request_decided: "ok", homework_reminder: "warn", class_planned: "brand", class_started: "brand" } as const;

/** Everyone who is told about changes (teacher, student, parent) reads them here. Plain forms mark rows read, so it works without JavaScript. */
export default async function InboxPage({ searchParams }: { searchParams: Promise<{ after?: string }> }) {
  const user = await requirePath("/inbox");
  const { after } = await searchParams;
  const db = await getDb();
  const [page, unread] = await Promise.all([listInbox(db, user.id, { cursor: after }), unreadCount(db, user.id)]);
  const back = after ? `/inbox?after=${encodeURIComponent(after)}` : "/inbox";
  return (
    <>
      <PageHeader
        title="Inbox"
        subtitle={unread > 0 ? `${unread >= 100 ? "99+" : unread} new · Mark important announcements individually.` : "You are up to date."}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {pushEnabled() && (
              <LinkButton href="/inbox/alerts" variant="ghost" size="sm" data-testid="alerts-link">
                Phone alerts
              </LinkButton>
            )}
            {unread > 0 && (
              <form method="post" action="/api/notifications/read">
                <input type="hidden" name="all" value="1" />
                <input type="hidden" name="back" value="/inbox" />
                <Button type="submit" variant="secondary" size="sm">
                  Mark all read
                </Button>
              </form>
            )}
          </div>
        }
      />
      {page.rows.length === 0 ? (
        <EmptyState title="Nothing here yet" body="Schedule changes and notices for you will show up here." />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="inbox-list">
          {page.rows.map((n) => (
            <article key={n.id} className="flex gap-3 px-4 py-4" data-unread={n.read ? "false" : "true"} data-testid="inbox-item">
              <Bell className={`mt-1 size-4 shrink-0 ${n.read ? "text-muted" : "text-brand"}`} aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Badge tone={KIND_TONE[n.kind]}>{KIND_LABEL[n.kind]}</Badge>
                  {n.important && <Badge tone="warn">Important</Badge>}
                  {!n.read && <Badge tone="brand">New</Badge>}
                  {n.studentName && <span className="text-xs font-semibold text-muted">{n.studentName}</span>}
                </div>
                <h2 className="mt-1 break-words text-sm font-extrabold">{n.title}</h2>
                <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-muted">{n.body}</p>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 text-xs text-muted">
                  <span>{formatDateTime(n.createdAt)}</span>
                  {n.kind === "request_new" && (
                    <Link href="/approvals" className="font-bold text-brand hover:underline">
                      Open requests
                    </Link>
                  )}
                  {n.kind === "request_decided" && (
                    <a href="/requests" className="font-bold text-brand hover:underline">
                      See my requests
                    </a>
                  )}
                  {(n.kind === "class_started" || n.kind === "class_planned") && user.role !== "parent" && <Link href={n.liveClassId ? "/classes/" + n.liveClassId : "/classes"} className="font-bold text-brand hover:underline">Open live class</Link>}
                  {n.kind === "homework_reminder" && (
                    <Link href="/homework" className="font-bold text-brand hover:underline">
                      Open homework
                    </Link>
                  )}
                  {!n.read && (
                    <form method="post" action="/api/notifications/read">
                      <input type="hidden" name="id" value={n.id} />
                      <input type="hidden" name="back" value={back} />
                      <button type="submit" className="min-h-10 px-1 font-bold text-brand hover:underline md:min-h-0">
                        Mark read
                      </button>
                    </form>
                  )}
                </div>
              </div>
            </article>
          ))}
        </Card>
      )}
      <Pager path="/inbox" after={after} next={page.next} />
    </>
  );
}
