import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDate, todayIST } from "@/lib/money";
import { PageHeader } from "@/components/ui";
import { Queue } from "@/components/guided";
import { ownerQueue } from "@/server/ai/agent/brief";
import { enabledBranchIds } from "@/server/ai/agent/call";
import { agentDisabled } from "@/server/ai/agent/llm";

export default async function BriefPage() {
  const scope = scopeOf(await requirePath("/brief"));
  const db = await getDb();
  const [branchId] = await enabledBranchIds(db, scope, "assistant");
  if (!branchId || agentDisabled()) return <p>The assistant is switched off. Check AI settings.</p>;
  const { cards, offline } = await ownerQueue({ db, scope, ip: "" }, branchId);
  const privateDoubts = cards.filter(c => c.tool === "answer_doubt").length;
  const families = cards.filter(c => ["Fees", "Attendance"].includes(c.preview.lines[0].label)).length;
  return <>
    <PageHeader title="Daily brief" subtitle={formatDate(todayIST()) + " · " + families + " family reminders and " + (cards.length - families - privateDoubts) + " staff follow-ups awaiting review." + (privateDoubts ? " Private study doubts · " + privateDoubts : "")}/>
    <div className="mb-5 rounded-xl border border-line bg-surface p-4 text-sm">
      {cards.length ? <><strong>Start with {cards[0].preview.title}.</strong> Confirm sends the draft to the listed inboxes. Refresh after ten minutes for new confirmation cards.</> : "No outstanding drafts from today’s review."}
      {offline && <p className="mt-1 text-warn">AI ranking was unavailable. These drafts use the centre’s records.</p>}
    </div>
    {!!cards.length && <Queue cards={cards}/>}
  </>;
}
