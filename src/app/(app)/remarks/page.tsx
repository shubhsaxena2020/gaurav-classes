import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { addRemarkAction } from "@/actions/r3";
import { SimpleForm } from "@/components/r3-forms";
import { RemarkList } from "@/components/r3-lists";
import { LinkButton, Card, PageHeader } from "@/components/ui";
import { requireViewer } from "@/lib/viewer";
import { listRemarks } from "@/server/remarks";
import { searchStaffStudents } from "@/server/student-access";

export const metadata: Metadata = { title: "Remarks" };
export const dynamic = "force-dynamic";

/** Teachers: find a student of one of your batches and leave a short remark; you see only your own. Admins: read every remark of their branches. */
export default async function RemarksPage({ searchParams }: { searchParams: Promise<{ q?: string; cursor?: string; sq?: string }> }) {
  const sp = await searchParams;
  const { user, db, scope } = await requireViewer("/remarks");
  const teacher = user.role === "teacher";
  const found = teacher && sp.sq ? await searchStaffStudents(db, scope!, sp.sq, 10) : [];
  const page = await listRemarks(db, scope!, { q: sp.q, cursor: sp.cursor });
  return (
    <>
      <PageHeader title="Remarks" subtitle={teacher ? "Short notes about your students. Parents and admins can read them; students cannot." : "Every teacher remark in your branches, newest first."} actions={<LinkButton href="/api/r3/export?kind=remarks" variant="secondary" size="sm" prefetch={false}>Download CSV</LinkButton>} />
      {teacher && (
        <div className="mb-6 space-y-3">
          <form method="get" role="search" className="flex flex-wrap items-end gap-2">
            <label className="min-w-48 flex-1 text-xs font-semibold text-muted">
              Find a student to write about
              <input type="search" name="sq" defaultValue={sp.sq ?? ""} maxLength={80} placeholder="Student name" className="mt-1 block h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-foreground" />
            </label>
            <button type="submit" className="press h-10 rounded-lg bg-brand px-4 text-sm font-bold text-brand-fg">Find</button>
          </form>
          {sp.sq && !found.length && <p className="text-sm text-muted">No student of your batches matches.</p>}
          {found.map((s) => (
            <Card key={s.id} className="p-4" data-testid="remark-student">
              <div className="mb-2 flex flex-wrap items-center gap-3">
                <p className="font-bold">{s.name}{s.className ? <span className="ml-2 text-xs font-medium text-muted">{s.className}</span> : null}</p>
                <Link href={`/progress/${s.id}`} prefetch={false} className="text-xs font-bold text-brand hover:underline">Progress</Link>
              </div>
              <SimpleForm bare action={addRemarkAction} submit="Save remark" hidden={{ studentId: s.id }} fields={[{ name: "body", label: "Remark", type: "textarea", required: true, max: 500 }]} />
            </Card>
          ))}
        </div>
      )}
      {!teacher && (
        <form method="get" role="search" className="mb-4 flex flex-wrap items-end gap-2">
          <label className="min-w-48 flex-1 text-xs font-semibold text-muted">
            Search by student
            <input type="search" name="q" defaultValue={sp.q ?? ""} maxLength={80} className="mt-1 block h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-foreground" />
          </label>
          <button type="submit" className="press h-10 rounded-lg bg-brand px-4 text-sm font-bold text-brand-fg">Search</button>
        </form>
      )}
      <RemarkList remarks={page.rows} showStudent canRemove={teacher ? "own" : true} canEdit={teacher} empty="No remarks yet." />
      {page.next && <p className="mt-4 text-center"><Link href={`/remarks?cursor=${page.next}${sp.q ? `&q=${encodeURIComponent(sp.q)}` : ""}`} prefetch={false} className="press inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-bold text-brand hover:bg-surface-2">Older remarks</Link></p>}
    </>
  );
}
