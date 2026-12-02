import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, ExternalLink, FileText } from "lucide-react";
import { getDb } from "@/db";
import { clientIp, requirePath, scopeOf } from "@/lib/auth";
import { logAccess, myProgress, readableItem } from "@/server/content";
import { VideoPlayer } from "@/components/player";
import { Badge, Card, LinkButton } from "@/components/ui";

export const metadata: Metadata = { title: "Lesson" };
export const dynamic = "force-dynamic";

export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/learn");
  const { id } = await params;
  const db = await getDb();
  const r = await readableItem(db, { id: user.id, name: user.name, role: user.role, branchIds: user.branchIds }, scopeOf(user), id);
  if (!r) notFound();
  const { item } = r;
  const student = r.mode === "student";
  if (student && (item.type === "video" || item.type === "link")) await logAccess(db, user.id, item, "view", await clientIp());
  const progress = student && item.type === "video" ? await myProgress(db, user.id, item.id) : { seconds: 0, completed: false };
  const back = student ? `/learn/${item.batchId}` : `/content/${item.batchId}`;
  // Watermark: the viewer's name and the last 4 digits of their number, so a leaked recording points back to an account.
  const watermark = `${r.studentName}${r.studentPhone ? ` · ••${r.studentPhone.slice(-4)}` : ""}`;
  const canDownload = !student || item.allowDownload;
  return (
    <>
      <Link href={back} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> {r.batchName}
      </Link>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">{item.title}</h1>
        {!student && item.status !== "published" && <Badge tone="neutral">Draft preview (students cannot see this)</Badge>}
      </div>
      <div className="max-w-4xl">
        {item.type === "video" && (
          <VideoPlayer itemId={item.id} videoId={item.storageRef} start={progress.completed ? 0 : progress.seconds} watermark={watermark} track={student} />
        )}
        {(item.type === "notes" || item.type === "dpp") && (
          <Card className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center">
            <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-brand-tint text-brand">
              <FileText className="size-7" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-bold">{item.type === "dpp" ? "Daily practice problems" : "Notes"} (PDF)</p>
              <p className="text-sm text-muted">{item.sizeBytes ? `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB. ` : ""}The link works for 10 minutes; open the item again for a new one.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <a href={`/api/content/${item.id}/file`} target="_blank" rel="noopener" className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-fg shadow-sm hover:bg-brand-hover">
                <ExternalLink className="size-4" aria-hidden /> Open
              </a>
              {canDownload && (
                <a href={`/api/content/${item.id}/file?d=attachment`} className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-line bg-surface px-4 text-sm font-semibold hover:bg-background">
                  <Download className="size-4" aria-hidden /> Download
                </a>
              )}
            </div>
          </Card>
        )}
        {item.type === "link" && (
          <Card className="flex flex-col items-start gap-3 p-6">
            <p className="font-bold">Live class link</p>
            <p className="break-all text-sm text-muted">{item.storageRef}</p>
            <LinkButton href={item.storageRef} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="size-4" aria-hidden /> Join
            </LinkButton>
          </Card>
        )}
      </div>
    </>
  );
}
