import type { Metadata } from "next";
import { todayIST } from "@/lib/money";
import { redirect } from "next/navigation";
import { FileImage, FileText } from "lucide-react";
import { getDb } from "@/db";
import { privateNoteAction, removeNoteAction, shareNoteAction } from "@/actions/comms";
import { requirePath } from "@/lib/auth";
import { getT } from "@/lib/locale";
import { fmtDate } from "@/lib/i18n";
import { studentContext } from "@/server/access";
import { studentBatches } from "@/server/content";
import { myNotes, sharedNotes } from "@/server/notes";
import { NoteUploadForm } from "@/components/comms-forms";
import { uploadsAvailable } from "@/server/storage";
import { ActionForm, Badge, Button, Card, EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "My notes" };
export const dynamic = "force-dynamic";

const TONE = { private: "neutral", pending: "warn", shared: "ok", rejected: "bad" } as const;

export default async function StudentNotesPage() {
  const user = await requirePath("/learn");
  if (user.role !== "student") redirect("/content");
  const { t, locale } = await getT();
  const db = await getDb();
  const ctx = await studentContext(db, user.id);
  if (!ctx || !ctx.batchIds.length) return <EmptyState title={t("home.notEnrolled")} body={t("home.notEnrolledBody")} />;
  const [mine, shared, batches] = await Promise.all([myNotes(db, ctx), sharedNotes(db, ctx), studentBatches(db, user.id)]);
  const icon = (type: string) => (type === "pdf" ? FileText : FileImage);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">{t("notes.title")}</h1>
        <p className="mt-1 text-sm text-muted">{t("notes.subtitle")}</p>
      </div>
      {uploadsAvailable() ? (
        <NoteUploadForm
          batches={batches}
          labels={{ heading: t("notes.add"), title: t("notes.name"), batch: t("notes.batch"), file: t("notes.file"), fileHint: t("notes.fileHint"), share: t("notes.shareAsk"), save: t("notes.save") }}
        />
      ) : (
        <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">{t("notes.off")}</p>
      )}
      <section>
        <h2 className="mb-2 text-base font-extrabold">{t("notes.mine")}</h2>
        {!mine.length ? (
          <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">{t("notes.none")}</p>
        ) : (
          <ul className="space-y-3" data-testid="my-notes">
            {mine.map((n) => {
              const Icon = icon(n.fileType);
              return (
                <li key={n.id}>
                  <Card className="p-4">
                    <div className="flex items-start gap-3">
                      <Icon className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <a href={`/api/notes/${n.id}/file`} target="_blank" rel="noopener noreferrer" className="block break-words font-bold">
                          {n.title}
                        </a>
                        <p className="text-xs text-muted">
                          {n.batchName} &middot; {fmtDate(todayIST(n.createdAt), locale)}
                        </p>
                        <p className="mt-1.5">
                          <Badge tone={TONE[n.status]}>{t(`notes.status.${n.status}` as "notes.status.private")}</Badge>
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {(n.status === "private" || n.status === "rejected") && (
                        <ActionForm action={shareNoteAction} success="Note shared with the batch">
                          <input type="hidden" name="id" value={n.id} />
                          <Button type="submit" size="sm" variant="secondary" className="min-h-10">
                            {t("notes.share")}
                          </Button>
                        </ActionForm>
                      )}
                      {(n.status === "pending" || n.status === "shared") && (
                        <ActionForm action={privateNoteAction} success="Note kept private">
                          <input type="hidden" name="id" value={n.id} />
                          <Button type="submit" size="sm" variant="secondary" className="min-h-10">
                            {t("notes.makePrivate")}
                          </Button>
                        </ActionForm>
                      )}
                      <ActionForm action={removeNoteAction} success="Note removed">
                        <input type="hidden" name="id" value={n.id} />
                        <Button type="submit" size="sm" variant="ghost" className="min-h-10">
                          {t("notes.remove")}
                        </Button>
                      </ActionForm>
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section>
        <h2 className="mb-2 text-base font-extrabold">{t("notes.sharedTitle")}</h2>
        {!shared.length ? (
          <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">{t("notes.sharedNone")}</p>
        ) : (
          <Card className="divide-y divide-line" data-testid="shared-notes">
            {shared.map((n) => {
              const Icon = icon(n.fileType);
              return (
                <a key={n.id} href={`/api/notes/${n.id}/file`} target="_blank" rel="noopener noreferrer" className="flex min-h-14 items-center gap-3 px-4 py-3">
                  <Icon className="size-5 shrink-0 text-brand" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{n.title}</span>
                    <span className="block truncate text-xs text-muted">
                      {t("notes.by", { name: n.by })} &middot; {n.batchName}
                    </span>
                  </span>
                </a>
              );
            })}
          </Card>
        )}
      </section>
    </div>
  );
}
