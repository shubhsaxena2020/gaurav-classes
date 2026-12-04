import type { Metadata } from "next";
import { requirePath } from "@/lib/auth";
import { Button, Card, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Backup" };
export const dynamic = "force-dynamic";

export default async function BackupPage() {
  await requirePath("/backup");
  return (
    <>
      <PageHeader title="Backup" subtitle="A copy of everything in the system, for the owner only." />
      <Card className="max-w-2xl space-y-4 p-6">
        <p className="text-sm">
          The download is one zip file with every table twice: as JSON (used to restore into a fresh database) and as CSV (to open in Excel or Google Sheets).
        </p>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li>Password hashes and login sessions are left out on purpose. After a restore, people need their passwords set again.</li>
          <li>Uploaded files (notes, DPPs) live in the file store (Supabase Storage or R2) and are not inside the zip.</li>
          <li>The file contains personal details of students and parents. Store it somewhere private and do not share it.</li>
          <li>Each download is recorded in the audit log.</li>
        </ul>
        <form action="/api/backup" method="post">
          <Button type="submit" data-testid="download-backup">
            Download backup
          </Button>
        </form>
        <p className="text-xs text-muted">How to restore is in docs/RUNBOOK.md.</p>
      </Card>
    </>
  );
}
