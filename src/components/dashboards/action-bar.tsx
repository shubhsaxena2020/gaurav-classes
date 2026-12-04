import Link from "@/components/ui/link";
import { buttonClass } from "@/components/ui/button-class";
import { can, type Permission } from "@/lib/permissions";
import type { Role } from "@/lib/permissions";
import { duesTotalOnce, unmarkedClasses } from "@/server/dashboards";
import { addDays } from "@/lib/money";
import { QuickLinks, inrCompact, type QuickLink } from "./parts";
import { getDb, prepareToday, type DashCtx } from "./context";

/** The top row of a dashboard: quiet outlined buttons on the left, ONE primary call to action on the right. The page's h1 is the top bar title, so it is screen-reader only here. */
export function ActionBar({ secondary, primary }: { secondary: { href: string; label: string }[]; primary: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2" data-testid="action-bar">
      <h1 className="sr-only">Dashboard</h1>
      <div className="flex flex-wrap items-center gap-2">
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

/** The primary button. With a `stake` it swaps its label on hover or keyboard focus to the concrete amount ("Collect ₹42,300"); the accessible name stays the plain label. */
export function PrimaryAction({ href, label, stake, testId = "primary-cta" }: { href: string; label: string; stake?: string; testId?: string }) {
  return (
    <Link href={href} prefetch={false} aria-label={label} title={stake} className={buttonClass("primary", "sm", "group min-w-28")} data-testid={testId}>
      <span className={stake ? "group-hover:hidden group-focus-visible:hidden" : undefined}>{label}</span>
      {stake && <span className="hidden group-hover:inline group-focus-visible:inline">{stake}</span>}
    </Link>
  );
}

/** "Collect fees", with the overdue amount shown on hover. Streams in after the rest of the page; until then the button works without the amount. */
export async function CollectFeesCta({ ctx }: { ctx: DashCtx }) {
  const dues = await duesTotalOnce(await getDb(), ctx.scope, ctx.today);
  return <PrimaryAction href="/fees/collect" label="Collect fees" stake={dues.overduePaise > 0 ? `Collect ${inrCompact(dues.overduePaise)} overdue` : undefined} />;
}

/** The teacher's version: "Mark attendance", with the number of finished classes still unmarked on hover. */
export async function MarkAttendanceCta({ ctx }: { ctx: DashCtx }) {
  const { scope, today, nowMin } = ctx;
  await prepareToday(ctx);
  const un = await unmarkedClasses(await getDb(), scope, { from: addDays(today, -7), to: today, today, nowMin, limit: 1 });
  return <PrimaryAction href="/attendance" label="Mark attendance" stake={un.total ? `Mark ${un.total} class${un.total === 1 ? "" : "es"}` : undefined} />;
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
  { perm: "content.manage", href: "/content", label: "Content" },
];

/** The compact quick-links strip for a role: only pages that role may open. */
export function RoleQuickLinks({ role }: { role: Role }) {
  const links: QuickLink[] = LINKS.filter((l) => can(role, l.perm)).slice(0, 7);
  return <QuickLinks links={links} />;
}
