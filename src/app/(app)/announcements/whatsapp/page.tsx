import type { Metadata } from "next";
import { MessageCircle } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { isUuid, workableBatches } from "@/server/access";
import { listStaffAnnouncements, whatsappList } from "@/server/announcements";
import { narrow } from "@/server/scope";
import { Badge, Button, Card, EmptyState, Field, LinkButton, PageHeader, Select } from "@/components/ui";

export const metadata: Metadata = { title: "WhatsApp lists" };
export const dynamic = "force-dynamic";

export default async function WhatsAppListsPage({ searchParams }: { searchParams: Promise<{ batch?: string; a?: string; m?: string }> }) {
  const user = await requirePath("/announcements");
  const { batch: batchParam, a, m } = await searchParams;
  const db = await getDb();
  const scope = narrow(scopeOf(user), await selectedBranchId());
  const batches = await workableBatches(db, scope);
  const batchId = batchParam && isUuid(batchParam) && batches.some((b) => b.id === batchParam) ? batchParam : batches[0]?.id;
  // The message is a notice the staff member picked (only ones they may see) or free text they typed.
  const notice = a && isUuid(a) ? (await listStaffAnnouncements(db, scope, 200)).find((x) => x.id === a) : undefined;
  const message = (m ?? (notice ? `${notice.title}\n\n${notice.body}\n\n- Gaurav Classes` : "")).slice(0, 1000);
  const list = batchId && message.trim() ? await whatsappList(db, scope, batchId, message) : null;
  return (
    <>
      <PageHeader title="WhatsApp lists" subtitle="One tap per family. WhatsApp opens with the message ready; you press send. Nothing is sent by the system." actions={<LinkButton href="/announcements" variant="secondary">Back to announcements</LinkButton>} />
      {!batches.length ? (
        <EmptyState title="No batches" body="You are not assigned to any batch yet." />
      ) : (
        <>
          <Card className="mb-5 p-5">
            <form className="grid gap-3" role="search">
              <div className="max-w-md">
                <Field label="Batch">
                  <Select name="batch" defaultValue={batchId}>
                    {batches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.branchName})
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <Field label="Message">
                <textarea name="m" rows={4} defaultValue={message} maxLength={1000} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/10" placeholder="Type the message to send to every family of this batch." />
              </Field>
              <div>
                <Button type="submit">Make the list</Button>
              </div>
            </form>
          </Card>
          {list ? (
            <Card className="divide-y divide-line overflow-hidden" data-testid="wa-list">
              <div className="flex items-center gap-2 px-5 py-3">
                <h2 className="text-base font-bold">{list.batch.name}</h2>
                <Badge>{list.rows.length} families</Badge>
              </div>
              {list.rows.map((r) => (
                <div key={r.studentId} className="flex items-center gap-3 px-5 py-3">
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold">{r.name}</span>
                  <span className="text-xs text-muted">{r.sendTo === "guardian" ? "guardian" : "student"}</span>
                  {r.link ? (
                    <a href={r.link} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${r.name}`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-semibold text-ok hover:bg-ok-tint">
                      <MessageCircle className="size-4" aria-hidden /> Send
                    </a>
                  ) : (
                    <Badge tone="warn">No valid number</Badge>
                  )}
                </div>
              ))}
            </Card>
          ) : (
            <EmptyState title="Write a message first" body="Type a message above, or open this page from an announcement." />
          )}
        </>
      )}
    </>
  );
}
