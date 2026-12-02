import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, CheckCircle2, FileText, Link2, PlayCircle } from "lucide-react";
import { getDb } from "@/db";
import { requirePath } from "@/lib/auth";
import { studentLibrary } from "@/server/content";
import { clock } from "@/components/player";
import { Badge, Card, EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "Batch content" };
export const dynamic = "force-dynamic";

const ICON = { video: PlayCircle, notes: FileText, dpp: FileText, link: Link2 } as const;
const LABEL = { video: "Video", notes: "Notes", dpp: "DPP", link: "Live class" } as const;

export default async function LearnBatchPage({ params }: { params: Promise<{ batchId: string }> }) {
  const user = await requirePath("/learn");
  const { batchId } = await params;
  if (user.role !== "student") redirect(`/content/${batchId}`);
  const lib = await studentLibrary(await getDb(), user.id, batchId);
  if (!lib) notFound();
  return (
    <>
      <Link href="/learn" className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> My learning
      </Link>
      <h1 className="mb-5 text-xl font-extrabold tracking-tight sm:text-2xl">{lib.batch.name}</h1>
      {!lib.chapters.length ? (
        <EmptyState title="Nothing published yet" body="Your teacher has not published any lectures or notes for this batch yet." />
      ) : (
        <div className="space-y-4">
          {lib.chapters.map((c) => (
            <Card key={c.id} className="overflow-hidden">
              <h2 className="border-b border-line bg-background/60 px-4 py-2.5 font-bold">{c.title}</h2>
              <ul className="divide-y divide-line">
                {c.items.map((i) => {
                  const Icon = ICON[i.type];
                  return (
                    <li key={i.id}>
                      <Link href={`/learn/item/${i.id}`} prefetch={false} className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-background/60">
                        <Icon className="size-5 shrink-0 text-brand" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold">{i.title}</span>
                          <span className="text-xs text-muted">
                            {LABEL[i.type]} &middot; {i.lang === "hi" ? "Hindi" : "English"}
                          </span>
                        </span>
                        {i.completed ? (
                          <Badge tone="ok">
                            <CheckCircle2 className="mr-1 size-3.5" aria-hidden /> Done
                          </Badge>
                        ) : i.seconds > 3 ? (
                          <Badge tone="brand">Resume {clock(i.seconds)}</Badge>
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
