import type { Metadata } from "next";
import { ChildSwitcher } from "@/components/child-switcher";
import { Badge, EmptyState, PageHeader } from "@/components/ui";
import { formatDate } from "@/lib/money";
import { requireViewer } from "@/lib/viewer";
import { ANNOUNCEMENT_CATEGORIES, CATEGORY_LABEL, noticeBoard, type AnnouncementCategory } from "@/server/announcements";

export const metadata: Metadata = { title: "Notices" };
export const dynamic = "force-dynamic";

/** The notice board of a student or parent: search, category filter, archive of expired notices; current notices come unread first. */
export default async function NoticesPage({ searchParams }: { searchParams: Promise<{ q?: string; category?: string; archive?: string; cursor?: string }> }) {
  const sp = await searchParams;
  const category = ANNOUNCEMENT_CATEGORIES.find((c) => c === sp.category) as AnnouncementCategory | undefined;
  const archive = sp.archive === "1";
  const q = (sp.q ?? "").slice(0, 80);
  const { user, db, family } = await requireViewer("/notices");
  const ctx = family?.ctx;
  if (!family || !ctx) return <EmptyState title="Nothing to show" body="No student is linked to this login yet." />;
  const page = await noticeBoard(db, ctx, { userId: user.id, role: user.role as "student" | "parent" }, { q, category, archive, cursor: sp.cursor });
  const qs = (o: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ q: q || undefined, category, archive: archive ? "1" : undefined, ...o })) if (v) p.set(k, v);
    const s = p.toString();
    return `/notices${s ? `?${s}` : ""}`;
  };
  return (
    <>
      <ChildSwitcher kids={family.kids} selectedId={ctx.studentId} label="Child" />
      <PageHeader title={archive ? "Notice archive" : "Notices"} subtitle={archive ? "Notices that have ended." : "New ones first. Search or filter by category."} />
      <form method="get" className="mb-3 flex flex-wrap items-end gap-2" role="search">
        {archive && <input type="hidden" name="archive" value="1" />}
        {category && <input type="hidden" name="category" value={category} />}
        <label className="min-w-48 flex-1 text-xs font-semibold text-muted">
          Search notices
          <input type="search" name="q" defaultValue={q} maxLength={80} placeholder="Title or text" className="mt-1 block h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-foreground" />
        </label>
        <button type="submit" className="press h-10 rounded-lg bg-brand px-4 text-sm font-bold text-brand-fg">Search</button>
      </form>
      <nav aria-label="Filter notices" className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {[{ v: "", label: "All" }, ...ANNOUNCEMENT_CATEGORIES.map((c) => ({ v: c as string, label: CATEGORY_LABEL[c] }))].map((c) => (
          <a key={c.v} href={qs({ category: c.v || undefined, cursor: undefined })} aria-current={(category ?? "") === c.v ? "page" : undefined} className={`press inline-flex min-h-10 items-center rounded-full border px-3 font-semibold ${(category ?? "") === c.v ? "border-brand bg-brand text-brand-fg" : "border-line bg-surface hover:bg-surface-2"}`}>
            {c.label}
          </a>
        ))}
        <a href={qs({ archive: archive ? undefined : "1", cursor: undefined })} className="ml-auto font-bold text-brand hover:underline" data-testid="toggle-archive">
          {archive ? "Back to current notices" : "Archive"}
        </a>
      </nav>
      {!page.rows.length ? (
        <EmptyState title={q || category ? "No notices match" : archive ? "The archive is empty" : "No notices right now"} body={q || category ? "Try a different word or category." : undefined} />
      ) : (
        <div className="space-y-3" data-testid="notice-list">
          {page.rows.map((n) => (
            <article key={n.id} className={`rounded-2xl border bg-surface p-4 shadow-card ${n.recipientId && !n.read && !archive ? "border-brand/40" : "border-line"}`} data-testid="notice">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {n.pinned && !archive && <Badge tone="warn">Important</Badge>}
                {n.recipientId && !n.read && !archive && <Badge tone="brand">New</Badge>}
                {n.category !== "general" && <Badge tone="neutral">{CATEGORY_LABEL[n.category]}</Badge>}
                {archive && n.expiresAt && <Badge tone="neutral">Ended {formatDate(n.expiresAt.toISOString().slice(0, 10))}</Badge>}
              </div>
              <h2 className="mt-2 break-words text-sm font-extrabold">{n.title}</h2>
              <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted">{n.body}</p>
              <div className="mt-2 flex items-center justify-between gap-3">
                <p className="text-[11px] text-muted">{formatDate(n.createdAt.toISOString().slice(0, 10))}</p>
                {n.recipientId && !n.read && !archive && (
                  <form method="post" action="/api/notifications/read">
                    <input type="hidden" name="id" value={n.recipientId} />
                    <input type="hidden" name="back" value={qs({})} />
                    <button type="submit" className="press min-h-10 px-2 text-xs font-bold text-brand">Mark read</button>
                  </form>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
      {page.next && (
        <p className="mt-4 text-center">
          <a href={qs({ cursor: page.next })} className="press inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-bold text-brand hover:bg-surface-2" data-testid="notices-older">Older notices</a>
        </p>
      )}
    </>
  );
}
