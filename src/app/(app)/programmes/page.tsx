import type { Metadata } from "next";
import { X } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listProgrammes } from "@/server/academic";
import { removeSubjectAction, toggleProgrammeAction } from "@/actions/academic";
import { AddSubjectForm, ProgrammeForm } from "@/components/academic-forms";
import { ActionForm, Badge, Button, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Programmes" };
export const dynamic = "force-dynamic";

export default async function ProgrammesPage() {
  const user = await requirePath("/programmes");
  const manage = can(user.role, "programmes.manage");
  const programmes = await listProgrammes(await getDb(), scopeOf(user));
  return (
    <>
      <PageHeader title="Programmes and subjects" subtitle={manage ? "The course catalogue shared by every branch. Batches are created from these." : "The course catalogue shared by every branch. Only the super admin edits it."} />
      {manage && (
        <div className="mb-6">
          <ProgrammeForm />
        </div>
      )}
      {!programmes.length ? (
        <EmptyState title="No programmes yet" body="Add a programme such as Class 9-10 or Bank and SSC, then its subjects." />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {programmes.map((p) => (
            <Card key={p.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="text-base font-bold">{p.name}</h2>
                  {p.description && <p className="mt-0.5 text-sm text-muted">{p.description}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Badge tone={p.active ? "ok" : "neutral"}>{p.active ? "Active" : "Inactive"}</Badge>
                  {manage && (
                    <ActionForm action={toggleProgrammeAction} success="Programme updated">
                      <input type="hidden" name="id" value={p.id} />
                      <input type="hidden" name="active" value={p.active ? "0" : "1"} />
                      <Button type="submit" variant="ghost" size="sm">
                        {p.active ? "Deactivate" : "Activate"}
                      </Button>
                    </ActionForm>
                  )}
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                {p.subjects.map((s) => (
                  <span key={s.id} className="inline-flex items-center gap-1 rounded-lg bg-brand-tint py-1 pl-2.5 pr-1.5 text-xs font-semibold text-brand">
                    {s.name}
                    {manage && (
                      <ActionForm action={removeSubjectAction} success="Subject removed" className="inline-flex">
                        <input type="hidden" name="id" value={s.id} />
                        <button type="submit" aria-label={`Remove ${s.name}`} className="grid size-5 place-items-center rounded-md hover:bg-brand/10">
                          <X className="size-3" aria-hidden />
                        </button>
                      </ActionForm>
                    )}
                  </span>
                ))}
                {!p.subjects.length && <span className="text-xs text-muted">No subjects yet</span>}
              </div>
              {manage && <AddSubjectForm programmeId={p.id} />}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
