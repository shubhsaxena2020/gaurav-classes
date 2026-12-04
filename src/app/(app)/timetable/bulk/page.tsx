import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { todayIST } from "@/lib/money";
import { SCHEDULE_REASONS } from "@/lib/schedule-reasons";
import { listBatches } from "@/server/academic";
import { listBranches } from "@/server/branches";
import { listBulkChanges, previewBulk, type BulkPreview } from "@/server/bulk";
import { dayLabel } from "@/server/occurrences";
import { loadTeachers } from "@/server/teachers";
import { formatHm } from "@/server/timetable";
import { ApplyBulkForm, RevertBulkButton } from "@/components/closure-forms";
import { Badge, Button, Card, EmptyState, Field, Input, LinkButton, PageHeader, Select } from "@/components/ui";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Bulk changes" };
export const dynamic = "force-dynamic";

type SP = { mode?: string; branch?: string; batch?: string; teacher?: string; to_teacher?: string; from?: string; to?: string; days?: string; mins?: string; room?: string; reason?: string; note?: string; preview?: string };

export default async function BulkPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePath("/timetable/bulk");
  const scope = scopeOf(user);
  const db = await getDb();
  const sp = await searchParams;
  const today = todayIST();
  const mode = sp.mode === "swap" ? "swap" : "shift";
  const branches = await listBranches(db, scope, { includeInactive: false });
  const branchId = branches.find((b) => b.id === sp.branch)?.id ?? branches[0]?.id ?? "";
  const [batches, teachers, recent] = await Promise.all([
    branchId ? listBatches(db, scope, { branchId, includeInactive: false }) : Promise.resolve([]),
    branchId ? loadTeachers(db, scope, [branchId]) : Promise.resolve([]),
    listBulkChanges(db, scope, { limit: 15 }),
  ]);
  const v = {
    branchId,
    mode,
    batchId: sp.batch ?? "",
    teacherId: sp.teacher ?? "",
    toTeacherId: sp.to_teacher ?? "",
    dateFrom: sp.from ?? "",
    dateTo: sp.to || sp.from || "",
    dayOffset: sp.days ?? "",
    minuteOffset: sp.mins ?? "",
    room: sp.room ?? "",
    reasonCode: sp.reason ?? "",
    note: sp.note ?? "",
  };
  let preview: BulkPreview | null = null;
  let previewError = "";
  if (sp.preview && v.dateFrom && branchId) {
    try {
      preview = await previewBulk(db, scope, { ...v, mode, dayOffset: Number(v.dayOffset || 0), minuteOffset: Number(v.minuteOffset || 0) });
    } catch (e) {
      if (!(e instanceof UserError) && !(e instanceof AuthzError)) throw e;
      previewError = e.message;
    }
  }
  const tab = (m: string) => `/timetable/bulk?mode=${m}${branchId ? `&branch=${branchId}` : ""}`;
  return (
    <>
      <PageHeader
        title="Bulk changes"
        subtitle="Shift a batch's or a teacher's classes over a date range, or hand a teacher's classes to someone else. You always see every affected class and every clash first; applying is one step and one undo."
        actions={<LinkButton href="/timetable" variant="secondary">Timetable</LinkButton>}
      />
      <nav className="mb-4 flex gap-2" aria-label="Kind of change">
        <Link href={tab("shift")} prefetch={false} aria-current={mode === "shift" ? "page" : undefined} className={cn("rounded-lg border px-3 py-1.5 text-sm font-semibold", mode === "shift" ? "border-brand bg-brand-tint text-brand" : "border-line bg-surface")}>
          Shift days, time or room
        </Link>
        <Link href={tab("swap")} prefetch={false} aria-current={mode === "swap" ? "page" : undefined} className={cn("rounded-lg border px-3 py-1.5 text-sm font-semibold", mode === "swap" ? "border-brand bg-brand-tint text-brand" : "border-line bg-surface")}>
          Swap a teacher
        </Link>
      </nav>

      <Card className="mb-6 p-5">
        <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <input type="hidden" name="mode" value={mode} />
          <Field label="Branch" hint={branches.length > 1 ? "Change the branch, then press Show to refresh the lists." : undefined}>
            <Select name="branch" defaultValue={branchId}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
          {mode === "shift" ? (
            <>
              <Field label="Batch (optional if you pick a teacher)">
                <Select name="batch" defaultValue={v.batchId}>
                  <option value="">Any batch</option>
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Teacher (optional if you pick a batch)">
                <Select name="teacher" defaultValue={v.teacherId}>
                  <option value="">Any teacher</option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          ) : (
            <>
              <Field label="Teacher being replaced">
                <Select name="teacher" defaultValue={v.teacherId} required>
                  <option value="" disabled>
                    Choose a teacher
                  </option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Teacher who takes over">
                <Select name="to_teacher" defaultValue={v.toTeacherId} required>
                  <option value="" disabled>
                    Choose a teacher
                  </option>
                  {teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Only this batch (optional)">
                <Select name="batch" defaultValue={v.batchId}>
                  <option value="">All their batches</option>
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </Select>
              </Field>
            </>
          )}
          <Field label="First day">
            <Input name="from" type="date" required min={today} defaultValue={v.dateFrom} />
          </Field>
          <Field label="Last day" hint="At most 62 days.">
            <Input name="to" type="date" min={today} defaultValue={v.dateTo} />
          </Field>
          {mode === "shift" && (
            <>
              <Field label="Move by days" hint="1 = next day, -1 = day before.">
                <Input name="days" type="number" step="1" min={-31} max={31} defaultValue={v.dayOffset} />
              </Field>
              <Field label="Move by minutes" hint="60 = one hour later, -30 = half an hour earlier.">
                <Input name="mins" type="number" step="5" min={-720} max={720} defaultValue={v.minuteOffset} />
              </Field>
              <Field label="New room (optional)">
                <Input name="room" maxLength={40} defaultValue={v.room} />
              </Field>
            </>
          )}
          <Field label="Reason">
            <Select name="reason" defaultValue={v.reasonCode} required>
              <option value="" disabled>
                Choose a reason
              </option>
              {Object.entries(SCHEDULE_REASONS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Note for staff (optional)">
            <Input name="note" maxLength={200} defaultValue={v.note} />
          </Field>
          <input type="hidden" name="preview" value="1" />
          <div className="sm:col-span-2 lg:col-span-4">
            <Button type="submit" variant="secondary">
              Preview every affected class
            </Button>
          </div>
        </form>

        {previewError && (
          <p role="alert" className="mt-4 rounded-lg bg-bad-tint px-3 py-2 text-sm font-medium text-bad">
            {previewError}
          </p>
        )}
        {preview && (
          <div className="mt-5 border-t border-line pt-4" data-testid="bulk-preview">
            <p className="text-sm" data-testid="bulk-preview-summary">
              {preview.total} {preview.total === 1 ? "class" : "classes"} would change in {preview.batches} {preview.batches === 1 ? "batch" : "batches"}; {preview.clashing === 0 ? "none has a clash" : `${preview.clashing} ${preview.clashing === 1 ? "has" : "have"} a problem`}. {preview.families} {preview.families === 1 ? "family" : "families"} get one notice per batch.
              {preview.kept > 0 && ` ${preview.kept} ${preview.kept === 1 ? "class stays" : "classes stay"} because attendance was already taken.`}
              {preview.unchanged > 0 && ` ${preview.unchanged} already ${preview.unchanged === 1 ? "is" : "are"} as asked.`}
            </p>
            {preview.total === 0 ? (
              <p className="mt-3 text-sm text-muted">Nothing matches, so there is nothing to apply.</p>
            ) : (
              <>
                <ul className="mt-3 max-h-96 divide-y divide-line overflow-auto rounded-xl border border-line text-sm" data-testid="bulk-items">
                  {preview.items.map((i) => (
                    <li key={i.id} className={cn("px-3 py-2", i.problems.length && "bg-bad-tint/40")} data-clash={i.problems.length ? "1" : "0"}>
                      <div className="flex flex-wrap items-baseline gap-x-3">
                        <span className="min-w-0 flex-1 font-semibold">{i.batchName}</span>
                        <span className="tabular text-xs">
                          {dayLabel(i.from.date)} {formatHm(i.from.startMin)}-{formatHm(i.from.endMin)}
                          {preview.sort === "move" && (
                            <>
                              {" "}
                              &rarr; {dayLabel(i.to.date)} {formatHm(i.to.startMin)}-{formatHm(i.to.endMin)}
                            </>
                          )}
                          {preview.sort === "room" && <> &rarr; room {i.to.room}</>}
                          {preview.sort === "teacher" && <> &rarr; {i.to.teacherName}</>}
                        </span>
                        {i.problems.length === 0 ? <Badge tone="ok">OK</Badge> : <Badge tone="bad">{i.problems.length === 1 ? "Clash" : `${i.problems.length} problems`}</Badge>}
                      </div>
                      {i.problems.map((p, n) => (
                        <p key={n} className="mt-0.5 text-xs font-medium text-bad">
                          {p}
                        </p>
                      ))}
                    </li>
                  ))}
                  {preview.total > preview.items.length && <li className="px-3 py-2 text-xs text-muted">and {preview.total - preview.items.length} more classes (all are checked)</li>}
                </ul>
                <ApplyBulkForm values={{ ...v, mode, batchId: v.batchId, teacherId: v.teacherId }} count={preview.total} clashing={preview.clashing} digest={preview.digest} />
              </>
            )}
          </div>
        )}
      </Card>

      <h2 className="mb-2 text-base font-bold">Recent bulk changes</h2>
      {!recent.length ? (
        <EmptyState title="No bulk changes yet" body="Each one you apply is listed here with a single Undo." />
      ) : (
        <Card className="divide-y divide-line overflow-hidden" data-testid="bulk-recent">
          {recent.map((b) => (
            <div key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-sm font-bold">{b.summary}</p>
                <p className="text-xs text-muted">
                  {b.branchName} &middot; {formatDateTime(b.createdAt)} &middot; by {b.createdByName || "staff"}
                  {b.skippedCount ? ` · ${b.skippedCount} left alone` : ""}
                </p>
              </div>
              {b.status === "reverted" ? <Badge>Undone{b.revertedByName ? ` by ${b.revertedByName}` : ""}</Badge> : <RevertBulkButton id={b.id} />}
            </div>
          ))}
        </Card>
      )}
    </>
  );
}
