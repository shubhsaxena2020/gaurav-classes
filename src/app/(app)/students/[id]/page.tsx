import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { Pencil, Phone, School, User } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { formatDate, formatINR } from "@/lib/money";
import { listBatches } from "@/server/academic";
import { listFeePlans, listStudentFees } from "@/server/fees";
import { getStudent, listEnrolments } from "@/server/students";
import { listParents } from "@/server/parents";
import { unlinkParentAction } from "@/actions/parents";
import { getStudentLogin } from "@/server/student-login";
import { StudentLoginForm } from "@/components/student-login-form";
import { ParentLinkForm } from "@/components/parent-link-form";
import { enrolmentStatusAction, moveEnrolmentAction, toggleStudentAction } from "@/actions/academic";
import { EnrolForm } from "@/components/academic-forms";
import { FlashToast } from "@/components/ui/flash-toast";
import { ActionForm, Badge, Button, Card, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Student" };
export const dynamic = "force-dynamic";

export default async function StudentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ added?: string }> }) {
  const user = await requirePath("/students");
  const { id } = await params;
  const { added } = await searchParams;
  const scope = scopeOf(user);
  const db = await getDb();
  const s = await getStudent(db, scope, id);
  if (!s) notFound();
  const manage = can(user.role, "students.manage");
  const canFees = can(user.role, "fees.view");
  const [enrolments, fees, batches, plans, parents, login] = await Promise.all([
    listEnrolments(db, scope, { studentId: s.id }),
    listStudentFees(db, scope, s.id),
    listBatches(db, scope, { branchId: s.branchId, includeInactive: false }),
    listFeePlans(db, scope, { branchId: s.branchId }),
    manage ? listParents(db, scope, s.id) : Promise.resolve([]),
    manage ? getStudentLogin(db, scope, s.id) : Promise.resolve(null),
  ]);
  const feeBy = new Map(fees.map((f) => [f.enrolmentId, f]));
  const taken = new Set(enrolments.filter((e) => e.status === "active").map((e) => e.batchId));
  const open = batches.filter((b) => !taken.has(b.id)).map((b) => ({ id: b.id, label: `${b.name} (${b.programmeName})`, feePlanId: b.feePlanId, full: b.enrolled >= b.capacity }));
  const owing = fees.filter((f) => f.status === "active" && f.balancePaise > 0).reduce((a, f) => a + f.balancePaise, 0);
  return (
    <>
      {added === "1" && <FlashToast message={`${s.name} was added. Their profile is below.`} />}
      <PageHeader
        title={s.name}
        subtitle={s.className ? s.className : undefined}
        actions={
          manage && (
            <>
              <LinkButton href={`/students/${s.id}/edit`} variant="secondary">
                <Pencil className="size-4" aria-hidden /> Edit
              </LinkButton>
              <ActionForm action={toggleStudentAction} success="Student updated">
                <input type="hidden" name="id" value={s.id} />
                <input type="hidden" name="active" value={s.active ? "0" : "1"} />
                <Button type="submit" variant="ghost">
                  {s.active ? "Deactivate" : "Reactivate"}
                </Button>
              </ActionForm>
            </>
          )
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="space-y-3 p-5 text-sm">
          <p className="flex items-center gap-2.5">
            <Phone className="size-4 text-muted" aria-hidden />
            <span className="tabular font-semibold">{s.phone}</span>
          </p>
          <p className="flex items-center gap-2.5">
            <User className="size-4 text-muted" aria-hidden />
            <span>
              {s.guardianName || "Guardian not recorded"}
              {s.guardianPhone && <span className="tabular text-muted"> ({s.guardianPhone})</span>}
            </span>
          </p>
          <p className="flex items-center gap-2.5">
            <School className="size-4 text-muted" aria-hidden />
            <span>{s.school || "Institution not recorded"}</span>
          </p>
          <div className="pt-1">
            <Badge tone={s.active ? "ok" : "neutral"}>{s.active ? "Active" : "Inactive"}</Badge>
          </div>
        </Card>
        {canFees && (
          <Card className="p-5 lg:col-span-2">
            <p className="text-xs font-bold uppercase tracking-wide text-muted">Fees outstanding</p>
            <p className="tabular mt-1 text-3xl font-extrabold">{formatINR(owing)}</p>
            <p className="mt-1 text-xs text-muted">Across {fees.filter((f) => f.status === "active").length} active enrolment(s)</p>
          </Card>
        )}
      </div>

      <h2 className="mb-3 mt-8 text-base font-bold">Enrolments</h2>
      {!enrolments.length ? (
        <Card className="p-6 text-sm text-muted">Not enrolled in any batch yet.</Card>
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {enrolments.map((e) => {
            const f = feeBy.get(e.id);
            const targets = open.filter(b => !b.full && !enrolments.some(row => row.batchId === b.id));
            return (
              <div key={e.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
                <div className="min-w-0 flex-1 basis-48">
                  <Link href={`/batches/${e.batchId}`} prefetch={false} className="font-bold hover:text-brand">
                    {e.batchName}
                  </Link>
                  <p className="text-xs text-muted">
                    {e.programmeName} &middot; joined {formatDate(e.joinedOn)}
                  </p>
                </div>
                {canFees && f && (
                  <div className="text-right text-sm">
                    {f.totalFeePaise > 0 ? (
                      <>
                        <p className="tabular font-bold">
                          {formatINR(f.netPaidPaise)} <span className="font-medium text-muted">of {formatINR(f.totalFeePaise)}</span>
                        </p>
                        <p className={f.balancePaise > 0 ? "text-xs font-semibold text-warn" : "text-xs font-semibold text-ok"}>{f.balancePaise > 0 ? `${formatINR(f.balancePaise)} due` : "Paid in full"}</p>
                      </>
                    ) : (
                      <Badge tone="warn">No fee set</Badge>
                    )}
                  </div>
                )}
                <Badge tone={e.status === "active" ? "ok" : "neutral"}>{e.status}</Badge>
                <div className="flex flex-wrap items-center gap-2">
                  {canFees && e.status === "active" && f && f.totalFeePaise > 0 && f.balancePaise > 0 && (
                    <LinkButton href={`/fees/collect?enrolment=${e.id}`} size="sm">
                      Collect
                    </LinkButton>
                  )}
                  {canFees && (
                    <LinkButton href={`/fees/ledger/${e.id}`} variant="secondary" size="sm">
                      Ledger
                    </LinkButton>
                  )}
                  {manage && e.status === "active" && targets.length > 0 && (
                    <ActionForm action={moveEnrolmentAction} success="Batch changed" confirm={{
                      title: "Move from " + e.batchName + "?",
                      body: (canFees && f ? formatINR(f.balancePaise) + " unpaid. The fee stays " + formatINR(f.totalFeePaise) + ". " : "") + "The same fee account and instalments move with the student. Past attendance stays here.",
                      label: "Move",
                    }}>
                      <input type="hidden" name="id" value={e.id} />
                      <input type="hidden" name="from" value={e.batchId} />
                      <select required name="to" aria-label="Move to batch" defaultValue="" className="max-w-44 rounded border p-1 text-sm">
                        <option value="" disabled>Move to…</option>
                        {targets.map(b => {
                          const plan = plans.find(p => p.id === b.feePlanId && p.id !== f?.feePlanId);
                          return <option key={b.id} value={b.id}>{b.label}{canFees && plan ? " · plan " + formatINR(plan.totalPaise) + " before tax" : ""}</option>;
                        })}
                      </select>
                      <Button type="submit" variant="secondary" size="sm">Move</Button>
                    </ActionForm>
                  )}
                  {manage && e.status === "active" && (
                    <ActionForm action={enrolmentStatusAction} success="Enrolment updated" confirm={{
                      title: "Drop from " + e.batchName + "?",
                      body: (canFees && f ? formatINR(f.balancePaise) : "Any balance") + " will leave Dues and reminders. Collection stops. Use Move to change batches.",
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
              </div>
            );
          })}
        </Card>
      )}

      {manage && login && (
        <Card className="mt-6 p-5" data-testid="student-login-card">
          <h2 className="mb-1 text-base font-bold">Student login</h2>
          <p className="mb-4 text-sm text-muted">
            {login.hasLogin ? (
              <>
                The student signs in with <span className="tabular font-semibold">{login.phone}</span> and sees only their own batches, tests, fees and attendance.
                {login.locked && " The account is locked after wrong passwords; resetting the password unlocks it."}
              </>
            ) : (
              <>
                Give this student a sign-in (mobile number <span className="tabular font-semibold">{login.phone}</span>). They then see only their own batches, tests, fees and attendance.
              </>
            )}
          </p>
          <StudentLoginForm studentId={s.id} hasLogin={login.hasLogin} />
        </Card>
      )}

      {manage && (
        <Card className="mt-6 p-5" data-testid="parent-card">
          <h2 className="mb-1 text-base font-bold">Parent login</h2>
          <p className="mb-4 text-sm text-muted">A parent who signs in sees only this student&apos;s attendance, fees and results. One parent number can be linked to several children.</p>
          {parents.length > 0 && (
            <ul className="mb-4 divide-y divide-line rounded-xl border border-line">
              {parents.map((p) => (
                <li key={p.userId} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold">{p.name}</span> <span className="tabular text-muted">{p.phone}</span>
                  </span>
                  <ActionForm action={unlinkParentAction} success="Parent unlinked" confirm={{ title: "Unlink this parent?", body: "They will stop seeing this student.", label: "Unlink" }}>
                    <input type="hidden" name="studentId" value={s.id} />
                    <input type="hidden" name="parentUserId" value={p.userId} />
                    <Button type="submit" variant="ghost" size="sm">
                      Unlink
                    </Button>
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
          <ParentLinkForm studentId={s.id} />
        </Card>
      )}

      {manage && s.active && (
        <Card className="mt-6 p-5">
          <h2 className="mb-4 text-base font-bold">Enrol in a batch</h2>
          <EnrolForm studentId={s.id} batches={open} plans={plans.filter((p) => p.active).map((p) => ({ id: p.id, label: `${p.name} (${formatINR(p.totalPaise)})` }))} />
        </Card>
      )}
    </>
  );
}
