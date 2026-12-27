import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Brand } from "@/components/brand";
import { EmptyState, LinkButton } from "@/components/ui";
import { getDb, isDemoMode } from "@/db";
import { getUser, scopeOf } from "@/lib/auth";
import { can, canAccessPath } from "@/lib/permissions";
import { areas } from "@/lib/plan-features";
import { listBranches } from "@/server/branches";
import { listPayments } from "@/server/fees";
import { loadPlan } from "@/server/plan";
import { vapidPublicKey } from "@/server/push";
import { Plan } from "./plan";
import "./plan.css";

// Outside the redirecting app layout so even a signed-out visitor gets a 404.
export default async function PlanPage() {
  const user = await getUser();
  if (!user || !can(user.role, "plan.manage")) notFound();
  const scope = scopeOf(user);
  const db = await getDb();
  const [centre] = await listBranches(db, scope);
  if (!centre) return <EmptyState title="No active centre" body="Set up the centre before recording answers." />;
  const [answers, [payment]] = await Promise.all([
    loadPlan(db, scope, centre.id), listPayments(db, scope, { branchId: centre.id, limit: 1 }),
  ]);
  const links: Record<string, string> = {};
  if (payment) {
    const student = "/students/" + payment.studentId;
    const ledger = "/fees/ledger/" + payment.enrolmentId;
    Object.assign(links, {
      "Batch enrolment": student, "Student logins": student, "Parent links": student,
      "Fee statements": "/statement/" + payment.studentId, "Progress history": "/progress/" + payment.studentId,
      "Fee receipts": "/receipts/" + payment.id, "Fee ledger": ledger, Refunds: ledger, Discounts: ledger,
    });
  }
  if (!vapidPublicKey()) links["Phone alerts"] = "/system";
  if (process.env.DEMO_PILOT === "1") {
    links["Teacher dashboard"] = links["Family home"] = links["Saved attempts"] = "/demo";
  }
  // Gate parallel work on its registered routes so this build has no dead store or live links.
  const rows = areas.map(area => ({ ...area, items: area.items.filter(f =>
    !f.href || ["/", "/register", "/offline.html"].includes(f.href) || canAccessPath(user.role, f.href.split("?")[0])
  ).map(f => ({ ...f, href: links[f.name] ?? f.href })) }));

  return <>
    <header className="no-print border-b border-line bg-surface [&_p.text-muted]:text-[12px]">
      <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-8">
        <Brand tagline="Kanpur" />
        <LinkButton href="/dashboard" variant="ghost" size="sm" className="text-[12px]"><ArrowLeft className="size-4" /> Dashboard</LinkButton>
      </div>
    </header>
    <main className="centre-plan print-sheet mx-auto max-w-6xl px-4 py-6 sm:px-8">
      <Plan initial={answers} centre={centre.id} user={user.id} rows={rows} demo={isDemoMode()} />
    </main>
  </>;
}
