import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, CheckCircle2, FileText, Link2, PlayCircle } from "lucide-react";
import { getDb } from "@/db";
import { requirePath } from "@/lib/auth";
import { getT } from "@/lib/locale";
import { studentLibrary } from "@/server/content";
import { clock } from "@/components/player";
import { Badge, Card, EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "Batch content" };
export const dynamic = "force-dynamic";

const ICON = { video: PlayCircle, notes: FileText, dpp: FileText, link: Link2 } as const;

export default async function LearnBatchPage({ params }: { params: Promise<{ batchId: string }> }) {
  const user = await requirePath("/learn");
  const { batchId } = await params;
  if (user.role !== "student") redirect(`/content/${batchId}`);
  const { t } = await getT();
  const lib = await studentLibrary(await getDb(), user.id, batchId);
  if (!lib) notFound();
  return (
    <>
      <Link href="/learn" className="mb-3 inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> {t("learn.title")}
      </Link>
      <h1 className="mb-5 break-words text-xl font-extrabold tracking-tight">{lib.batch.name}</h1>
      {!lib.chapters.length ? (
        <EmptyState title={t("learn.nothing")} body={t("learn.nothingBody")} />
      ) : (
        <div className="space-y-4">
          {lib.chapters.map((c) => (
            <Card key={c.id} className="overflow-hidden">
              <h2 className="break-words border-b border-line bg-background/60 px-4 py-2.5 font-bold">{c.title}</h2>
              <ul className="divide-y divide-line">
                {c.items.map((i) => {
                  const Icon = ICON[i.type];
                  return (
                    <li key={i.id}>
                      <Link href={`/learn/item/${i.id}`} prefetch={false} className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-background/60">
                        <Icon className="size-5 shrink-0 text-brand" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words font-semibold">{i.title}</span>
                          <span className="text-xs text-muted">
                            {t(`type.${i.type}` as "type.video")} &middot; {t(i.lang === "hi" ? "itemlang.hi" : "itemlang.en")}
                          </span>
                        </span>
                        {i.completed ? (
                          <Badge tone="ok" className="shrink-0">
                            <CheckCircle2 className="mr-1 size-3.5" aria-hidden /> {t("learn.done")}
                          </Badge>
                        ) : i.seconds > 3 ? (
                          <Badge tone="brand" className="shrink-0">
                            {t("learn.resume", { time: clock(i.seconds) })}
                          </Badge>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
