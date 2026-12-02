"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { addSubjectAction, approveRequestAction, enrolAction, rejectRequestAction, saveBatchAction, saveProgrammeAction, saveStudentAction } from "@/actions/academic";
import { requestAdmissionAction } from "@/actions/public";
import type { ActionState } from "@/lib/action";
import { keepForm } from "@/components/keep-form";
import { Badge, Button, Card, Field, FormMessage, Input, Select, buttonClass } from "@/components/ui";

const init: ActionState = {};

/** Clears the form after a successful save (keepForm otherwise leaves the typed values in place). */
function useResetOnSuccess(state: ActionState) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.reset();
  }, [state]);
  return ref;
}

export function ProgrammeForm() {
  const [state, action, pending] = useActionState(saveProgrammeAction, init);
  const ref = useResetOnSuccess(state);
  return (
    <Card className="p-5">
      <form ref={ref} {...keepForm(action)} className="grid gap-3 sm:grid-cols-[1fr_1.4fr_auto] sm:items-end">
        <Field label="New programme" error={state.fieldErrors?.name}>
          <Input name="name" required maxLength={80} placeholder="e.g. Class 6-8 Foundation" />
        </Field>
        <Field label="Description (optional)">
          <Input name="description" maxLength={300} />
        </Field>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding..." : "Add programme"}
        </Button>
        <div className="sm:col-span-3">
          <FormMessage state={state} />
        </div>
      </form>
    </Card>
  );
}

export function AddSubjectForm({ programmeId }: { programmeId: string }) {
  const [state, action, pending] = useActionState(addSubjectAction, init);
  const ref = useResetOnSuccess(state);
  return (
    <form ref={ref} {...keepForm(action)} className="mt-3 flex items-start gap-2">
      <input type="hidden" name="programmeId" value={programmeId} />
      <div className="min-w-0 flex-1">
        <Input name="name" required maxLength={60} placeholder="Add a subject" aria-label="Subject name" className="h-9" />
        {state.error && <p className="mt-1 text-xs text-bad">{state.error}</p>}
      </div>
      <Button type="submit" variant="secondary" size="sm" className="h-9" disabled={pending}>
        Add
      </Button>
    </form>
  );
}

type Opt = { id: string; name: string };

