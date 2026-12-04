import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { AuthzError, UserError } from "@/lib/errors";
import { formatDate, todayIST } from "@/lib/money";
import { listBranches } from "@/server/branches";
import { CLOSURE_KINDS, closureRange, isClosureKind, listClosures, previewClosure, type ClosurePreview } from "@/server/closures";
import { dayLabel } from "@/server/occurrences";
import { formatHm } from "@/server/timetable";
import { PublishClosureForm, RevertClosureButton } from "@/components/closure-forms";
import { Badge, Button, Card, EmptyState, Field, Input, LinkButton, PageHeader, Select } from "@/components/ui";

export const metadata: Metadata = { title: "Closures and holidays" };
export const dynamic = "force-dynamic";

type SP = { branch?: string; from?: string; to?: string; title?: string; kind?: string; note?: string; preview?: string };

export default async function ClosuresPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requirePath("/timetable/closures");
  const scope = scopeOf(user);
  const db = await getDb();
  const sp = await searchParams;
  const today = todayIST();
  const [branches, closures] = await Promise.all([listBranches(db, scope, { includeInactive: false }), listClosures(db, scope, { sinceDays: 30, limit: 100 })]);
  const branchValue = sp.branch ?? (scope.all ? "all" : (branches[0]?.id ?? ""));
  const values = { branchId: branchValue, dateFrom: sp.from ?? "", dateTo: sp.to || sp.from || "", title: (sp.title ?? "").trim(), kind: isClosureKind(sp.kind) ? sp.kind : "holiday", note: sp.note ?? "" };
  let preview: ClosurePreview | null = null;
  let previewError = "";
  if (sp.preview && values.dateFrom) {
    try {
      preview = await previewClosure(db, scope, { branchId: values.branchId === "all" ? null : values.branchId, dateFrom: values.dateFrom, dateTo: values.dateTo, title: values.title, kind: values.kind as "holiday", note: values.note });
    } catch (e) {
      if (!(e instanceof UserError) && !(e instanceof AuthzError)) throw e;
      previewError = e.message;
    }
  }
  const upcoming = closures.filter((c) => c.status === "published");
  const undone = closures.filter((c) => c.status === "reverted");
  return (
    <>
      <PageHeader
        title="Closures and holidays"
        subtitle="Mark a day or a range as closed for one branch or all of them. Every class in that range is cancelled, students, parents and teachers are told once, and you can undo it in one step."
        actions={<LinkButton href="/timetable" variant="secondary">Timetable</LinkButton>}
      />

      <Card className="mb-6 p-5">
        <h2 className="mb-3 text-base font-bold">New closure</h2>
        <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Branch">
            <Select name="branch" defaultValue={branchValue}>
              {scope.all && <option value="all">All branches</option>}
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="First day">
            <Input name="from" type="date" required min={today} defaultValue={values.dateFrom} />
          </Field>
          <Field label="Last day" hint="Same as the first day for one day.">
            <Input name="to" type="date" min={today} defaultValue={values.dateTo} />
          </Field>
          <Field label="Kind">
            <Select name="kind" defaultValue={values.kind}>
              {Object.entries(CLOSURE_KINDS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Name" className="sm:col-span-2">
            <Input name="title" required maxLength={100} placeholder="e.g. Diwali" defaultValue={values.title} />
          </Field>
          <Field label="Note for families (optional)" className="sm:col-span-2">
            <Input name="note" maxLength={200} defaultValue={values.note} />
          </Field>
          <input type="hidden" name="preview" value="1" />
          <div className="sm:col-span-2 lg:col-span-4">
            <Button type="submit" variant="secondary">
              Preview what it cancels
            </Button>
          </div>
        </form>
        {previewError && (
          <p role="alert" className="mt-4 rounded-lg bg-bad-tint px-3 py-2 text-sm font-medium text-bad">
            {previewError}
          </p>
        )}
        {preview && (
          <div className="mt-5 border-t border-line pt-4" data-testid="closure-preview">
            <h3 className="text-sm font-bold">
              Preview: {values.title || "Closure"}, {closureRange({ dateFrom: values.dateFrom, dateTo: values.dateTo })}
            </h3>
            <p className="mt-1 text-sm" data-testid="closure-preview-summary">
              {preview.total} {preview.total === 1 ? "class" : "classes"} would be cancelled in {preview.batches} {preview.batches === 1 ? "batch" : "batches"}. {preview.families} {preview.families === 1 ? "family" : "families"} and {preview.teachers} {preview.teachers === 1 ? "teacher" : "teachers"} would get one notice each.
            </p>
            {preview.kept.length > 0 && (
              <p className="mt-1 text-sm text-warn">
                {preview.kept.length}
                {preview.kept.length >= 50 ? "+" : ""} {preview.kept.length === 1 ? "class stays" : "classes stay"} because attendance was already taken: {preview.kept.slice(0, 5).map((k) => `${k.batchName} ${dayLabel(k.date)}`).join(", ")}
                {preview.kept.length > 5 ? "..." : ""}
              </p>
            )}
            <ClassList rows={preview.rows} total={preview.total} />
            <PublishClosureForm values={values} count={preview.total} />
          </div>
        )}
      </Card>

      <h2 className="mb-2 text-base font-bold">Calendar</h2>
      {!upcoming.length ? (
        <EmptyState title="No closures yet" body="Closures you publish appear here with the number of classes they cancelled." />
      ) : (
        <Card className="mb-6 divide-y divide-line overflow-hidden" data-testid="closures">
          {upcoming.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-sm font-bold">
                  {c.title} <Badge tone="brand">{CLOSURE_KINDS[c.kind]}</Badge>
                </p>
                <p className="text-xs text-muted">
                  {closureRange(c)} &middot; {c.branchName} &middot; {c.cancelled} {c.cancelled === 1 ? "class" : "classes"} cancelled &middot; by {c.createdByName || "staff"}
                  {c.note ? ` · ${c.note}` : ""}
                </p>
              </div>
              {c.canUndo && <RevertClosureButton id={c.id} />}
            </div>
          ))}
        </Card>
      )}
      {undone.length > 0 && (
        <p className="text-xs text-muted">
          Undone recently: {undone.map((c) => `${c.title} (${formatDate(c.dateFrom)})`).join(", ")}
        </p>
      )}
      <p className="mt-6 text-sm">
        <Link href="/timetable/bulk" className="font-semibold text-brand hover:underline">
          Shift a batch or swap a teacher for a date range
        </Link>
      </p>
    </>
  );
}

function ClassList({ rows, total }: { rows: ClosurePreview["rows"]; total: number }) {
  if (!rows.length) return <p className="mt-3 text-sm text-muted">No classes fall in this range, so nothing is cancelled now. Classes added to the timetable later inside it will be cancelled automatically.</p>;
  return (
    <ul className="mt-3 max-h-80 divide-y divide-line overflow-auto rounded-xl border border-line text-sm" data-testid="closure-classes">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-wrap gap-x-3 px-3 py-1.5">
          <span className="tabular w-36 shrink-0 font-semibold">
            {dayLabel(r.date)} {formatHm(r.startMin)}
          </span>
          <span className="min-w-0 flex-1">{r.batchName}</span>
          <span className="text-xs text-muted">
            {r.teacherName || "No teacher"}
            {r.room ? ` · ${r.room}` : ""} · {r.branchName}
          </span>
        </li>
      ))}
      {total > rows.length && <li className="px-3 py-1.5 text-xs text-muted">and {total - rows.length} more</li>}
    </ul>
  );
}
