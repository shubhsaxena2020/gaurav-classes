import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { addUnitAction, coverUnitAction, removeUnitAction, retargetUnitAction, uncoverUnitAction } from "@/actions/syllabus";
import { requirePath, scopeOf } from "@/lib/auth";
import { fmtDate } from "@/lib/i18n";
import { isUuid } from "@/server/access";
import { getPlan, linkableClasses } from "@/server/syllabus";
import { Bar } from "@/components/ui-parts";
import { Badge, Button, Card, EmptyState, Input, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Syllabus plan" };
export const dynamic = "force-dynamic";

const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export default async function SyllabusBatchPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const { id } = await params;
  const { error } = await searchParams;
  if (!isUuid(id)) notFound();
  const user = await requirePath("/syllabus");
  const db = await getDb();
  const scope = scopeOf(user);
  const plan = await getPlan(db, scope, id);
  if (!plan) notFound();
  const classes = await linkableClasses(db, scope, id);
  const o = plan.overall;
  return (
    <>
      <PageHeader title={plan.batch.name} subtitle={`${plan.batch.branchName} · ${o.covered} of ${o.total} units covered (${o.percent}%), the plan expects ${o.plannedPercent}% by today${o.behind ? `. Behind by ${o.overdue}.` : "."}`} />
      {error && (
        <p role="alert" className="mb-4 rounded-lg bg-bad-tint px-3 py-2 text-sm font-medium text-bad" data-testid="syllabus-error">
          {error.slice(0, 240)}
        </p>
      )}
      <Card className="mb-6 p-5">
        <h2 className="mb-3 text-base font-bold">Add a unit</h2>
        <form action={addUnitAction} className="grid gap-3 sm:grid-cols-4">
          <input type="hidden" name="batchId" value={id} />
          <Input name="subject" placeholder="Subject (e.g. Maths)" maxLength={80} aria-label="Subject" />
          <Input name="title" required minLength={2} maxLength={160} placeholder="Unit (e.g. Quadratic equations)" aria-label="Unit" className="sm:col-span-2" />
          <Input name="targetDate" type="date" required aria-label="Target date" />
          <Button type="submit" className="sm:col-span-4 sm:w-fit">
            Add unit
          </Button>
        </form>
      </Card>
      {!plan.subjects.length ? (
        <EmptyState title="No units yet" body="Add the units of this batch's syllabus with the date each should be done by." />
      ) : (
        <div className="space-y-6" data-testid="syllabus-plan">
          {plan.subjects.map((sub) => (
            <section key={sub.subject}>
              <div className="mb-2 flex flex-wrap items-center gap-3">
                <h2 className="text-base font-extrabold">{sub.subject || "Units"}</h2>
                <div className="w-32">
                  <Bar percent={sub.percent} tone={sub.behind ? "bad" : "ok"} label={`${sub.subject || "Units"} covered`} />
                </div>
                <span className="text-xs text-muted">
                  {sub.covered}/{sub.total} · plan {sub.plannedPercent}%
                </span>
                {sub.behind && <Badge tone="bad">Behind by {sub.overdue}</Badge>}
              </div>
              <Card className="divide-y divide-line overflow-hidden">
                {sub.units.map((u) => (
                  <div key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3" data-testid="unit-row" data-covered={u.covered ? "1" : "0"}>
                    <div className="min-w-0 flex-1 basis-56">
                      <p className={`break-words text-sm font-bold ${u.covered ? "text-muted line-through" : ""}`}>{u.title}</p>
                      <p className="text-xs text-muted">
                        Target {fmtDate(u.targetDate, "en")}
                        {u.covered && u.coveredAt ? ` · covered ${fmtDate(u.coveredAt.toISOString().slice(0, 10), "en")} by ${u.coveredByName}` : ""}
                        {u.overdue ? " · overdue" : ""}
                      </p>
                    </div>
                    {u.covered ? (
                      <form action={uncoverUnitAction}>
                        <input type="hidden" name="batchId" value={id} />
                        <input type="hidden" name="id" value={u.id} />
                        <Button type="submit" variant="ghost" size="sm">
                          Undo
                        </Button>
                      </form>
                    ) : (
                      <form action={coverUnitAction} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="batchId" value={id} />
                        <input type="hidden" name="id" value={u.id} />
                        <select name="occurrenceId" aria-label="Class it was taught in" className="h-9 rounded-lg border border-line bg-surface px-2 text-xs">
                          <option value="">No class link</option>
                          {classes.map((c) => (
                            <option key={c.id} value={c.id}>
                              {fmtDate(c.date, "en")} {hm(c.startMin)} {c.subject}
                            </option>
                          ))}
                        </select>
                        <Button type="submit" size="sm">
                          Mark covered
                        </Button>
                      </form>
                    )}
                    <form action={retargetUnitAction} className="flex items-center gap-1">
                      <input type="hidden" name="batchId" value={id} />
                      <input type="hidden" name="id" value={u.id} />
                      <input name="targetDate" type="date" defaultValue={u.targetDate} aria-label={`New target date for ${u.title}`} className="h-9 rounded-lg border border-line bg-surface px-2 text-xs" />
                      <Button type="submit" variant="ghost" size="sm">
                        Move
                      </Button>
                    </form>
                    <form action={removeUnitAction}>
                      <input type="hidden" name="batchId" value={id} />
                      <input type="hidden" name="id" value={u.id} />
                      <Button type="submit" variant="ghost" size="sm" aria-label={`Remove ${u.title}`}>
                        Remove
                      </Button>
                    </form>
                  </div>
                ))}
              </Card>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