export function BatchForm({
  batch,
  branches,
  programmes,
  teachers,
  plans = [],
  defaultBranchId,
}: {
  batch?: { id: string; branchId: string; programmeId: string; name: string; timing: string; startDate: string | null; endDate: string | null; capacity: number; teacherIds: string[]; feePlanId: string | null };
  branches: Opt[];
  programmes: Opt[];
  teachers: { id: string; name: string; branchIds: string[] }[];
  plans?: { id: string; name: string; branchId: string }[];
  defaultBranchId?: string;
}) {
  const [state, action, pending] = useActionState(saveBatchAction, init);
  const fe = state.fieldErrors ?? {};
  const [branchId, setBranchId] = useState(batch?.branchId ?? defaultBranchId ?? branches[0]?.id ?? "");
  const visibleTeachers = useMemo(() => teachers.filter((t) => t.branchIds.includes(branchId)), [teachers, branchId]);
  const visiblePlans = plans.filter((p) => p.branchId === branchId);
  return (
    <Card className="max-w-3xl p-6">
      <form {...keepForm(action)} className="space-y-4">
        {batch && <input type="hidden" name="id" value={batch.id} />}
        <FormMessage state={state} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Branch" error={fe.branchId}>
            {batch ? (
              <>
                <input type="hidden" name="branchId" value={batch.branchId} />
                <Select value={batch.branchId} disabled>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </>
            ) : (
              <Select name="branchId" value={branchId} onChange={(e) => setBranchId(e.target.value)} required>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Programme" error={fe.programmeId}>
            <Select name="programmeId" defaultValue={batch?.programmeId ?? ""} required>
              <option value="" disabled>
                Choose a programme
              </option>
              {programmes.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Batch name" error={fe.name}>
            <Input name="name" defaultValue={batch?.name} required maxLength={80} placeholder="e.g. Class 10 Morning" />
          </Field>
          <Field label="Timing" error={fe.timing}>
            <Input name="timing" defaultValue={batch?.timing} maxLength={120} placeholder="Mon-Sat, 7:00-9:00 AM" />
          </Field>
          <Field label="Start date" error={fe.startDate}>
            <Input name="startDate" type="date" defaultValue={batch?.startDate ?? ""} />
          </Field>
          <Field label="End date (optional)" error={fe.endDate}>
            <Input name="endDate" type="date" defaultValue={batch?.endDate ?? ""} />
          </Field>
          <Field label="Seats" error={fe.capacity}>
            <Input name="capacity" type="number" min={1} max={500} defaultValue={batch?.capacity ?? 40} required inputMode="numeric" />
          </Field>
          {plans.length > 0 && (
            <Field label="Default fee plan" hint="Pre-selected when enrolling">
              <Select name="feePlanId" defaultValue={batch?.feePlanId ?? ""}>
                <option value="">None</option>
                {visiblePlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        <fieldset>
          <legend className="mb-2 text-xs font-semibold text-foreground/80">Teachers</legend>
          {visibleTeachers.length ? (
            <div className="grid gap-2 sm:grid-cols-2" key={branchId}>
              {visibleTeachers.map((t) => (
                <label key={t.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-sm font-semibold has-[:checked]:border-brand has-[:checked]:bg-brand-tint">
                  <input type="checkbox" name="teacherIds" value={t.id} defaultChecked={batch?.teacherIds.includes(t.id)} className="size-4 accent-[var(--brand)]" />
                  {t.name}
                </label>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">No teachers are attached to this branch yet. Add them under Staff.</p>
          )}
        </fieldset>
        <div className="flex items-center gap-2 pt-2">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving..." : batch ? "Save changes" : "Create batch"}
          </Button>
          <Link href={batch ? `/batches/${batch.id}` : "/batches"} className={buttonClass("secondary")}>
            Cancel
          </Link>
        </div>
      </form>
    </Card>
  );
}

export function StudentForm({
  student,
  branches,
  defaultBranchId,
}: {
  student?: { id: string; branchId: string; name: string; phone: string; guardianName: string; guardianPhone: string; className: string; school: string };
  branches: Opt[];
  defaultBranchId?: string;
}) {
  const [state, action, pending] = useActionState(saveStudentAction, init);
  const fe = state.fieldErrors ?? {};
  const dups = (state.data as { duplicates?: { id: string; name: string; branchName: string }[] } | undefined)?.duplicates;
  return (
    <Card className="max-w-3xl p-6">
      <form {...keepForm(action)} className="space-y-4">
        {student && <input type="hidden" name="id" value={student.id} />}
        <FormMessage state={state} />
        {dups && (
          <div role="alert" className="rounded-xl border border-accent/50 bg-accent-tint p-4 text-sm">
            <p className="font-bold text-warn">This phone number is already on file</p>
            <ul className="mt-1 list-disc pl-5 text-foreground/80">
              {dups.map((d) => (
                <li key={d.id}>
                  <Link className="font-semibold underline" href={`/students/${d.id}`} target="_blank">
                    {d.name}
                  </Link>{" "}
                  ({d.branchName})
                </li>
              ))}
            </ul>
            <p className="mt-2 text-muted">Siblings often share a number. If this is a different student, save anyway.</p>
            <Button type="submit" name="confirmDuplicate" value="1" variant="secondary" size="sm" className="mt-3" disabled={pending}>
              Save anyway
            </Button>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Branch" error={fe.branchId}>
            {student ? (
              <>
                <input type="hidden" name="branchId" value={student.branchId} />
                <Select value={student.branchId} disabled>
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </>
            ) : (
              <Select name="branchId" defaultValue={defaultBranchId ?? branches[0]?.id} required>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Student name" error={fe.name}>
            <Input name="name" defaultValue={student?.name} required maxLength={80} autoComplete="off" />
          </Field>
          <Field label="Student mobile" error={fe.phone} hint="10 digits; a parent's number is fine">
            <Input name="phone" defaultValue={student?.phone} required inputMode="tel" autoComplete="off" />
          </Field>
          <Field label="Class" error={fe.className}>
            <Input name="className" defaultValue={student?.className} maxLength={40} placeholder="e.g. 10" />
          </Field>
          <Field label="Guardian name" error={fe.guardianName}>
            <Input name="guardianName" defaultValue={student?.guardianName} maxLength={80} autoComplete="off" />
          </Field>
          <Field label="Guardian mobile" error={fe.guardianPhone}>
            <Input name="guardianPhone" defaultValue={student?.guardianPhone} inputMode="tel" autoComplete="off" />
          </Field>
          <Field label="School" error={fe.school} className="sm:col-span-2">
            <Input name="school" defaultValue={student?.school} maxLength={120} />
          </Field>
        </div>
        <div className="flex items-center gap-2 pt-2">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving..." : student ? "Save changes" : "Add student"}
          </Button>
          <Link href={student ? `/students/${student.id}` : "/students"} className={buttonClass("secondary")}>
            Cancel
          </Link>
        </div>
      </form>
    </Card>
  );
}

export function EnrolForm({
  studentId,
  batches,
  plans = [],
}: {
  studentId: string;
  batches: { id: string; label: string; feePlanId: string | null; full: boolean }[];
  plans?: { id: string; label: string }[];
}) {
  const [state, action, pending] = useActionState(enrolAction, init);
  const [batchId, setBatchId] = useState("");
  const pre = batches.find((b) => b.id === batchId)?.feePlanId ?? "";
  if (!batches.length) return <p className="text-sm text-muted">No open batches in this student&apos;s branch.</p>;
  return (
    <form {...keepForm(action)} className="space-y-3">
      <input type="hidden" name="studentId" value={studentId} />
      <FormMessage state={state} />
      <div className={plans.length ? "grid gap-3 sm:grid-cols-2" : ""}>
        <Field label="Batch">
          <Select name="batchId" value={batchId} onChange={(e) => setBatchId(e.target.value)} required>
            <option value="" disabled>
              Choose a batch
            </option>
            {batches.map((b) => (
              <option key={b.id} value={b.id} disabled={b.full}>
                {b.label}
                {b.full ? " (full)" : ""}
              </option>
            ))}
          </Select>
        </Field>
        {plans.length > 0 && (
          <Field label="Fee plan">
            <Select name="feePlanId" key={batchId} defaultValue={pre}>
              <option value="">No fee plan yet</option>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {plans.length > 0 && (
          <>
            <Field label="Discount (Rs, optional)">
              <Input name="discount" inputMode="decimal" placeholder="0" />
            </Field>
            <Field label="Discount reason">
              <Input name="discountReason" maxLength={120} placeholder="e.g. Sibling, scholarship" />
            </Field>
          </>
        )}
      </div>
      <Button type="submit" disabled={pending || !batchId}>
        {pending ? "Enrolling..." : "Enrol student"}
      </Button>
    </form>
  );
}

export function RequestActions({ id, duplicates, hasBatch }: { id: string; duplicates: { id: string; name: string }[]; hasBatch: boolean }) {
  const [state, action, pending] = useActionState(approveRequestAction, init);
  const [rejState, rejAction, rejPending] = useActionState(rejectRequestAction, init);
  const [rejecting, setRejecting] = useState(false);
  const done = state.ok || rejState.ok;
  const approvedStudent = state.ok ? (state.data as { studentId?: string } | undefined)?.studentId : undefined;
  if (done)
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={state.ok ? "ok" : "neutral"}>{state.ok ? state.message : rejState.message}</Badge>
        {approvedStudent && (
          <Link href={`/students/${approvedStudent}`} className={buttonClass("secondary", "sm")}>
            Open student and issue login
          </Link>
        )}
      </div>
    );
  return (
    <div className="space-y-3">
      <FormMessage state={state.error ? state : rejState} />
      <form {...keepForm(action)} className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="id" value={id} />
        {duplicates.length > 0 && (
          <Select name="existingStudentId" defaultValue={duplicates[0].id} className="h-9 w-auto max-w-[16rem]" aria-label="Student to link">
            {duplicates.map((d) => (
              <option key={d.id} value={d.id}>
                Link to {d.name}
              </option>
            ))}
            <option value="">Create a new student anyway</option>
          </Select>
        )}
        {duplicates.length > 0 && <input type="hidden" name="confirmDuplicate" value="1" />}
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Approving..." : hasBatch ? "Approve and enrol" : "Approve"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setRejecting((v) => !v)}>
          Reject
        </Button>
      </form>
      {rejecting && (
        <form {...keepForm(rejAction)} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="id" value={id} />
          <Input name="reason" maxLength={200} placeholder="Reason (optional)" aria-label="Reason" className="h-9 max-w-xs" />
          <Button type="submit" variant="danger" size="sm" disabled={rejPending}>
            Confirm reject
          </Button>
        </form>
      )}
    </div>
  );
}

export function RegisterForm({
  branches,
  batches,
}: {
  branches: Opt[];
  batches: { id: string; branchId: string; label: string }[];
}) {
  const [state, action, pending] = useActionState(requestAdmissionAction, init);
  const fe = state.fieldErrors ?? {};
  const [branchId, setBranchId] = useState(branches.length === 1 ? branches[0].id : "");
  const options = batches.filter((b) => b.branchId === branchId);
  if (state.ok)
    return (
      <div className="rounded-2xl border border-ok/30 bg-ok-tint p-6 text-center" role="status">
        <p className="text-lg font-extrabold text-ok">Request received</p>
        <p className="mt-2 text-sm text-foreground/80">The centre will call you on the number you gave to confirm the admission and the fees. Nothing is charged online.</p>
      </div>
    );
  return (
    <form {...keepForm(action)} className="space-y-4">
      <FormMessage state={state} />
      <div className="hidden" aria-hidden>
        <label>
          Website
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Branch" error={fe.branchId}>
          <Select name="branchId" value={branchId} onChange={(e) => setBranchId(e.target.value)} required>
            <option value="" disabled>
              Choose a branch
            </option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Batch (optional)" error={fe.batchId}>
          <Select name="batchId" key={branchId} defaultValue="">
            <option value="">Not sure yet</option>
            {options.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Student name" error={fe.name}>
          <Input name="name" required maxLength={80} autoComplete="name" />
        </Field>
        <Field label="Student mobile" error={fe.phone}>
          <Input name="phone" required inputMode="tel" autoComplete="tel" />
        </Field>
        <Field label="Guardian name" error={fe.guardianName}>
          <Input name="guardianName" maxLength={80} />
        </Field>
        <Field label="Guardian mobile" error={fe.guardianPhone}>
          <Input name="guardianPhone" inputMode="tel" />
        </Field>
        <Field label="Class" error={fe.className}>
          <Input name="className" maxLength={40} placeholder="e.g. 10" />
        </Field>
        <Field label="School" error={fe.school}>
          <Input name="school" maxLength={120} />
        </Field>
        <Field label="Anything we should know? (optional)" error={fe.message} className="sm:col-span-2">
          <Input name="message" maxLength={500} />
        </Field>
      </div>
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Sending..." : "Request admission"}
      </Button>
    </form>
  );
}

/** Enrol one more student from the batch page (fee plan = the batch default, if it has one). */
export function BatchEnrolForm({ batchId, feePlanId, candidates }: { batchId: string; feePlanId: string | null; candidates: { id: string; label: string }[] }) {
  const [state, action, pending] = useActionState(enrolAction, init);
  if (!candidates.length) return <p className="text-sm text-muted">Every student of this branch is already enrolled here. Add a new student first.</p>;
  return (
    <form {...keepForm(action)} className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="batchId" value={batchId} />
      {feePlanId && <input type="hidden" name="feePlanId" value={feePlanId} />}
      <Field label="Student" className="min-w-[14rem] flex-1">
        <Select name="studentId" defaultValue="" required>
          <option value="" disabled>Choose a student</option>
          {candidates.map((c) => (<option key={c.id} value={c.id}>{c.label}</option>))}
        </Select>
      </Field>
      <Button type="submit" disabled={pending}>{pending ? "Enrolling..." : "Enrol"}</Button>
      <div className="w-full"><FormMessage state={state} /></div>
    </form>
  );
}
