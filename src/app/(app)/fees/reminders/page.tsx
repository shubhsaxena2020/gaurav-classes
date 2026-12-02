import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath, scopeOf, selectedBranchId } from "@/lib/auth";
import { listBranches } from "@/server/branches";
import { providerFromEnv } from "@/server/ai/provider";
import { listSwitches } from "@/server/ai/service";
import { narrow } from "@/server/scope";
import { ReminderPanel } from "@/components/comms-forms";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Fee reminders" };
export const dynamic = "force-dynamic";

export default async function ReminderPage() {
  const user = await requirePath("/fees");
  const scope = narrow(scopeOf(user), await selectedBranchId());
  const db = await getDb();
  const [branches, switches] = await Promise.all([listBranches(db, scope, { includeInactive: false }), listSwitches(db, scope)]);
  const on = (id: string) => !!switches.find((s) => s.branchId === id)?.features.fee_reminder;
  const anyOn = branches.some((b) => on(b.id));
  return (
    <>
      <PageHeader title="Fee reminders" subtitle="Polite Hindi or English messages for students with a balance. You read each one and press its WhatsApp button yourself." actions={<LinkButton href="/fees/dues" variant="secondary">Dues list</LinkButton>} />
      {!branches.length ? (
        <EmptyState title="No branches" />
      ) : (
        <>
          {!anyOn && (
            <p role="status" data-testid="ai-off-notice" className="mb-4 rounded-lg bg-warn-tint px-4 py-3 text-sm font-medium text-warn">
              AI helpers are switched off for {branches.length > 1 ? "these branches" : "this branch"}. The owner or a branch admin can turn on fee-reminder drafts under AI settings. The plain WhatsApp reminders on the Dues list still work.
            </p>
          )}
          <ReminderPanel branches={branches.map((b) => ({ id: b.id, name: b.name, aiOn: on(b.id) }))} defaultBranch={(branches.find((b) => on(b.id)) ?? branches[0]).id} providerName={providerFromEnv().name} />
        </>
      )}
    </>
  );
}
