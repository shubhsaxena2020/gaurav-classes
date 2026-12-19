import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { listBranches } from "@/server/branches";
import { providerFromEnv } from "@/server/ai/provider";
import { listSwitches } from "@/server/ai/service";
import { ReminderPanel } from "@/components/comms-forms";
import { EmptyState, LinkButton, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Fee reminders" };
export const dynamic = "force-dynamic";

export default async function ReminderPage() {
  const user = await requirePath("/fees");
  const scope = scopeOf(user);
  const db = await getDb();
  const [branches, switches] = await Promise.all([listBranches(db, scope, { includeInactive: false }), listSwitches(db, scope)]);
  const on = (id: string) => !!switches.find((s) => s.branchId === id)?.features.fee_reminder;
  const anyOn = branches.some((b) => on(b.id));
  return (
    <>
      <PageHeader title="Fee reminders" subtitle="Polite English messages for students with a balance. You read each one and press its WhatsApp button yourself." actions={<LinkButton href="/fees/dues" variant="secondary">Dues list</LinkButton>} />
      {!branches.length ? (
        <EmptyState title="Centre not set up" />
      ) : (
        <>
          {!anyOn && (
            <p role="status" data-testid="ai-off-notice" className="mb-4 rounded-lg bg-warn-tint px-4 py-3 text-sm font-medium text-warn">
              AI helpers are switched off. The owner or a centre admin can turn on fee-reminder drafts under AI settings. The plain WhatsApp reminders on the Dues list still work.
            </p>
          )}
          <ReminderPanel defaultBranch={(branches.find((b) => on(b.id)) ?? branches[0]).id} providerName={providerFromEnv().name} />
        </>
      )}
    </>
  );
}
