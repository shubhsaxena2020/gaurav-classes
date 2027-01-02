"use client";

import { PendingPage } from "@/components/ui/nav-pending";
import Link from "@/components/ui/link";
import { usePathname } from "next/navigation";
import { BarChart3, CalendarDays, ClipboardCheck, GraduationCap, Home, IndianRupee, PlayCircle, type LucideIcon } from "lucide-react";
import { Brand } from "@/components/brand";
import { FamilyMore, FamilyRail, type RailItem } from "@/components/family-rail";
import { useAppNotifications } from "@/components/shell/notification-bell";
import type { BellFeed } from "@/server/notifications";
import { ProfileMenu } from "@/components/shell/profile-menu";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = { timetable: CalendarDays, home: Home, learn: PlayCircle, tests: GraduationCap, fees: IndianRupee, attendance: ClipboardCheck, results: BarChart3 };
/** /home is a separate server-rendered page (Pages Router), so its tab is an ordinary link and the browser does a normal page load. */
function TabLink({ href, ...rest }: React.ComponentProps<"a">) {
  return href === "/home" ? <a href={href} {...rest} /> : <Link href={href ?? "#"} {...rest} />;
}

export type Tab = { href: string; label: string; icon: keyof typeof ICONS; /** Pathname prefixes that keep this tab highlighted. */ match: string[] };

/**
 * Student and parent layout: a slim top bar and a thumb-reach bottom tab bar. Built for 360 px phones;
 * on a wide screen it stays a centred column.
 */
export function MobileShell({ initial, tabs, rail, labels, user, children }: { initial: BellFeed; tabs: Tab[]; rail: RailItem[]; labels: { tagline: string; signOut: string; menu: string }; user: { name: string; roleLabel: string }; children: React.ReactNode }) {
  const { bell, bar } = useAppNotifications(initial);
  const pathname = usePathname() ?? "";
  const active = [...tabs].sort((a, b) => Math.max(...b.match.map((m) => m.length)) - Math.max(...a.match.map((m) => m.length))).find((t) => t.match.some((m) => pathname === m || pathname.startsWith(m + "/")));
  const railActive = [...rail].sort((a, b) => b.href.length - a.href.length).find((r) => pathname === r.href || pathname.startsWith(r.href + "/"))?.href;
  return (
    <div className="gc-app min-h-screen bg-background">
      <header className="no-print sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-4 lg:max-w-none lg:px-6">
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- /home is a separate Pages Router page: a full page load is intended */}
          <a href="/home" className="min-w-0 flex-1">
            <Brand tagline={labels.tagline} onDark={false} />
          </a>
          {bell}
          <ProfileMenu name={user.name} roleLabel={user.roleLabel} />
        </div>
      </header>
      {bar}
      <div className="lg:grid lg:grid-cols-[14.5rem_minmax(0,1fr)] print:block">
        <FamilyRail items={rail.map((r) => ({ ...r, active: r.href === railActive }))} label={labels.menu} />
        <main id="main" className={cn("mx-auto w-full min-w-0 max-w-2xl px-4 pb-28 pt-5 lg:px-8 lg:pb-12 lg:pt-8", pathname.startsWith("/classes/") || pathname === "/timetable" || pathname === "/calendar/week" ? "lg:max-w-[88rem]" : "lg:max-w-5xl")}>
          <PendingPage>{children}</PendingPage>
        </main>
      </div>
      <nav aria-label={labels.menu} className="no-print fixed inset-x-0 bottom-0 z-30 lg:hidden border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        <ul className="mx-auto flex max-w-2xl">
          {tabs.map((t) => {
            const Icon = ICONS[t.icon];
            const on = active?.href === t.href;
            return (
              <li key={t.href} className={cn("flex-1", t.icon === "attendance" || t.icon === "timetable" ? "min-w-[72px]" : "min-w-0")}>
                <TabLink href={t.href} aria-current={on ? "page" : undefined} className={cn("press flex h-16 flex-col items-center justify-center gap-0.5 text-xs font-bold", on ? "text-brand" : "text-muted hover:text-foreground")}>
                  <span className={cn("grid h-7 w-12 place-items-center rounded-full transition-colors", on && "bg-brand-tint")}>
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <span className="max-w-full text-center leading-tight">{t.label}</span>
                </TabLink>
              </li>
            );
          })}
          <FamilyMore items={rail.filter(item => !tabs.some(tab => item.href === tab.href))} />
        </ul>
      </nav>
    </div>
  );
}
