import Link from "@/components/ui/link";
import { buttonClass } from "@/components/ui/button-class";
import { can, type Permission } from "@/lib/permissions";
import type { Role } from "@/lib/permissions";
import { duesTotalOnce, unmarkedClasses } from "@/server/dashboards";
import { addDays, formatDate, formatINR, todayIST } from "@/lib/money";
import { QuickLinks, type QuickLink } from "./parts";
import { getDb, prepareToday, type DashCtx } from "./context";

/** The top row of a dashboard: quiet outlined buttons on the left, ONE primary call to action on the right. The page's h1 is the top bar title, so it is screen-reader only here. */
export function ActionBar({ secondary, primary }: { secondary: { href: string; label: string }[]; primary: React.ReactNode }) {
  return (
    <div className="mb-4 grid grid-cols-[1fr_auto] items-center gap-3 sm:flex sm:flex-wrap" data-testid="action-bar">
      <h1 className="sr-only">Dashboard</h1>
      <time className="mr-auto font-display text-xl font-bold">{formatDate(todayIST())}</time>
      <div className="col-span-2 row-start-2 flex flex-wrap items-center gap-2">
        {secondary.map((a) => (
          <Link key={a.href} href={a.href} prefetch={false} className={buttonClass("secondary", "sm")}>
            {a.label}
          </Link>
        ))}
      </div>
      {primary}
    </div>
  );
}

/** The primary button. A `stake` (just the suffix, e.g. "₹42,300 overdue") is part of the accessible name ("Collect fees · ₹42,300 overdue"), shown beside the label on hover or keyboard focus on desktop, and as a small caption under the button on phones. */
export function PrimaryAction({ href, label, stake, testId = "primary-cta" }: { href: string; label: string; stake?: string; testId?: string }) {
  return (
    <div className="flex flex-col items-end gap-1 max-lg:items-stretch">
      <Link href={href} prefetch={false} className={buttonClass("primary", "md", "group min-w-28")} data-testid={testId}>
        <span>{label}</span>
        {stake && (
          <span data-testid="primary-cta-stake" className="sr-only whitespace-pre lg:group-hover:not-sr-only lg:group-focus-visible:not-sr-only">
            {" · "}
            {stake}
          </span>
        )}
      </Link>
      {stake && (
        <span aria-hidden data-testid="primary-cta-caption" className="text-center text-xs text-muted lg:hidden">
          {stake}
        </span>
      )}
    </div>
  );
}

/** "Collect fees", with the overdue amount shown on hover. Streams in after the rest of the page; until then the button works without the amount. */
export async function CollectFeesCta({ ctx }: { ctx: DashCtx }) {
  const dues = await duesTotalOnce(await getDb(), ctx.scope, ctx.today);
  return <PrimaryAction href="/fees/collect" label="Collect fees" stake={dues.overduePaise > 0 ? `${formatINR(dues.overduePaise)} overdue` : undefined} />;
}

/** The teacher's version: "Mark attendance", with the number of finished classes still unmarked on hover. */
export async function MarkAttendanceCta({ ctx }: { ctx: DashCtx }) {
  const { scope, today, nowMin } = ctx;
  await prepareToday(ctx);
  const un = await unmarkedClasses(await getDb(), scope, { from: addDays(today, -7), to: today, today, nowMin, limit: 1 });
  return <PrimaryAction href="/attendance" label="Mark attendance" stake={un.total ? `${un.total} class${un.total === 1 ? "" : "es"} unmarked` : undefined} />;
}

const LINKS: { perm: Permission; href: string; label: string }[] = [
  { perm: "students.view", href: "/students", label: "Students" },
  { perm: "batches.view", href: "/batches", label: "Batches" },
  { perm: "attendance.mark", href: "/attendance", label: "Attendance" },
  { perm: "timetable.view", href: "/timetable", label: "Timetable" },
  { perm: "fees.view", href: "/fees", label: "Fees" },
  { perm: "reports.view", href: "/reports", label: "Reports" },
  { perm: "tests.manage", href: "/tests", label: "Tests" },
  { perm: "homework.view", href: "/homework", label: "Homework" },
  { perm: "content.manage", href: "/content", label: "Study material" },
];

/** The compact quick-links strip for a role: only pages that role may open. */
export function RoleQuickLinks({ role }: { role: Role }) {
  const links: QuickLink[] = LINKS.filter((l) => can(role, l.perm)).slice(0, 7);
  return <QuickLinks links={links} />;
}
