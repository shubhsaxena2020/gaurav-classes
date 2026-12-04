"use client";

import { useRef, useState } from "react";
import Link from "@/components/ui/link";
import { usePathname, useRouter } from "next/navigation";
import { BookOpen, Building2, CalendarDays, ClipboardCheck, ClipboardList, Library, GraduationCap, IndianRupee, Inbox, Layers, LayoutDashboard, ScrollText, UserRound, Users, Activity, Megaphone, NotebookPen, ChartColumn, Sparkles, DatabaseBackup, Upload, PanelLeftClose, PanelLeftOpen, Search, Ellipsis, Settings, CircleHelp, ChevronRight, MessageSquareText, CheckCheck, BellRing, ListChecks, Phone, Trophy, FolderOpen, TrendingUp, type LucideIcon } from "lucide-react";
import { setBranchAction } from "@/actions/session";
import { Brand } from "@/components/brand";
import { Dialog } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/button";
import { CommandPalette, PaletteButton, openPalette, type PaletteAction } from "@/components/shell/command-palette";
import { NotificationBell, type BellItem } from "@/components/shell/notification-bell";
import { ProfileMenu } from "@/components/shell/profile-menu";
import { PendingPage } from "@/components/ui/nav-pending";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = {
  dashboard: LayoutDashboard, branches: Building2, staff: Users, audit: ScrollText, portal: GraduationCap, programmes: BookOpen, batches: Layers, students: UserRound, admissions: Inbox, fees: IndianRupee, attendance: ClipboardCheck, timetable: CalendarDays, content: Library, tests: ClipboardList, announcements: Megaphone, notes: NotebookPen, reports: ChartColumn, ai: Sparkles, backup: DatabaseBackup, system: Activity, imports: Upload, inbox: BellRing, approvals: CheckCheck, notifications: Megaphone, syllabus: ListChecks, feedback: MessageSquareText, calendar: CalendarDays, contacts: Phone, wins: Trophy, homework: ClipboardList, remarks: MessageSquareText, documents: FolderOpen, progress: TrendingUp,
};

const MORE = "More";
export type NavItem = { href: string; label: string; icon: keyof typeof ICONS; section: string; badge?: number };

const isActive = (pathname: string, href: string) => pathname === href || pathname.startsWith(href + "/");

/**
 * Sidebar links do not prefetch on load (that used to fire ~40 server renders per page view and queue real clicks behind them).
 * Instead a route is prefetched when the pointer rests on its link for 120 ms or the link takes keyboard focus: intent, one at a time.
 */
function useIntentPrefetch() {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const done = useRef(new Set<string>());
  const go = (href: string) => {
    if (done.current.has(href)) return;
    done.current.add(href);
    router.prefetch(href);
  };
  return {
    onPointerEnter: (href: string) => (e: React.PointerEvent) => {
      if (e.pointerType === "touch") return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => go(href), 120);
    },
    onPointerLeave: () => clearTimeout(timer.current),
    onFocus: (href: string) => () => go(href),
  };
}

const GROUPS = ["Overview", "Academics", "Money", "People"];

function NavLink({ i, rail, onNavigate, active, intent }: { i: NavItem; rail?: boolean; onNavigate?: () => void; active: boolean; intent: ReturnType<typeof useIntentPrefetch> }) {
  const Icon = ICONS[i.icon];
  return (
    <li>
      <Link
        href={i.href}
        onClick={onNavigate}
        onPointerEnter={intent.onPointerEnter(i.href)}
        onPointerLeave={intent.onPointerLeave}
        onFocus={intent.onFocus(i.href)}
        aria-current={active ? "page" : undefined}
        title={rail ? i.label : undefined}
        className={cn("press group relative flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-[13px] font-medium", active ? "bg-brand-tint font-semibold text-brand" : "text-foreground/80 hover:bg-surface-2 hover:text-foreground")}
      >
        <Icon className={cn("size-4 shrink-0", active ? "text-brand" : "text-muted")} aria-hidden />
        <span className={cn("truncate", rail && "sr-only")}>{i.label}</span>
        {!!i.badge && (rail ? <span aria-label={`${i.badge} waiting`} className="absolute right-2 top-1.5 size-2 rounded-full bg-brand" /> : <span className="ml-auto grid min-w-5 place-items-center rounded-full bg-brand px-1.5 text-[11px] font-semibold text-brand-fg">{i.badge}</span>)}
      </Link>
    </li>
  );
}

