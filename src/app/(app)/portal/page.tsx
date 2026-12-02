import type { Metadata } from "next";
import { requirePath } from "@/lib/auth";
import { ROLE_LABEL } from "@/lib/permissions";
import { Card, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "My portal" };

export default async function PortalPage() {
  const user = await requirePath("/portal");
  return (
    <>
      <PageHeader title={`Welcome, ${user.name.split(" ")[0]}`} subtitle={`Signed in as ${ROLE_LABEL[user.role]}.`} />
      <Card className="max-w-xl p-6">
        <p className="text-sm font-semibold">Your classes, notes and tests will appear here.</p>
        <p className="mt-1 text-sm text-muted">The student and parent experience is being built. You are signed in and your account is ready.</p>
      </Card>
    </>
  );
}
