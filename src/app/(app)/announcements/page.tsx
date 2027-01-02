import type { Metadata } from "next";
import { MessageCircle, Pin, Trash2 } from "lucide-react";
import { getDb } from "@/db";
import { removeAnnouncementAction, republishAnnouncementAction } from "@/actions/comms";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { and, eq, isNull, sql } from "drizzle-orm";
import { branches as centres, programmes as courses } from "@/db/schema";
import { branchCond } from "@/server/scope";
import { rowsOf } from "@/server/rows";
import { workableBatches } from "@/server/access";
import { ANNOUNCEMENT_CATEGORIES, CATEGORY_LABEL, listStaffAnnouncements, readCountsFor, type AnnouncementCategory, type ReadCounts } from "@/server/announcements";
import { AnnouncementForm } from "@/components/comms-forms";
import { ActionForm, Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Announcements" };
export const dynamic = "force-dynamic";

export default async function AnnouncementsPage({ searchParams }: { searchParams: Promise<{ category?: string; expired?: string; q?: string }> }) {
  const sp = await searchParams;
  const category = ANNOUNCEMENT_CATEGORIES.find((c) => c === sp.category) as AnnouncementCategory | undefined;
  const showExpired = sp.expired === "1";
  const q = (sp.q ?? "").slice(0, 80).trim();
  const qp = q ? `q=${encodeURIComponent(q)}&` : "";
  const user = await requirePath("/announcements");
  const db = await getDb();
  const scope = scopeOf(user);
  const [list, batches, options] = await Promise.all([
    listStaffAnnouncements(db, scope, { category, includeExpired: showExpired, q: q || undefined }),
    workableBatches(db, scope),
    db.execute(sql`
      select (select json_agg(json_build_object('id',id,'name',name) order by name) from ${centres}
        where ${and(isNull(centres.deletedAt), branchCond(scope, centres.id), eq(centres.active, true))}) as branches,
        (select json_agg(json_build_object('id',id,'name',name) order by name) from ${courses}
        where ${and(isNull(courses.deletedAt), eq(courses.active, true))}) as programmes`),
  ]);
  type Choice = { id: string; name: string };
  const [{ branches, programmes }] = rowsOf<{ branches: Choice[] | null; programmes: Choice[] | null }>(options);
  const counts = await readCountsFor(db, list.map((a) => a.id));
  return (
    <>
      <PageHeader title="Announcements" subtitle="Post a notice and check how many people have opened it." actions={<LinkButton href="/announcements/whatsapp" variant="secondary"><MessageCircle className="size-4" aria-hidden /> WhatsApp lists</LinkButton>} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
        {batches.length || user.role !== "teacher" ? (
          <AnnouncementForm role={user.role} branches={branches ?? []} batches={batches.map((b) => ({ id: b.id, name: b.name, branchName: b.branchName }))} programmes={programmes ?? []} />
        ) : (
          <EmptyState title="No batches" body="You are not assigned to any batch yet." />
        )}
        <div className="min-w-0">
          <form method="get" role="search" className="mb-3 flex flex-wrap items-end gap-2">
            {category && <input type="hidden" name="category" value={category} />}
            {showExpired && <input type="hidden" name="expired" value="1" />}
            <label className="min-w-48 flex-1 text-xs font-semibold text-muted">
              Search notices
              <input type="search" name="q" defaultValue={q} maxLength={80} placeholder="Title or text" className="mt-1 block h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-foreground" />
            </label>
            <button type="submit" className="press h-10 rounded-lg bg-brand px-4 text-sm font-bold text-brand-fg">Search</button>
          </form>
          <nav aria-label="Filter notices" className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            {[{ v: "", label: "All" }, ...ANNOUNCEMENT_CATEGORIES.map((c) => ({ v: c as string, label: CATEGORY_LABEL[c] }))].map((c) => (
              <a key={c.v} href={`/announcements?${qp}${c.v ? `category=${c.v}&` : ""}${showExpired ? "expired=1" : ""}`} aria-current={(category ?? "") === c.v ? "page" : undefined} className={`inline-flex min-h-10 items-center rounded-full border px-3 py-1 font-bold md:min-h-0 ${(category ?? "") === c.v ? "border-brand bg-brand text-brand-fg" : "border-line bg-surface text-muted"}`}>
                {c.label}
              </a>
            ))}
            <a href={`/announcements?${qp}${category ? `category=${category}&` : ""}${showExpired ? "" : "expired=1"}`} className="ml-auto font-bold text-brand hover:underline" data-testid="toggle-expired">
              {showExpired ? "Hide archive" : "Show archive (expired)"}
            </a>
          </nav>
          {!list.length ? (
            <EmptyState title="No announcements yet" body="Post the first one." />
          ) : (
            <Card className="divide-y divide-line overflow-hidden" data-testid="announcement-list">
              {list.map((a) => (
                <article key={a.id} className="px-5 py-4">
                  <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
                    <h2 className="min-w-0 flex-1 basis-56 break-words text-base font-bold">
                      {a.pinned && <Pin className="mr-1 inline size-4 text-warn" aria-label="Important" />}
                      {a.title}
                    </h2>
                    <Badge tone="neutral">{CATEGORY_LABEL[a.category]}</Badge>
                    <Badge tone={a.target === "all" ? "brand" : a.target === "batch" ? "neutral" : "ok"}>{a.target === "all" ? "Centre" : a.target === "branch" ? a.branchName : a.target === "course" ? `${a.programmeName}` : `${a.batchName}`}</Badge>
                    {a.expired && <Badge tone="bad">Expired</Badge>}
                    {a.audienceFrozen && <Badge tone="warn">Kept for its original audience</Badge>}
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap wrap-anywhere text-sm">{a.body}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    <span>
                      {a.createdByName} &middot; {formatDateTime(a.createdAt)}
                    </span>
                    {a.expiresAt && !a.expired && <span>Shown until {a.expiresAt.toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" })}</span>}
                    <span data-testid="read-counts">{readLine(a.audience, counts.get(a.id))}</span>
                    {a.batchId && (
                      <a className="inline-flex min-h-[24px] items-center font-semibold text-ok hover:underline" href={`/announcements/whatsapp?batch=${a.batchId}&a=${a.id}`}>
                        Share on WhatsApp
                      </a>
                    )}
                    {a.audienceFrozen && user.role !== "teacher" && (
                      <ActionForm action={republishAnnouncementAction} success="Republished" confirm={{ title: "Republish this notice?", body: "It was sent to one branch before the centres were merged, so only the families it was sent to can see it. Republishing shows it to everyone it is addressed to today." }}>
                        <input type="hidden" name="id" value={a.id} />
                        <Button type="submit" variant="secondary" size="sm">Republish to today&apos;s audience</Button>
                      </ActionForm>
                    )}
                    <ActionForm action={removeAnnouncementAction} success="Announcement removed" confirm={{ title: "Remove this announcement?", body: "People will no longer see it." }} className="ml-auto">
                      <input type="hidden" name="id" value={a.id} />
                      <Button type="submit" variant="ghost" size="sm" aria-label={`Remove ${a.title}`}>
                        <Trash2 className="size-3.5" aria-hidden /> Remove
                      </Button>
                    </ActionForm>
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

function readLine(audience: { students: boolean; parents: boolean; teachers: boolean }, c: ReadCounts | undefined) {
  if (!c) return "Seen by 0 of 0";
  const total = [c.students, c.parents, c.teachers].reduce((n, group) => n + group.recipients, 0);
  const seen = c.students.opened + c.parents.opened + c.teachers.opened;
  const parts = [
    audience.students ? `students ${c.students.opened} of ${c.students.recipients}` : "",
    audience.parents ? `parents ${c.parents.opened} of ${c.parents.recipients}` : "",
    audience.teachers ? `staff ${c.teachers.opened} of ${c.teachers.recipients}` : "",
  ].filter(Boolean);
  return `Seen by ${seen} of ${total} · ${parts.join(", ")}${audience.students && c.noLogin ? ` (${c.noLogin} students have no login)` : ""}`;
}