/** Grouped menu: small uppercase section labels, the everyday pages up front, rarely used ones folded under "More (n)" (open when you are on one of them). */
function NavList({ items, rail, onNavigate, moreOpen }: { items: NavItem[]; rail?: boolean; onNavigate?: () => void; moreOpen?: boolean }) {
  const pathname = usePathname() ?? "";
  const intent = useIntentPrefetch();
  const main = items.filter((i) => i.section !== MORE);
  const more = items.filter((i) => i.section === MORE);
  const sections = [...GROUPS.filter((g) => main.some((i) => i.section === g)), ...new Set(main.map((i) => i.section).filter((s) => !GROUPS.includes(s)))];
  // Only the most specific match is active ("/tests/generator" must not light up "Tests" as well).
  const currentHref = [...items].sort((a, b) => b.href.length - a.href.length).find((i) => isActive(pathname, i.href))?.href;
  const moreActive = more.some((i) => i.href === currentHref);
  return (
    <nav aria-label="Main" className="flex-1 space-y-3 overflow-y-auto overflow-x-hidden px-2.5 py-1">
      {sections.map((sec) => (
        <div key={sec}>
          <p className={cn("t-label px-3 pb-1", rail && "sr-only")}>{sec}</p>
          {rail && <div className="mx-3 mb-2 h-px bg-line" aria-hidden />}
          <ul className="space-y-0.5">
            {main.filter((i) => i.section === sec).map((i) => (
              <NavLink key={i.href} i={i} rail={rail} onNavigate={onNavigate} active={i.href === currentHref} intent={intent} />
            ))}
          </ul>
        </div>
      ))}
      {more.length > 0 && (
        <details open={moreOpen || moreActive || rail} className="group" data-testid="nav-more">
          <summary className={cn("t-label flex cursor-pointer list-none items-center gap-1 rounded-lg px-3 py-1.5 hover:bg-surface-2 [&::-webkit-details-marker]:hidden", rail && "sr-only")}>
            <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />
            More ({more.length})
          </summary>
          <ul className="mt-0.5 space-y-0.5">
            {more.map((i) => (
              <NavLink key={i.href} i={i} rail={rail} onNavigate={onNavigate} active={i.href === currentHref} intent={intent} />
            ))}
          </ul>
        </details>
      )}
    </nav>
  );
}

function BranchSwitcher({ branches, selected, allLabel, label }: { branches: { id: string; name: string }[]; selected: string | null; allLabel: string; label: string }) {
  const pathname = usePathname() ?? "";
  return (
    <form action={setBranchAction} className="flex items-center gap-2">
      <input type="hidden" name="back" value={pathname} />
      <label className="sr-only" htmlFor="branch-switcher">
        {label}
      </label>
      <div className="relative">
        <Building2 className="pointer-events-none absolute left-2.5 top-1/2 sm:left-3 size-4 -translate-y-1/2 text-brand" aria-hidden />
        <select
          id="branch-switcher"
          name="branch"
          defaultValue={selected ?? "all"}
          onChange={(e) => e.currentTarget.form?.requestSubmit()}
          className="h-10 max-w-[9.5rem] cursor-pointer appearance-none truncate rounded-xl border border-line bg-surface pl-8 pr-6 text-[13px] sm:pl-9 sm:pr-8 sm:text-sm font-semibold text-foreground hover:border-brand/40 focus:border-brand focus:outline-none focus:shadow-[var(--ring)] sm:max-w-none"
        >
          <option value="all">{allLabel}</option>
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </div>
    </form>
  );
}

export type PhoneTab = { href: string; label: string; icon: keyof typeof ICONS };

