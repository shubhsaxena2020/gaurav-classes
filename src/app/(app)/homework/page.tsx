import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { CheckCircle2, ExternalLink, Lock, Trash2, Unlock } from "lucide-react";
import { createHomeworkAction, removeHomeworkAction, setHomeworkDoneAction, setHomeworkLockAction } from "@/actions/r3";
import { ChildSwitcher } from "@/components/child-switcher";
import { SimpleForm } from "@/components/r3-forms";
import { ActionForm, Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { formatDate, todayIST } from "@/lib/money";
import { requireViewer } from "@/lib/viewer";
import { workableBatches } from "@/server/access";
import { familyHomework, listStaffHomework } from "@/server/homework";

export const metadata: Metadata = { title: "Homework" };
export const dynamic = "force-dynamic";

/** Homework and DPPs with a due date. Staff assign per batch and watch completion; a student marks done; a parent watches. Overdue is highlighted. */
export default async function HomeworkPage({ searchParams }: { searchParams: Promise<{ cursor?: string; batch?: string }> }) {
  const sp = await searchParams;
  const today = todayIST();
  const { user, db, family, scope } = await requireViewer("/homework");
  if (family) {
    if (!family.ctx) return <EmptyState title="Nothing to show" body="No student is linked to this login yet." />;
    const list = await familyHomework(db, family.ctx, today);
    const student = user.role === "student";
    const open = list.filter((h) => !h.done);
    return (
      <>
        <ChildSwitcher kids={family.kids} selectedId={family.ctx.studentId} label="Child" />
        <PageHeader title="Homework" subtitle={open.length ? `${open.length} to finish` : "Nothing pending."} />
        {!list.length ? (
          <EmptyState title="No homework yet" body="Your teachers' homework and DPPs appear here with their due dates." />
        ) : (
          <div className="space-y-3" data-testid="homework-list">
            {list.map((h) => (
              <Card key={h.id} className={`p-4 ${h.overdue ? "border-bad/50" : ""}`} data-testid={h.overdue ? "homework-overdue" : "homework"}>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="min-w-0 flex-1 basis-48 break-words text-base font-bold">{h.title}</h2>
                  {h.done ? <Badge tone="ok">Done</Badge> : h.closed ? <Badge tone="neutral">Closed</Badge> : h.overdue ? <Badge tone="bad">Overdue</Badge> : h.dueOn === today ? <Badge tone="warn">Due today</Badge> : <Badge tone="neutral">Due {formatDate(h.dueOn)}</Badge>}
                </div>
                <p className="mt-0.5 text-xs text-muted">{h.subject ? `${h.subject} · ` : ""}{h.batchName} · due {formatDate(h.dueOn)}</p>
                {h.details && <p className="mt-2 whitespace-pre-wrap break-words text-sm">{h.details}</p>}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {h.linkUrl && <a href={h.linkUrl} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-sm font-semibold text-brand hover:bg-surface-2"><ExternalLink className="size-4" aria-hidden /> Open attachment</a>}
                  {student && h.closed && !h.done && <p className="text-xs font-semibold text-muted" data-testid="homework-closed">Submissions are closed.</p>}
                  {student && !h.closed && (
                    <ActionForm action={setHomeworkDoneAction} success={h.done ? "Marked as not done" : "Marked as done"}>
                      <input type="hidden" name="id" value={h.id} />
                      <input type="hidden" name="done" value={h.done ? "0" : "1"} />
                      <Button type="submit" variant={h.done ? "secondary" : "primary"} size="sm"><CheckCircle2 className="size-4" aria-hidden /> {h.done ? "Undo" : "Mark done"}</Button>
                    </ActionForm>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}
      </>
    );
  }
  const batches = await workableBatches(db, scope!);
  const page = await listStaffHomework(db, scope!, { cursor: sp.cursor, batchId: sp.batch, today });
  const canAssign = user.role === "teacher" || user.role === "branch_admin" || user.role === "super_admin";
  return (
    <>
      <PageHeader title="Homework" subtitle="Assign homework or a DPP to a batch with a due date and see who has finished it." actions={<LinkButton href="/api/r3/export?kind=homework" variant="secondary" size="sm" prefetch={false}>Download CSV</LinkButton>} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,26rem)_1fr]">
        {canAssign && batches.length > 0 ? (
          <SimpleForm
            title="Assign homework"
            action={createHomeworkAction}
            submit="Assign"
            testId="homework-form"
            fields={[
              { name: "batchId", label: "Batch", type: "select", required: true, options: batches.map((b) => ({ v: b.id, label: `${b.name} (${b.branchName})` })), wide: true },
              { name: "subject", label: "Subject (optional)", max: 60 },
              { name: "dueOn", label: "Due on", type: "date", required: true, value: today },
              { name: "title", label: "Title", required: true, max: 120, wide: true, placeholder: "Chapter 4 DPP" },
              { name: "details", label: "Details (optional)", type: "textarea", max: 1000 },
              { name: "linkUrl", label: "Attachment link (optional, https://)", type: "url", max: 400, wide: true },
              { name: "lockAfterDue", label: "Close submissions after the due date", hint: "Students can no longer mark it done once the due date has passed. You can also close or reopen it yourself at any time.", type: "checkbox" },
            ]}
          />
        ) : (
          <EmptyState title="No batches" body="You are not assigned to any batch yet." />
        )}
        <div>
          {!page.rows.length ? (
            <EmptyState title="No homework yet" body="Assign the first one." />
          ) : (
            <Card className="divide-y divide-line overflow-hidden" data-testid="homework-staff-list">
              {page.rows.map((h) => (
                <article key={h.id} className={`px-5 py-4 ${h.overdue ? "bg-bad-tint/40" : ""}`} data-testid="homework-row">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="min-w-0 flex-1 basis-48 break-words text-base font-bold">{h.title}</h2>
                    <Badge tone={h.overdue ? "bad" : "neutral"}>{h.overdue ? "Overdue" : `Due ${formatDate(h.dueOn)}`}</Badge>
                    {h.closed ? <Badge tone="neutral"><span data-testid="homework-locked">Closed</span></Badge> : h.lockAfterDue ? <Badge tone="neutral">Closes after due date</Badge> : null}
                    <Badge tone={h.total > 0 && h.done === h.total ? "ok" : "brand"}><span data-testid="completion">{h.done} of {h.total} done</span></Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-muted">{h.subject ? `${h.subject} · ` : ""}{h.batchName} · {h.createdByName} · due {formatDate(h.dueOn)}</p>
                  {h.details && <p className="mt-1.5 whitespace-pre-wrap break-words text-sm">{h.details}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                    {h.linkUrl && <a href={h.linkUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand hover:underline">Attachment</a>}
                    {(h.mine || user.role !== "teacher") && (
                      <ActionForm action={setHomeworkLockAction} success={h.lockedByHand ? "Submissions reopened" : "Submissions closed"} className="ml-auto">
                        <input type="hidden" name="id" value={h.id} />
                        <input type="hidden" name="locked" value={h.lockedByHand ? "0" : "1"} />
                        <Button type="submit" variant="secondary" size="sm" data-testid="homework-lock-toggle">{h.lockedByHand ? <><Unlock className="size-3.5" aria-hidden /> Reopen</> : <><Lock className="size-3.5" aria-hidden /> Close submissions</>}</Button>
                      </ActionForm>
                    )}
                    {(h.mine || user.role !== "teacher") && (
                      <ActionForm action={removeHomeworkAction} success="Homework removed" confirm={{ title: "Remove this homework?", body: "Students will no longer see it." }}>
                        <input type="hidden" name="id" value={h.id} />
                        <Button type="submit" variant="ghost" size="sm" aria-label={`Remove ${h.title}`}><Trash2 className="size-3.5" aria-hidden /> Remove</Button>
                      </ActionForm>
                    )}
                  </div>
                </article>
              ))}
            </Card>
          )}
          {page.next && <p className="mt-4 text-center"><Link href={`/homework?cursor=${page.next}`} prefetch={false} className="press inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-bold text-brand hover:bg-surface-2">Older homework</Link></p>}
        </div>
      </div>
    </>
  );
}
