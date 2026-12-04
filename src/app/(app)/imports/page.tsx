import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { listBranches } from "@/server/branches";
import { IMPORT_KINDS, KINDS } from "@/server/import-kinds";
import { IMPORT_MAX_BYTES, ROWS_KEEP_DAYS, listImports } from "@/server/imports";
import { UploadImportForm } from "@/components/import-forms";
import { ImportStatusBadge } from "@/components/import-status";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Import from CSV" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function ImportsPage() {
  const user = await requirePath("/imports");
  const scope = scopeOf(user);
  const db = await getDb();
  const [branches, recent] = await Promise.all([listBranches(db, scope), listImports(db, scope, 15)]);
  const kinds = IMPORT_KINDS.map((k) => ({ value: k, label: KINDS[k].label, maxRows: KINDS[k].maxRows }));
  return (
    <>
      <PageHeader title="Import from CSV" subtitle="Bring in your existing students, batches, enrolments and weekly timetable from a spreadsheet. You check every row before anything is saved." />

      <div className="grid gap-6 lg:grid-cols-[1fr_1.2fr]">
        <Card className="space-y-4 p-5">
          <h2 className="text-base font-bold">1. Download a template</h2>
          <p className="text-sm text-muted">Fill it in Excel or Google Sheets, then save it as CSV. The two example rows are only there to show the format: delete them. Do the imports in this order, because each one looks things up in the one before.</p>
          <ol className="space-y-3 text-sm">
            {IMPORT_KINDS.map((k, i) => (
              <li key={k} className="rounded-lg border border-line p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">
                    {i + 1}. {KINDS[k].label}
                  </span>
                  <LinkButton href={`/api/imports/template/${k}`} variant="secondary" size="sm" data-testid={`template-${k}`} download>
                    Template
                  </LinkButton>
                </div>
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs font-semibold text-brand">Columns</summary>
                  <ul className="mt-2 space-y-1 text-xs text-muted">
                    {KINDS[k].columns.map((c) => (
                      <li key={c.key}>
                        <code className="font-mono text-foreground">{c.key}</code>
                        {c.required ? " (required)" : ""}: {c.hint}
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ol>
        </Card>

        <Card className="space-y-4 p-5">
          <h2 className="text-base font-bold">2. Upload and check</h2>
          {branches.length ? <UploadImportForm kinds={kinds} branches={branches.map((b) => ({ id: b.id, name: b.name }))} maxMb={IMPORT_MAX_BYTES / 1024 / 1024} /> : <EmptyState title="No branch to import into" />}
          <ul className="list-disc space-y-1 pl-5 text-xs text-muted" data-testid="import-limits">
            <li>
              File size: up to {IMPORT_MAX_BYTES / 1024 / 1024} MB. Rows per file: students and enrolments {KINDS.students.maxRows.toLocaleString("en-IN")}, batches {KINDS.batches.maxRows.toLocaleString("en-IN")}, timetable {KINDS.timetable.maxRows.toLocaleString("en-IN")}. For more, split the file and import the parts one after another.
            </li>
            <li>Dates are written DD/MM/YYYY. Phone numbers may have +91, spaces or a leading 0.</li>
            <li>Importing the same file again adds nothing: rows that already exist are skipped and never changed.</li>
            <li>The checked rows are kept for {ROWS_KEEP_DAYS} days so you can download the error list, then deleted.</li>
          </ul>
        </Card>
      </div>

      <h2 className="mb-3 mt-8 text-base font-bold">Recent imports</h2>
      {recent.length === 0 ? (
        <EmptyState title="No imports yet" body="Upload your first file above." />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-left text-sm" data-testid="import-list">
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th className="px-4 py-2 font-semibold">When</th>
                <th className="px-4 py-2 font-semibold">What</th>
                <th className="px-4 py-2 font-semibold">Branch</th>
                <th className="px-4 py-2 font-semibold">Rows</th>
                <th className="px-4 py-2 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((j) => (
                <tr key={j.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-2">
                    <Link href={`/imports/${j.id}`} prefetch={false} className="font-semibold text-brand hover:underline">
                      {formatDateTime(j.createdAt)}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{KINDS[j.kind as keyof typeof KINDS]?.label ?? j.kind}</td>
                  <td className="px-4 py-2">{j.branchName}</td>
                  <td className="px-4 py-2">{j.totalRows.toLocaleString("en-IN")}</td>
                  <td className="px-4 py-2">
                    <ImportStatusBadge status={j.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
