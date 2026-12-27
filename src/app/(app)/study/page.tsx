import { requireFamily } from "@/lib/family";
import { scopeOf } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { ChildSwitcher } from "@/components/child-switcher";
import { Sheet, StudyChat } from "@/components/guided";
import { shelf } from "@/server/ai/agent/study";

export default async function StudyPage() {
  const { user, ctx, db, kids, t } = await requireFamily("/study");
  if (!ctx) return <p>No linked student found.</p>;
  const parent = user.role === "parent";
  const rows = await shelf(db, scopeOf(user), ctx);
  return <div className="mx-auto max-w-3xl">
    <ChildSwitcher kids={kids} selectedId={ctx.studentId} label={t("parent.child")}/>
    <PageHeader title={parent ? "Family assistant" : "Study assistant"} subtitle={ctx.name + " · " + (parent ? "Only released results are shown." : "Study help pauses during timed attempts.")}/>
    <StudyChat parent={parent} key={ctx.studentId}/>
    {!parent && <section className="mt-6 border-t border-line pt-5">
      <h2 className="mb-2 text-lg font-bold">Study shelf</h2>
      {!rows.length && <p className="text-sm text-muted">Confirm a study plan or practice set to save it here.</p>}
      {rows.map(r => <details key={r.id} className="mb-3 rounded-xl border border-line bg-surface p-4">
        <summary className="cursor-pointer font-bold">{r.title} · {r.lines[0].label}</summary>
        <Sheet preview={r}/>
      </details>)}
    </section>}
  </div>;
}
