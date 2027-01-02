import { PendingPage } from "@/components/ui/nav-pending";
import { NavProgress } from "@/components/ui/nav-progress";
import Link from "@/components/ui/link";
import { BarChart3, CalendarDays, ClipboardCheck, GraduationCap, Home, IndianRupee, LogOut, Moon, PlayCircle, Sun, type LucideIcon } from "lucide-react";
import { Brand } from "@/components/brand";
import { FamilyMore, FamilyRail, type RailItem } from "@/components/family-rail";
import { cn } from "@/lib/utils";

import { useCallback } from "react";
import { useRouter } from "next/router";
import { useNotifications } from "@/components/shell/notification-bell";
import { Toaster } from "@/components/ui/toast";
import type { BellFeed } from "@/server/notifications";

const ICONS: Record<string, LucideIcon> = { timetable: CalendarDays, home: Home, learn: PlayCircle, tests: GraduationCap, fees: IndianRupee, attendance: ClipboardCheck, results: BarChart3 };
export type StaticTab = { href: string; label: string; icon: keyof typeof ICONS; active?: boolean };

export function StaticShell({ initial, tabs, rail, labels, children }: { initial: BellFeed; tabs: StaticTab[]; /** Desktop menu: the tabs plus the pages that sit under "More" on a phone. */ rail: RailItem[]; labels: { tagline: string; signOut: string; menu: string }; children: React.ReactNode }) {
  const router = useRouter();
  const refresh = useCallback(() => { void router.replace(router.asPath, undefined, { scroll: false }); }, [router]);
  const { bell, bar } = useNotifications(initial, refresh);
  return (
    <div className="gc-app min-h-screen bg-background">
      <header className="no-print sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-4 lg:max-w-none lg:px-6">
          <Link href="/home" className="min-w-0 flex-1">
            <Brand tagline={labels.tagline} onDark={false} />
          </Link>
          <div className="[@media(scripting:none)]:hidden">{bell}</div>
          <noscript><a href="/inbox" className="text-sm font-bold text-brand">Inbox ({initial.unread})</a></noscript>
          {/* Both icons are in the HTML; CSS shows the one for the theme in effect, so no script is needed. The form posts the opposite choice. */}
          <form method="post" action="/api/session/theme" className="contents">
            <input type="hidden" name="back" value="/home" />
            <button name="theme" value="dark" className="grid size-10 place-items-center rounded-xl border border-line bg-surface text-muted dark-hide" aria-label="Switch to dark mode" title="Dark mode">
              <Moon className="size-4" aria-hidden />
            </button>
            <button name="theme" value="light" className="grid size-10 place-items-center rounded-xl border border-line bg-surface text-muted dark-only" aria-label="Switch to light mode" title="Light mode">
              <Sun className="size-4" aria-hidden />
            </button>
          </form>
          <form method="post" action="/api/session/logout">
            <button className="grid size-10 place-items-center rounded-xl border border-line bg-surface text-muted" aria-label={labels.signOut} title={labels.signOut}>
              <LogOut className="size-4" aria-hidden />
            </button>
          </form>
        </div>
      </header>
      <div className="[@media(scripting:none)]:hidden">{bar}</div>
      {initial.notice && <noscript>
        <a href="/inbox" className="block bg-warn-tint px-4 py-3 text-sm">
          <b>{initial.notice.important && "Important · "}{initial.notice.title}</b>
          <span className="block truncate">{initial.notice.body}</span>
          <span className="font-bold underline">Read in inbox</span>
        </a>
      </noscript>}
      <Toaster />
      <div className="lg:grid lg:grid-cols-[14.5rem_minmax(0,1fr)] print:block">
        <FamilyRail items={rail} label={labels.menu} staticLinks />
        <main id="main" className="mx-auto w-full min-w-0 max-w-2xl px-4 pb-28 pt-5 lg:max-w-6xl lg:px-8 lg:pb-12 lg:pt-8"><NavProgress /><PendingPage>{children}</PendingPage></main>
      </div>
      <nav aria-label={labels.menu} className="fixed inset-x-0 bottom-0 z-30 lg:hidden border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]">
        <ul className="mx-auto flex max-w-2xl">
          {tabs.map((t) => {
            const Icon = ICONS[t.icon];
            return (
              <li key={t.href} className={cn("flex-1", t.icon === "attendance" || t.icon === "timetable" ? "min-w-[72px]" : "min-w-0")}>
                <a href={t.href} aria-current={t.active ? "page" : undefined} className={cn("flex h-16 flex-col items-center justify-center gap-0.5 text-xs font-bold", t.active ? "text-brand" : "text-muted")}>
                  <span className={cn("grid h-7 w-12 place-items-center rounded-full", t.active && "bg-brand-tint")}>
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <span className="max-w-full text-center leading-tight">{t.label}</span>
                </a>
              </li>
            );
          })}
          <FamilyMore items={rail.filter(item => !tabs.some(tab => item.href === tab.href))} />
        </ul>
      </nav>
    </div>
  );
}
