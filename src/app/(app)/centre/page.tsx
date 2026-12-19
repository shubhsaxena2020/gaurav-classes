import type { Metadata } from "next";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { listBranches } from "@/server/branches";
import { CentreForm } from "@/components/forms";
import { Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "Centre" };
export const dynamic = "force-dynamic";

/** The one centre: contact details, receipt numbering and the UPI address on receipts. The owner edits; admins read. */
export default async function CentrePage() {
  const user = await requirePath("/centre");
  const [centre] = await listBranches(await getDb(), scopeOf(user));
  if (!centre) return <EmptyState title="Centre not set up" body="Ask the system administrator." />;
  const manage = can(user.role, "branches.manage");
  return (
    <>
      <PageHeader title="Centre" subtitle={manage ? "Contact details, receipt numbering and the UPI address shown on receipts." : "The centre's details. Ask the owner to change them."} />
      {manage ? (
        <CentreForm branch={centre} />
      ) : (
        <Card className="max-w-2xl p-6">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            {[["Name", centre.name], ["Address", centre.address], ["Phone", centre.phone], ["Receipt prefix", centre.receiptPrefix], ["UPI ID", centre.upiVpa]].map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs font-semibold text-muted">{k}</dt>
                <dd className="font-semibold">{v || "-"}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}
    </>
  );
}
