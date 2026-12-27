import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { MessageCircle } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, requirePerm, scopeOf } from "@/lib/auth";
import { revalidatePath } from "next/cache";
import { CopyMessage } from "@/components/live/copy-message";
import { HostStart } from "@/components/live/host-start";
import { liveOrigin } from "@/server/live-origin";
import { whatsappEnabled } from "@/server/live-whatsapp";
import { UserError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { isUuid } from "@/server/access";
import { eventCounts, listFamilies, recordLiveConsent, waText, type FamilyShow } from "@/server/notifications";
import { Pager } from "@/components/pager";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";

async function consent(form: FormData) {
  "use server";
  const user = await requirePerm("notifications.view");
  const id = String(form.get("event"));
  await recordLiveConsent(await getDb(), scopeOf(user), id, String(form.get("student")), String(form.get("phone")), form.get("agreed") === "yes");
  revalidatePath("/notifications/" + id);
}

export const metadata: Metadata = { title: "Notice" };
export const dynamic = "force-dynamic";

const TABS: { show: FamilyShow; label: string }[] = [
  { show: "pending", label: "Not yet informed" },
  { show: "seen", label: "Opened in the app" },
  { show: "sent", label: "Sent on WhatsApp" },
];

/**
 * One notice and its families. "Not yet informed" = no WhatsApp sent and nobody opened it in the app. Pressing WhatsApp records who sent it and when
 * (so nobody messages the same family twice) and then opens the chat with the message already typed.
 */
export default async function NotificationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ show?: string; after?: string; notice?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!isUuid(id)) notFound();
  const user = await requirePath("/notifications");
  const show: FamilyShow = sp.show === "seen" || sp.show === "sent" ? sp.show : "pending";
  const db = await getDb();
  const scope = scopeOf(user);
  const data = await listFamilies(db, scope, id, { show, cursor: sp.after, origin: await liveOrigin() }).catch((e) => {
    if (e instanceof UserError) return null;
    throw e;
  });
  if (!data) notFound();
  const counts = await eventCounts(db, scope, id);
  const here = `/notifications/${id}`;
  const back = `${here}?show=${show}${sp.after ? `&after=${encodeURIComponent(sp.after)}` : ""}`;
  return (
    <>
      <PageHeader
        title={data.event.title}
        subtitle={data.event.body}
        actions={
          <Link href="/notifications" className="text-sm font-bold text-brand hover:underline" prefetch={false}>
            All notices
          </Link>
        }
      />
      {data.event.liveClassId && <div className="mb-4 space-y-2">
        {data.event.canStart && <HostStart id={data.event.liveClassId} />}
        <CopyMessage text={waText(data.event)} />
        <p className="text-sm text-muted">{whatsappEnabled() ? "Automatic WhatsApp is on. Accepted means Meta received the message. Refresh to check progress." : "Manual WhatsApp only. You review and send each message."} Record consent only after the family agrees to live class updates at this number. Changes apply to future notices.</p>
      </div>}
      {sp.notice && (
        <p role="alert" className="mb-4 rounded-lg bg-warn-tint px-3 py-2 text-sm font-medium text-warn" data-testid="wa-notice">
          {sp.notice}
        </p>
      )}
      <nav aria-label="Families" className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => {
          const n = t.show === "pending" ? counts.pending : t.show === "seen" ? counts.seen : counts.sent;
          return (
            <Link key={t.show} href={`${here}?show=${t.show}`} prefetch={false} aria-current={t.show === show ? "page" : undefined} className={`rounded-full border px-4 py-1.5 text-sm font-bold ${t.show === show ? "border-brand bg-brand text-brand-fg" : "border-line bg-surface text-muted"}`}>
              {t.label} ({n})
            </Link>
          );
        })}
      </nav>
      {data.rows.length === 0 ? (
        <EmptyState title={show === "pending" ? "Everyone is informed" : "Nobody here"} body={show === "pending" ? "Every family has opened this in the app or been messaged." : undefined} />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="family-list">
          {data.rows.map((f) => (
            <div key={f.studentId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3" data-testid="family-row">
              <div className="min-w-0 flex-1 basis-56">
                <p className="break-words text-sm font-bold">{f.name}</p>
                <p className="text-xs text-muted">
                  {f.sendTo === "guardian" ? "Guardian" : f.sendTo === "student" ? "Student's own number" : "No valid number"}
                  {f.phone ? ` · ${f.phone}` : ""}
                  {f.sentAt ? ` · sent by ${f.sentByName || "staff"} on ${formatDateTime(f.sentAt)}` : ""}
                </p>
              </div>
              {f.seen && !f.sentAt && <Badge tone="ok">Opened in the app</Badge>}
              {f.delivery && <Badge tone={f.delivery === "accepted" ? "ok" : "warn"}>WhatsApp · {f.delivery === "unknown" ? "check with Meta" : f.delivery}</Badge>}
              {data.event.liveClassId && f.phone && <form action={consent}>
                <input type="hidden" name="event" value={id} />
                <input type="hidden" name="student" value={f.studentId} />
                <input type="hidden" name="phone" value={f.phone} />
                <button className="min-h-10 text-sm font-semibold text-brand" name="agreed" value={f.consent ? "no" : "yes"}>
                  {f.consent ? "Withdraw consent" : "Confirm family agreed"}
                </button>
              </form>}
              {!f.sentAt && f.link && (
                <form method="post" action="/api/notifications/wa" target="_blank">
                  <input type="hidden" name="event" value={id} />
                  <input type="hidden" name="student" value={f.studentId} />
                  <input type="hidden" name="back" value={back} />
                  <button type="submit" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-ok px-3 text-sm font-bold text-white" aria-label={`WhatsApp ${f.name}`}>
                    <MessageCircle className="size-4" aria-hidden /> WhatsApp
                  </button>
                </form>
              )}
            </div>
          ))}
        </Card>
      )}
      <Pager path={here} params={{ show }} after={sp.after} next={data.next} />
    </>
  );
}