export function AppShell({
  items,
  tabs,
  user,
  branches,
  selected,
  showSwitcher,
  demo,
  canSearch,
  actions,
  bell,
  defaultRail,
  labels,
  children,
}: {
  items: NavItem[];
  tabs: PhoneTab[];
  user: { name: string; roleLabel: string };
  branches: { id: string; name: string }[];
  selected: string | null;
  showSwitcher: boolean;
  demo: boolean;
  canSearch: boolean;
  actions: PaletteAction[];
  bell: { items: BellItem[]; unread: number } | null;
  defaultRail: boolean;
  labels: { tagline: string; allBranches: string; signOut: string; openMenu: string; closeMenu: string; branch: string };
  children: React.ReactNode;
}) {
  const [more, setMore] = useState(false);
  const [rail, setRail] = useState(defaultRail);
  const pathname = usePathname() ?? "";
  const current = [...items].sort((a, b) => b.href.length - a.href.length).find((i) => isActive(pathname, i.href));
  const setRailAndRemember = (v: boolean) => {
    setRail(v);
    document.cookie = `gc_nav=${v ? "rail" : "full"}; path=/; max-age=31536000; samesite=lax`;
  };
  const badgeTotal = items.reduce((n, i) => n + (i.badge ?? 0), 0);
  return (
    <div className="min-h-screen transition-[grid-template-columns] duration-300 ease-[var(--ease-out)] lg:grid lg:grid-cols-[14rem_1fr] lg:data-[rail=true]:grid-cols-[4rem_1fr] print:block" data-rail={rail}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[90] focus:rounded-lg focus:bg-brand focus:px-4 focus:py-2 focus:font-bold focus:text-brand-fg">
        Skip to content
      </a>
      {/* Desktop sidebar: dark for the full page height; the sticky aside keeps the menu in view while the page scrolls. */}
      <div className="no-print hidden border-r border-line bg-surface lg:block">
        <aside className="sticky top-0 flex h-screen flex-col">
          <div className={cn("flex items-center px-3 pb-3 pt-3.5", rail ? "justify-center" : "justify-between")}>
            {rail ? <Brand tagline="" compact iconOnly /> : <Brand tagline={labels.tagline} />}
          </div>
          <NavList items={items} rail={rail} />
          <div className="space-y-0.5 border-t border-line p-2.5">
            <Link href="/account" aria-current={isActive(pathname, "/account") ? "page" : undefined} title={rail ? "Settings" : undefined} className={cn("press flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-[13px] font-medium hover:bg-surface-2", isActive(pathname, "/account") ? "bg-brand-tint font-semibold text-brand" : "text-foreground/80")} data-testid="nav-settings">
              <Settings className="size-4 shrink-0 text-muted" aria-hidden />
              <span className={cn(rail && "sr-only")}>Settings</span>
            </Link>
            <button type="button" onClick={openPalette} title={rail ? "Help" : undefined} className="press flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-[13px] font-medium text-foreground/80 hover:bg-surface-2" data-testid="nav-help">
              <CircleHelp className="size-4 shrink-0 text-muted" aria-hidden />
              <span className={cn(rail && "sr-only")}>Help and shortcuts</span>
            </button>
            <button type="button" onClick={() => setRailAndRemember(!rail)} aria-pressed={rail} aria-label={rail ? "Expand menu" : "Collapse menu"} title={rail ? "Expand menu" : "Collapse menu"} className="press flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-[13px] font-medium text-muted hover:bg-surface-2 hover:text-foreground" data-testid="rail-toggle">
              {rail ? <PanelLeftOpen className="size-4 shrink-0" aria-hidden /> : <PanelLeftClose className="size-4 shrink-0" aria-hidden />}
              <span className={cn(rail && "sr-only")}>Collapse menu</span>
            </button>
          </div>
        </aside>
      </div>

      {/* Phone "More": the full menu in a bottom sheet. */}
      <Dialog open={more} onClose={() => setMore(false)} title="All pages" side="bottom" className="lg:hidden">
        <div className="-mx-5 -mb-5 bg-surface px-2 pb-4 pt-2">
          <NavList items={items} onNavigate={() => setMore(false)} moreOpen />
        </div>
      </Dialog>

      <div className="flex min-w-0 flex-col">
        <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-line bg-background/90 px-3 backdrop-blur sm:gap-3 sm:px-6 lg:h-12 lg:px-6">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2 lg:hidden">
              <Brand tagline="" iconOnly onDark={false} />
              <p className="hidden truncate font-[family-name:var(--font-display)] text-base font-bold min-[480px]:block">{current?.label ?? "Gaurav Classes"}</p>
            </div>
            <p className="hidden truncate font-[family-name:var(--font-display)] text-lg font-bold lg:block" data-testid="topbar-title">
              {current?.label ?? "Gaurav Classes"}
            </p>
          </div>
          {demo && <span className="hidden rounded-full bg-warn-tint px-3 py-1 text-xs font-bold text-warn ring-1 ring-inset ring-warn/30 md:inline">Demo data</span>}
          <PaletteButton className="max-sm:hidden" />
          <IconButton label="Find anything" onClick={openPalette} className="sm:hidden" data-testid="palette-open-phone">
            <Search className="size-5" aria-hidden />
          </IconButton>
          {showSwitcher && <BranchSwitcher branches={branches} selected={selected} allLabel={labels.allBranches} label={labels.branch} />}
          {bell && <NotificationBell items={bell.items} unread={bell.unread} />}
          <ProfileMenu name={user.name} roleLabel={user.roleLabel} />
        </header>
        <main id="main" className="mx-auto w-full max-w-[88rem] flex-1 px-4 pb-28 pt-5 sm:px-6 lg:px-6 lg:pb-6 lg:pt-4">
          <PendingPage>{children}</PendingPage>
        </main>
      </div>

      <CommandPalette pages={items.map((i) => ({ href: i.href, label: i.label, section: i.section === MORE ? "More" : i.section }))} actions={actions} canSearch={canSearch} />

      {/* Phone tab bar: the four pages this role uses most, then "More" for everything else. */}
      <nav aria-label="Quick tabs" className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" data-testid="tabbar">
        <ul className="mx-auto flex max-w-xl">
          {tabs.map((t) => {
            const Icon = ICONS[t.icon];
            const on = isActive(pathname, t.href);
            return (
              <li key={t.href} className="min-w-0 flex-1">
                <Link href={t.href} aria-current={on ? "page" : undefined} className={cn("press flex h-16 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-bold", on ? "text-brand" : "text-muted")}>
                  <span className={cn("grid h-7 w-12 place-items-center rounded-full transition-colors", on && "bg-brand-tint")}>
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <span className="max-w-full truncate">{t.label}</span>
                </Link>
              </li>
            );
          })}
          <li className="min-w-0 flex-1">
            <button type="button" onClick={() => setMore(true)} aria-haspopup="dialog" className="press relative flex h-16 w-full flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-bold text-muted" data-testid="tab-more">
              <span className="relative grid h-7 w-12 place-items-center rounded-full">
                <Ellipsis className="size-5" aria-hidden />
                {badgeTotal > 0 && <span className="absolute right-2 top-0 size-2.5 rounded-full bg-brand" aria-hidden />}
              </span>
              More
            </button>
          </li>
        </ul>
      </nav>
    </div>
  );
}
