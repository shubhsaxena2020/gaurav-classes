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
    <PageHeader title="Daily brief" subtitle={formatDate(todayIST()) + " · " + families + " family reminders and " + (cards.length - families - privateDoubts) + " staff follow-ups." + (privateDoubts ? " Private study doubts · " + privateDoubts : "")}/>
    <div className="mb-4 text-sm text-muted">
      {cards.length ? <>Check each message before you <strong className="text-foreground">Confirm</strong> to send it to the listed inboxes. Drafts expire after 10 minutes.</> : "No outstanding drafts from today’s review."}
      {offline && <p className="mt-1 text-warn">These drafts are based on centre records. Automatic sorting is unavailable.</p>}
    </div>
    {!!cards.length && <Queue cards={cards}/>}
  </>;
}
