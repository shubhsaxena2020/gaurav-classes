import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { addUnitAction } from "@/actions/syllabus";
import { requirePath, scopeOf } from "@/lib/auth";
import { fmtDate } from "@/lib/i18n";
import { isUuid } from "@/server/access";
import { getPlan, linkableClasses } from "@/server/syllabus";
import { Bar } from "@/components/ui-parts";
import { SyllabusUnitRow } from "@/components/syllabus-unit-row";
import { ActionForm, Badge, Button, Card, EmptyState, Input, PageHeader } from "@/components/ui";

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
        <ActionForm action={addUnitAction} success="Unit added" className="grid gap-3 sm:grid-cols-4">
          <input type="hidden" name="batchId" value={id} />
          <Input name="subject" placeholder="Subject (e.g. Maths)" maxLength={80} aria-label="Subject" />
          <Input name="title" required minLength={2} maxLength={160} placeholder="Unit (e.g. Quadratic equations)" aria-label="Unit" className="sm:col-span-2" />
          <Input name="targetDate" type="date" required aria-label="Target date" />
          <Button type="submit" className="sm:col-span-4 sm:w-fit">
            Add unit
          </Button>
        </ActionForm>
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
                  <SyllabusUnitRow
                    key={u.id}
                    batchId={id}
                    unit={{ id: u.id, title: u.title, targetDate: u.targetDate, targetLabel: fmtDate(u.targetDate, "en"), covered: u.covered, coveredNote: u.covered && u.coveredAt ? `covered ${fmtDate(u.coveredAt.toISOString().slice(0, 10), "en")} by ${u.coveredByName}` : "", overdue: u.overdue }}
                    classes={classes.map((c) => ({ id: c.id, label: `${fmtDate(c.date, "en")} ${hm(c.startMin)} ${c.subject}` }))}
                  />
                ))}
              </Card>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
