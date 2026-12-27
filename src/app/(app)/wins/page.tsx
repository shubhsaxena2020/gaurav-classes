import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { Trash2, Trophy } from "lucide-react";
import { postWinAction, removeWinAction, republishWinAction } from "@/actions/r3";
import { SimpleForm } from "@/components/r3-forms";
import { ActionForm, Badge, Button, Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { formatDate } from "@/lib/money";
import { requireViewer } from "@/lib/viewer";
import { listBranches } from "@/server/branches";
import { MAX_WIN_PHOTO_BYTES, familyWins, staffWins } from "@/server/wins";

export const metadata: Metadata = { title: "Wins" };
export const dynamic = "force-dynamic";

/** The wins wall: toppers and achievements. Admins post (the student's name is shown to others only with the family's consent); everyone reads. */
export default async function WinsPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const sp = await searchParams;
  const { user, db, family, scope } = await requireViewer("/wins");
  const admin = user.role === "super_admin" || user.role === "branch_admin";
  const page = family ? (family.ctx ? await familyWins(db, family.ctx.branchId, sp.cursor) : { rows: [], next: null, size: 20 }) : await staffWins(db, scope!, sp.cursor);
  const branches = admin ? (await listBranches(db, scope!)).filter((b) => b.active) : [];
  return (
    <>
      <PageHeader title="Wins" subtitle="Our students' achievements." actions={admin ? <LinkButton href="/api/r3/export?kind=wins" variant="secondary" size="sm" prefetch={false}>Download CSV</LinkButton> : undefined} />
      <div className={admin ? "grid gap-6 xl:grid-cols-[minmax(0,26rem)_1fr]" : ""}>
        {admin && (
          <SimpleForm
            title="Post a win"
            action={postWinAction}
            submit="Post win"
            testId="win-form"
            hidden={{ branchId: branches[0]?.id ?? "" }}
            fields={[
              { name: "studentName", label: "Student", required: true, max: 80 },
              { name: "exam", label: "Exam", required: true, max: 80, placeholder: "SSC CGL" },
              { name: "result", label: "Rank or score", required: true, max: 80, placeholder: "Sample · 18/20 on the mock test" },
              { name: "showName", label: "The family agreed to show the student's name", hint: "Without it, others see only \"A student\"." , type: "checkbox" },
              { name: "photo", label: "Photo (optional)", type: "file", accept: ".png,.jpg,.jpeg", maxBytes: MAX_WIN_PHOTO_BYTES, hint: "PNG or JPEG, up to 2 MB. Shown to families only when the name is shown.", wide: true },
              { name: "showPublic", label: "Also show on the public results page", hint: "Needs the name consent. Strangers see only the first name, the result and the photo (if any).", type: "checkbox" },
            ]}
          />
        )}
        <div>
          {!page.rows.length ? (
            <EmptyState title="No wins posted yet" body={admin ? "Post the first achievement." : "Achievements will appear here."} />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2" data-testid="wins-list">
              {page.rows.map((w) => (
                <Card key={w.id} className="flex gap-3 p-4" data-testid="win">
                  {w.hasPhoto ? (
                    // eslint-disable-next-line @next/next/no-img-element -- served by our own route; sizes are fixed so there is no layout shift
                    <img src={`/api/wins/${w.id}/photo`} alt={`Photo of ${admin ? w.studentName : w.shownName}`} width={44} height={44} loading="lazy" className="size-11 shrink-0 rounded-xl object-cover" data-testid="win-photo" />
                  ) : (
                    <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-warn-tint text-warn"><Trophy className="size-5" aria-hidden /></span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-base font-extrabold">{admin ? w.studentName : w.shownName}</p>
                    <p className="break-words text-sm font-semibold text-brand">{w.result}</p>
                    <p className="break-words text-xs text-muted">{w.exam} · {formatDate(w.createdAt.toISOString().slice(0, 10))}</p>
                    {admin && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Badge tone={w.showName ? "ok" : "neutral"}>{w.showName ? "Name shown" : "Name hidden"}</Badge>
                        {w.showPublic && <Badge tone="brand">Public</Badge>}
                        {w.hasPhoto && <Badge tone="neutral">Photo</Badge>}
                        {w.audienceFrozen && (
                          <>
                            <Badge tone="warn">Staff only (from before the merge)</Badge>
                            <ActionForm action={republishWinAction} success="Win republished" confirm={{ title: "Show this win to families?", body: "It was posted before the centres were merged and nothing records which families saw it. Republishing shows it to every family of the centre." }}>
                              <input type="hidden" name="id" value={w.id} />
                              <Button type="submit" variant="secondary" size="sm">Republish</Button>
                            </ActionForm>
                          </>
                        )}
                        <ActionForm action={removeWinAction} success="Win removed" confirm={{ title: "Remove this win?", body: "It leaves the wall for everyone." }} className="ml-auto">
                          <input type="hidden" name="id" value={w.id} />
                          <Button type="submit" variant="ghost" size="sm" aria-label={`Remove win of ${w.studentName}`}><Trash2 className="size-3.5" aria-hidden /></Button>
                        </ActionForm>
                      </div>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
          {page.next && <p className="mt-4 text-center"><Link href={`/wins?cursor=${page.next}`} prefetch={false} className="press inline-flex min-h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-bold text-brand hover:bg-surface-2">Older wins</Link></p>}
        </div>
      </div>
    </>
  );
}
