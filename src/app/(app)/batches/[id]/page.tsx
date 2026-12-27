import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Clock, Pencil } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { formatDate, formatINR } from "@/lib/money";
import { getBatch } from "@/server/academic";
import { pageEnrolments, pageStudents } from "@/server/students";
import { enrolmentFees } from "@/server/fees";
import { enrolmentStatusAction, toggleBatchAction } from "@/actions/academic";
import { BatchEnrolForm } from "@/components/academic-forms";
import { Pager } from "@/components/pager";
import { ActionForm, Badge, Button, Card, EmptyState, Input, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Batch" };
export const dynamic = "force-dynamic";

export default async function BatchPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string; after?: string; sq?: string }> }) {
  const { q = "", after, sq = "" } = await searchParams;
  const user = await requirePath("/batches");
  const { id } = await params;
  const db = await getDb();
  const scope = scopeOf(user);
  const batch = /^[0-9a-f-]{36}$/i.test(id) ? await getBatch(db, scope, id) : null;
  if (!batch) notFound();
  const manage = can(user.role, "batches.manage");
  // The roster is one page; the "enrol a student" picker only lists students matching what was typed (never the whole branch).
  const [{ rows: enrolments, next }, found] = await Promise.all([
    pageEnrolments(db, scope, { batchId: batch.id, q, cursor: after }),
    manage && sq.trim() ? pageStudents(db, scope, { branchId: batch.branchId, notInBatchId: batch.id, q: sq, size: 20, sort: "az" }) : Promise.resolve(null),
  ]);
  const balances = new Map(manage && can(user.role, "fees.view")
    ? (await enrolmentFees(db, scope, enrolments.map(e => e.id))).map(f => [f.enrolmentId, formatINR(f.balancePaise)])
    : []);
  const candidates = (found?.rows ?? []).map((s) => ({ id: s.id, label: `${s.name} (${s.phone})` }));
  const full = batch.enrolled >= batch.capacity;
  return (
    <>
      <PageHeader
        title={batch.name}
        subtitle={batch.programmeName}
        actions={
          manage && (
            <>
              <LinkButton href={`/batches/${batch.id}/edit`} variant="secondary">
                <Pencil className="size-4" aria-hidden /> Edit
              </LinkButton>
              <ActionForm action={toggleBatchAction} success="Batch updated">
                <input type="hidden" name="id" value={batch.id} />
                <input type="hidden" name="active" value={batch.active ? "0" : "1"} />
                <Button type="submit" variant="ghost">
                  {batch.active ? "Close batch" : "Reopen batch"}
                </Button>
              </ActionForm>
            </>
          )
        }
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-5">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">Seats</p>
          <p className="tabular mt-2 text-3xl font-extrabold">
            {batch.enrolled}
            <span className="text-lg font-bold text-muted"> / {batch.capacity}</span>
          </p>
          <p className="mt-1 text-xs text-muted">{full ? "Batch is full" : `${batch.capacity - batch.enrolled} seats left`}</p>
        </Card>
        <Card className="space-y-2 p-5 text-sm">
          <p className="flex items-center gap-2">
            <Clock className="size-4 text-muted" aria-hidden /> {batch.timing || "Timing not set"}
          </p>
          <p className="text-muted">
            {batch.startDate ? `Starts ${formatDate(batch.startDate)}` : "No start date"}
            {batch.endDate ? `, ends ${formatDate(batch.endDate)}` : ""}
          </p>
        </Card>
        <Card className="p-5">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">Teachers</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {batch.teachers.map((t) => (
              <Badge key={t.id} tone="brand">
                {t.name}
              </Badge>
            ))}
            {!batch.teachers.length && <span className="text-sm text-muted">None assigned</span>}
          </div>
          <div className="mt-3">
            <Badge tone={batch.active ? "ok" : "neutral"}>{batch.active ? "Open for admissions" : "Closed"}</Badge>
          </div>
        </Card>
      </div>

      {manage && batch.active && !full && (
        <Card className="mt-6 p-5">
          <h2 className="mb-3 text-base font-bold">Enrol a student</h2>
          <form className="mb-3 flex flex-wrap gap-2" role="search">
            <Input name="sq" defaultValue={sq} placeholder="Type a name or phone to find the student" aria-label="Find a student to enrol" className="min-w-0 flex-1 sm:max-w-md" />
            <Button type="submit" variant="secondary">
              Find
            </Button>
          </form>
          {!sq.trim() ? (
            <p className="text-sm text-muted">Search for the student, then pick them from the list.</p>
          ) : candidates.length ? (
            <BatchEnrolForm batchId={batch.id} feePlanId={batch.feePlanId} candidates={candidates} />
          ) : (
            <p className="text-sm text-muted">No student matches that, or they are already enrolled here. Add a new student first if needed.</p>
          )}
        </Card>
      )}

      <h2 className="mb-3 mt-8 text-base font-bold">Students ({batch.enrolled} active)</h2>
      <form className="mb-3 flex flex-wrap gap-2" role="search">
        <Input name="q" defaultValue={q} placeholder="Search this batch by name or phone" aria-label="Search this batch" className="min-w-0 flex-1 sm:max-w-md" />
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      {!enrolments.length ? (
        <EmptyState title={q ? "No student in this batch matches that" : "No students yet"} body={q ? "Check the spelling or try the phone number." : "Approve an admission request or enrol an existing student."} />
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {enrolments.map((e) => (
            <div key={e.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <Link href={`/students/${e.studentId}`} prefetch={false} className="font-bold hover:text-brand">
                  {e.studentName}
                </Link>
                <p className="tabular text-xs text-muted">
                  {e.studentPhone} &middot; joined {formatDate(e.joinedOn)}
                </p>
              </div>
              <Badge tone={e.status === "active" ? "ok" : "neutral"}>{e.status}</Badge>
              {manage && e.status === "active" && (
                <ActionForm action={enrolmentStatusAction} success="Enrolment updated" confirm={{
                  title: "Drop " + e.studentName + "?",
                  body: (balances.get(e.id) ?? "Any balance") + " will leave Dues and reminders. Collection stops. To change batches, use Move on the student page.",
                  label: "Drop",
                }}>
                  <input type="hidden" name="id" value={e.id} />
                  <input type="hidden" name="status" value="dropped" />
                  <Button type="submit" variant="ghost" size="sm">
                    Drop
                  </Button>
                </ActionForm>
              )}
            </div>
          ))}
        </Card>
      )}
      <Pager path={`/batches/${batch.id}`} params={{ q: q || undefined }} after={after} next={next} />
    </>
  );
}
