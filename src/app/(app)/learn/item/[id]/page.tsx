import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, ExternalLink, FileText } from "lucide-react";
import { getDb } from "@/db";
import { clientIp, requirePath, scopeOf } from "@/lib/auth";
import { getT } from "@/lib/locale";
import { logAccess, myProgress, readableItem } from "@/server/content";
import { VideoPlayer } from "@/components/player";
import { Badge, Card, LinkButton } from "@/components/ui";

export const metadata: Metadata = { title: "Lesson" };
export const dynamic = "force-dynamic";

export default async function ItemPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePath("/learn");
  const { id } = await params;
  const { t } = await getT();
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
  const btn = "inline-flex h-11 items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-semibold";
  return (
    <>
      <Link href={back} className="mb-3 inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4 shrink-0" aria-hidden /> <span className="break-words">{r.batchName}</span>
      </Link>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="min-w-0 break-words text-xl font-extrabold tracking-tight sm:text-2xl">{item.title}</h1>
        {!student && item.status !== "published" && <Badge tone="neutral">{t("item.draftPreview")}</Badge>}
      </div>
      <div className="max-w-4xl">
        {item.type === "video" && (
          <VideoPlayer
            itemId={item.id}
            videoId={item.storageRef}
            start={progress.completed ? 0 : progress.seconds}
            watermark={watermark}
            track={student}
            labels={{ title: t("player.title"), resumed: t("player.resumed"), saved: t("player.saved"), fullscreen: t("player.fullscreen") }}
          />
        )}
        {(item.type === "notes" || item.type === "dpp") && (
          <Card className="flex flex-col items-start gap-4 p-5">
            <div className="flex w-full items-start gap-3">
              <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-tint text-brand">
                <FileText className="size-6" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-bold">{item.type === "dpp" ? t("item.dppTitle") : t("item.notesTitle")}</p>
                <p className="text-sm text-muted">
                  {item.sizeBytes ? `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB. ` : ""}
                  {t("item.pdfNote")}
                </p>
              </div>
            </div>
            <div className="flex w-full flex-wrap gap-2">
              <a href={`/api/content/${item.id}/file`} target="_blank" rel="noopener" className={`${btn} flex-1 bg-brand text-brand-fg shadow-sm hover:bg-brand-hover`}>
                <ExternalLink className="size-4" aria-hidden /> {t("item.open")}
              </a>
              {canDownload && (
                <a href={`/api/content/${item.id}/file?d=attachment`} className={`${btn} flex-1 border border-line bg-surface hover:bg-background`}>
                  <Download className="size-4" aria-hidden /> {t("item.download")}
                </a>
              )}
            </div>
          </Card>
        )}
        {item.type === "link" && (
          <Card className="flex flex-col items-start gap-3 p-5">
            <p className="font-bold">{t("item.liveTitle")}</p>
            <p className="break-all text-sm text-muted">{item.storageRef}</p>
            <LinkButton href={item.storageRef} target="_blank" rel="noopener noreferrer" className="h-11">
              <ExternalLink className="size-4" aria-hidden /> {t("item.join")}
            </LinkButton>
          </Card>
        )}
      </div>
    </>
  );
}
