import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Clock, MapPin, Pencil } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { formatDate } from "@/lib/money";
import { getBatch } from "@/server/academic";
import { listEnrolments, listStudents } from "@/server/students";
import { enrolmentStatusAction, toggleBatchAction } from "@/actions/academic";
import { BatchEnrolForm } from "@/components/academic-forms";
import { Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Batch" };
export const dynamic = "force-dynamic";

export default async function BatchPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/batches");
  const { id } = await params;
  const db = await getDb();
  const scope = scopeOf(user);
  const batch = /^[0-9a-f-]{36}$/i.test(id) ? await getBatch(db, scope, id) : null;
  if (!batch) notFound();
  const manage = can(user.role, "batches.manage");
  const [enrolments, branchStudents] = await Promise.all([listEnrolments(db, scope, { batchId: batch.id }), listStudents(db, scope, { branchId: batch.branchId, limit: 1000 })]);
  const enrolledIds = new Set(enrolments.filter((e) => e.status === "active").map((e) => e.studentId));
  const candidates = branchStudents.filter((s) => !enrolledIds.has(s.id)).map((s) => ({ id: s.id, label: `${s.name} (${s.phone})` }));
  const full = batch.enrolled >= batch.capacity;
  return (
    <>
      <PageHeader
        title={batch.name}
        subtitle={`${batch.programmeName} at ${batch.branchName}`}
        actions={
          manage && (
            <>
              <LinkButton href={`/batches/${batch.id}/edit`} variant="secondary">
                <Pencil className="size-4" aria-hidden /> Edit
              </LinkButton>
              <form action={toggleBatchAction}>
                <input type="hidden" name="id" value={batch.id} />
                <input type="hidden" name="active" value={batch.active ? "0" : "1"} />
                <Button type="submit" variant="ghost">
                  {batch.active ? "Close batch" : "Reopen batch"}
                </Button>
              </form>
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
          <p className="flex items-center gap-2">
            <MapPin className="size-4 text-muted" aria-hidden /> {batch.branchName}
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
          <BatchEnrolForm batchId={batch.id} feePlanId={batch.feePlanId} candidates={candidates} />
        </Card>
      )}

      <h2 className="mb-3 mt-8 text-base font-bold">Students ({enrolments.filter((e) => e.status === "active").length} active)</h2>
      {!enrolments.length ? (
        <EmptyState title="No students yet" body="Approve an admission request or enrol an existing student." />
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
                <form action={enrolmentStatusAction}>
                  <input type="hidden" name="id" value={e.id} />
                  <input type="hidden" name="status" value="dropped" />
                  <Button type="submit" variant="ghost" size="sm">
                    Drop
                  </Button>
                </form>
              )}
            </div>
          ))}
        </Card>
      )}
    </>
  );
}
