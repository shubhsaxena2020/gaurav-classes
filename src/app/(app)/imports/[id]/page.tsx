import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { KINDS, type ImportKind } from "@/server/import-kinds";
import { getImport, importProblems, remainingRows } from "@/server/imports";
import { CancelImportButton, ConfirmImportForm, ImportProgress } from "@/components/import-forms";
import { ImportStatusBadge } from "@/components/import-status";
import { Card, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Import" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const SHOWN = 100;

function Stat({ label, value, tone, testid }: { label: string; value: number; tone?: "ok" | "bad" | "warn"; testid: string }) {
  const color = tone === "ok" ? "text-ok" : tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "text-foreground";
  return (
    <div className="rounded-xl border border-line bg-surface p-4" data-testid={testid}>
      <p className={`text-2xl font-extrabold ${color}`}>{value.toLocaleString("en-IN")}</p>
      <p className="mt-0.5 text-xs font-semibold text-muted">{label}</p>
    </div>
  );
}

export default async function ImportPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/imports");
  const { id } = await params;
  const db = await getDb();
  const scope = scopeOf(user);
  const job = await getImport(db, scope, id);
  if (!job) notFound();
  const def = KINDS[job.kind as ImportKind];
  const s = job.summaryT;
  const problems = job.status === "cancelled" ? null : await importProblems(db, scope, id, { limit: SHOWN });
  const remaining = job.status === "running" ? await remainingRows(db, id) : 0;
  const r = job.resultT;
  return (
    <>
      <PageHeader
        title={`${def.label}: ${job.fileName || "file"}`}
        subtitle={`${job.branchName}. Uploaded by ${job.createdByName || "an admin"} on ${formatDateTime(job.createdAt)}.`}
        actions={
          <>
            <ImportStatusBadge status={job.status} />
            <LinkButton href="/imports" variant="secondary" size="sm">
              All imports
            </LinkButton>
          </>
        }
      />

      {job.status === "review" && (
        <>
          <p className="mb-3 text-sm text-muted" data-testid="dry-run-note">
            This is a dry run: nothing has been saved. Row numbers are the row numbers in your spreadsheet (the header is row 1).
          </p>
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Rows in the file" value={job.totalRows} testid="stat-total" />
            <Stat label="Will be added" value={s.new + s.update} tone="ok" testid="stat-new" />
            <Stat label="Already there (skipped)" value={s.exists} testid="stat-exists" />
            <Stat label="Have a problem" value={s.error} tone={s.error ? "bad" : undefined} testid="stat-error" />
          </div>
        </>
      )}

      {s.notes.length > 0 && job.status !== "cancelled" && (
        <ul className="mb-4 list-disc space-y-1 rounded-lg border border-line bg-surface px-8 py-3 text-sm text-muted" data-testid="import-notes">
          {s.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}

      {job.status === "review" && (
        <Card className="mb-6 space-y-3 p-5">
          {def.strict && s.error > 0 ? (
            <p className="text-sm font-medium text-bad" role="alert" data-testid="strict-note">
              A timetable is imported all or nothing, so it cannot be confirmed while any row has a problem. Fix the rows below (download the error list), then upload the file again.
            </p>
          ) : s.error > 0 ? (
            <p className="text-sm text-muted">The {s.error.toLocaleString("en-IN")} rows with a problem will be skipped. Fix them in your file and upload it again later: rows that are already in will not be added twice.</p>
          ) : null}
          {s.new + s.update === 0 ? <p className="text-sm font-medium">There is nothing new to import in this file.</p> : null}
          <div className="flex flex-wrap items-start gap-3">
            <ConfirmImportForm id={job.id} count={s.new + s.update} bad={s.error} strict={def.strict} />
            <CancelImportButton id={job.id} />
          </div>
        </Card>
      )}

      {job.status === "running" && (
        <Card className="mb-6 space-y-3 p-5">
          <h2 className="text-base font-bold">Importing</h2>
          <ImportProgress id={job.id} remaining={remaining} toApply={job.toApply} />
        </Card>
      )}

      {job.status === "failed" && (
        <Card className="mb-6 space-y-2 border-bad/40 p-5" data-testid="import-failed">
          <h2 className="text-base font-bold text-bad">This import stopped</h2>
          <p className="text-sm">{job.error || "Something went wrong."}</p>
          <p className="text-sm text-muted">
            {def.strict ? "Nothing from this file was saved. Fix the cause and upload the file again." : "Rows that were already saved stay. Upload the file again to add the rest: rows that are already in will not be added twice."}
          </p>
        </Card>
      )}

      {job.status === "done" && r && (
        <>
          <p className="mb-3 text-sm text-muted">Finished {job.finishedAt ? formatDateTime(job.finishedAt) : ""} in {job.chunks.length} step{job.chunks.length === 1 ? "" : "s"}.</p>
          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5" data-testid="import-result">
            <Stat label="Added" value={r.created} tone="ok" testid="res-created" />
            <Stat label="Re-enrolled" value={r.updated} testid="res-updated" />
            <Stat label="Already there (skipped)" value={r.skipped} testid="res-skipped" />
            <Stat label="Not imported (problem in file)" value={r.rejected} tone={r.rejected ? "warn" : undefined} testid="res-rejected" />
            <Stat label="Refused while importing" value={r.failed} tone={r.failed ? "bad" : undefined} testid="res-failed" />
          </div>
        </>
      )}

      {problems && problems.total > 0 && (
        <section aria-labelledby="problems-h">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 id="problems-h" className="text-base font-bold">
              Rows with a problem ({problems.total.toLocaleString("en-IN")})
            </h2>
            <LinkButton href={`/api/imports/${job.id}/errors`} variant="secondary" size="sm" data-testid="download-errors" download>
              Download the full list (CSV)
            </LinkButton>
          </div>
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-left text-sm" data-testid="problem-table">
              <thead className="border-b border-line text-xs text-muted">
                <tr>
                  <th className="px-4 py-2 font-semibold">Row</th>
                  <th className="px-4 py-2 font-semibold">Column</th>
                  <th className="px-4 py-2 font-semibold">What is wrong</th>
                </tr>
              </thead>
              <tbody>
                {problems.rows.flatMap((p) =>
                  (p.errors.length ? p.errors : [{ column: "", reason: "Not imported." }]).map((e, i) => (
                    <tr key={`${p.line}-${i}`} className="border-b border-line last:border-0">
                      <td className="px-4 py-2 font-semibold">{i === 0 ? p.line : ""}</td>
                      <td className="px-4 py-2 font-mono text-xs">{e.column}</td>
                      <td className="px-4 py-2">{e.reason}</td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </Card>
          {problems.total > SHOWN && (
            <p className="mt-2 text-xs text-muted">
              Showing the first {SHOWN} rows. <Link href={`/api/imports/${job.id}/errors`} className="font-semibold text-brand hover:underline">Download the full list</Link> to see all {problems.total.toLocaleString("en-IN")}.
            </p>
          )}
        </section>
      )}
    </>
  );
}
