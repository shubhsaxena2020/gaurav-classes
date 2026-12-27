import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, ExternalLink } from "lucide-react";
import { getDb } from "@/db";
import { clientIp, requirePath, scopeOf } from "@/lib/auth";
import { getT } from "@/lib/locale";
import { logAccess, materialExtension, myProgress, readableItem } from "@/server/content";
import { MaterialReader } from "@/components/material-reader";
import { VideoPlayer } from "@/components/player";
import { Badge, Card, LinkButton } from "@/components/ui";

export const metadata: Metadata = { title: "Study material" };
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
  const canDownload = item.allowDownload;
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
          <Card className="overflow-hidden">
            <MaterialReader id={item.id} title={item.title} userId={user.id} picture={materialExtension(item.storageRef) !== "pdf"} />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line p-3">
              <span className="text-sm text-muted">{materialExtension(item.storageRef).toUpperCase()} · {Math.max(1, Math.round(item.sizeBytes / 1024))} KB</span>
              {canDownload && <a href={`/api/content/${item.id}/file?d=attachment`} className={`${btn} bg-brand text-brand-fg`}>
                <Download className="size-4" aria-hidden /> {t("item.download")}
              </a>}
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
