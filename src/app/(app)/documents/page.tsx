import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { UPLOADS_OFF, uploadsAvailable } from "@/server/storage";
import { FileText, Trash2 } from "lucide-react";
import { removeDocumentAction, setDocumentStatusAction, uploadDocumentAction } from "@/actions/r3";
import { ChildSwitcher } from "@/components/child-switcher";
import { SimpleForm } from "@/components/r3-forms";
import { ActionForm, Badge, Button, Card, EmptyState, PageHeader } from "@/components/ui";
import { formatDate } from "@/lib/money";
import { requireViewer } from "@/lib/viewer";
import { DOCUMENT_CATEGORIES, MAX_DOCUMENT_BYTES, familyDocuments, staffDocuments, type DocumentRow } from "@/server/documents";

export const metadata: Metadata = { title: "Documents" };
export const dynamic = "force-dynamic";

const TONE = { pending: "warn", verified: "ok", rejected: "bad" } as const;
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function Row({ d, who, children }: { d: DocumentRow; who?: boolean; children?: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3" data-testid="document">
      <FileText className="size-5 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0 flex-1 basis-48">
        <p className="break-words text-sm font-bold">{DOCUMENT_CATEGORIES[d.category]}{who && <span className="font-medium text-muted"> · {d.studentName}</span>}</p>
        <p className="break-all text-xs text-muted">{d.filename} · {kb(d.sizeBytes)} · {formatDate(d.createdAt.toISOString().slice(0, 10))}</p>
      </div>
      <Badge tone={TONE[d.status]}>{d.status[0].toUpperCase() + d.status.slice(1)}</Badge>
      <a href={`/api/documents/${d.id}/file`} className="inline-flex min-h-10 items-center text-sm font-semibold text-brand hover:underline">Download</a>
      {children}
    </li>
  );
}

/** The document locker: a student or parent keeps ID proof, marksheets and a photo for the office; admins verify them. Files go to the same store as notes. */
export default async function DocumentsPage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; cursor?: string }> }) {
  const sp = await searchParams;
  const { db, family, scope } = await requireViewer("/documents");
  if (family) {
    if (!family.ctx) return <EmptyState title="Nothing to show" body="No student is linked to this login yet." />;
    const docs = await familyDocuments(db, family.ctx);
    return (
      <>
        <ChildSwitcher kids={family.kids} selectedId={family.ctx.studentId} label="Child" />
        <PageHeader title="Documents" subtitle="ID proof, marksheets and a photo for the office. PDF, PNG or JPEG, up to 3 MB each." />
        <div className="grid gap-6 xl:grid-cols-[minmax(0,26rem)_1fr]">
          {!uploadsAvailable() ? <EmptyState title="Uploads are off" body={UPLOADS_OFF + " Please hand your documents in at the front desk."} /> : <SimpleForm title="Upload a document" action={uploadDocumentAction} submit="Upload" testId="document-form" fields={[{ name: "category", label: "Document type", type: "select", required: true, options: Object.entries(DOCUMENT_CATEGORIES).map(([v, label]) => ({ v, label })), wide: true }, { name: "file", label: "File", hint: "Choose a PDF, PNG or JPG up to 3 MB.", type: "file", required: true, accept: ".pdf,.png,.jpg,.jpeg", maxBytes: MAX_DOCUMENT_BYTES, wide: true }]} />}
          {!docs.length ? (
            <EmptyState title="Your locker is empty" body="Upload an ID proof or a marksheet." />
          ) : (
            <Card className="divide-y divide-line overflow-hidden"><ul className="divide-y divide-line" data-testid="document-list">
              {docs.map((d) => (
                <Row key={d.id} d={d}>
                  {d.status !== "verified" && (
                    <ActionForm action={removeDocumentAction} success="Document removed" confirm={{ title: "Remove this document?", body: "The office will no longer see it." }}>
                      <input type="hidden" name="id" value={d.id} />
                      <Button type="submit" variant="ghost" size="sm" aria-label={`Remove ${d.filename}`}><Trash2 className="size-3.5" aria-hidden /></Button>
                    </ActionForm>
                  )}
                </Row>
              ))}
            </ul></Card>
          )}
        </div>
      </>
    );
  }
  const status = sp.status === "pending" || sp.status === "verified" || sp.status === "rejected" ? sp.status : undefined;
  const page = await staffDocuments(db, scope!, { status, q: sp.q, cursor: sp.cursor });
  return (
    <>
      <PageHeader title="Documents" subtitle="Documents students and parents uploaded, pending ones first. Verify or reject each one." />
      <form method="get" role="search" className="mb-4 flex flex-wrap items-end gap-2">
        <label className="min-w-48 flex-1 text-xs font-semibold text-muted">Search by student<input type="search" name="q" defaultValue={sp.q ?? ""} maxLength={80} className="mt-1 block h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-foreground" /></label>
        <label className="text-xs font-semibold text-muted">Status<select name="status" defaultValue={status ?? ""} className="mt-1 block h-10 rounded-lg border border-line bg-surface px-3 text-sm text-foreground"><option value="">All</option><option value="pending">Pending</option><option value="verified">Verified</option><option value="rejected">Rejected</option></select></label>
        <button type="submit" className="press h-10 rounded-lg bg-brand px-4 text-sm font-bold text-brand-fg">Show</button>
      </form>
      {!page.rows.length ? (
        <EmptyState title="No documents" />
      ) : (
        <Card className="overflow-hidden"><ul className="divide-y divide-line" data-testid="document-list">
          {page.rows.map((d) => (
            <Row key={d.id} d={d} who>
              {(["verified", "rejected"] as const).filter((s) => s !== d.status).map((s) => (
                <ActionForm key={s} action={setDocumentStatusAction} success={s === "verified" ? "Document verified" : "Document rejected"}>
                  <input type="hidden" name="id" value={d.id} />
                  <input type="hidden" name="status" value={s} />
                  <Button type="submit" variant={s === "verified" ? "primary" : "secondary"} size="sm">{s === "verified" ? "Verify" : "Reject"}</Button>
                </ActionForm>
              ))}
            </Row>
          ))}
        </ul></Card>
      )}
      {page.next && <p className="mt-4 text-center"><Link href={`/documents?cursor=${page.next}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}${status ? `&status=${status}` : ""}`} prefetch={false} className="press inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-bold text-brand hover:bg-surface-2">Older documents</Link></p>}
    </>
  );
}
