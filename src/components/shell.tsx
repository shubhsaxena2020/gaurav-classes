"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BookOpen, Building2, CalendarDays, ClipboardCheck, ClipboardList, Library, PlayCircle, GraduationCap, IndianRupee, Inbox, Layers, LayoutDashboard, LogOut, Menu, ScrollText, UserRound, Users, X, type LucideIcon } from "lucide-react";
import { logoutAction, setBranchAction } from "@/actions/session";
import { LanguageToggle } from "@/components/language-toggle";
import type { Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = { dashboard: LayoutDashboard, branches: Building2, staff: Users, audit: ScrollText, portal: GraduationCap, programmes: BookOpen, batches: Layers, students: UserRound, admissions: Inbox, fees: IndianRupee, attendance: ClipboardCheck, timetable: CalendarDays, content: Library, learn: PlayCircle, tests: ClipboardList };

export type NavItem = { href: string; label: string; icon: keyof typeof ICONS; section: string; badge?: number };

export function Brand({ tagline, onDark = true, compact = false }: { tagline: string; onDark?: boolean; compact?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <div className="grid size-10 place-items-center rounded-xl bg-accent text-lg font-extrabold text-ink shadow-sm" aria-hidden>
        G
      </div>
      <div className={cn("leading-tight", compact && "hidden sm:block")}>
        <p className={cn("text-[15px] font-extrabold tracking-tight", onDark ? "text-white" : "text-foreground")}>Gaurav Classes</p>
        <p className={cn("text-[11px] font-medium", onDark ? "text-ink-soft" : "text-muted")}>{tagline}</p>
      </div>
    </div>
  );
}

function NavList({ items, onNavigate }: { items: NavItem[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  const sections = [...new Set(items.map((i) => i.section))];
  return (
    <nav aria-label="Main" className="flex-1 space-y-6 overflow-y-auto px-3 py-2">
      {sections.map((sec) => (
        <div key={sec}>
          <p className="px-3 pb-2 text-[11px] font-bold uppercase tracking-[0.12em] text-ink-soft/70">{sec}</p>
          <ul className="space-y-1">
            {items
              .filter((i) => i.section === sec)
              .map((i) => {
                const Icon = ICONS[i.icon];
                const active = pathname === i.href || pathname.startsWith(i.href + "/");
                return (
                  <li key={i.href}>
                    <Link
                      href={i.href}
                      prefetch={false}
                      onClick={onNavigate}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors",
                        active ? "bg-white/10 text-white shadow-[inset_3px_0_0_0_var(--accent)]" : "text-ink-soft hover:bg-white/5 hover:text-white",
                      )}
                    >
                      <Icon className={cn("size-[18px]", active ? "text-accent" : "text-ink-soft group-hover:text-white")} aria-hidden />
                      {i.label}
                      {!!i.badge && <span className="ml-auto grid min-w-5 place-items-center rounded-full bg-accent px-1.5 text-[11px] font-extrabold text-ink">{i.badge}</span>}
                    </Link>
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function BranchSwitcher({ branches, selected, allLabel, label }: { branches: { id: string; name: string }[]; selected: string | null; allLabel: string; label: string }) {
  const pathname = usePathname();
  return (
    <form action={setBranchAction} className="flex items-center gap-2">
      <input type="hidden" name="back" value={pathname} />
      <label className="sr-only" htmlFor="branch-switcher">
        {label}
      </label>
      <div className="relative">
        <Building2 className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-brand" aria-hidden />
        <select
          id="branch-switcher"
          name="branch"
          defaultValue={selected ?? "all"}
          onChange={(e) => e.currentTarget.form?.requestSubmit()}
          className="h-10 max-w-[10.5rem] cursor-pointer appearance-none rounded-xl border border-line bg-surface pl-9 pr-8 text-sm font-semibold text-foreground shadow-sm hover:border-brand/40 focus:border-brand focus:outline-none focus:ring-4 focus:ring-brand/10 sm:max-w-none"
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

export function AppShell({
  items,
  user,
  branches,
  selected,
  showSwitcher,
  demo,
  locale,
  labels,
  children,
}: {
  items: NavItem[];
  user: { name: string; roleLabel: string };
  branches: { id: string; name: string }[];
  selected: string | null;
  showSwitcher: boolean;
  demo: boolean;
  locale: Locale;
  labels: { tagline: string; allBranches: string; signOut: string; language: string; openMenu: string; closeMenu: string; branch: string };
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const initials = user.name
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0])
    .join("")
    .toUpperCase();
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[17rem_1fr] print:block">
      {/* Desktop sidebar */}
      {/* The grid cell is dark for the full page height; the sticky aside inside keeps the menu in view while scrolling. */}
      <div className="no-print hidden bg-ink lg:block">
      <aside className="sticky top-0 flex h-screen flex-col">
        <div className="px-5 pb-5 pt-6">
          <Brand tagline={labels.tagline} />
        </div>
        <NavList items={items} />
        <div className="m-3 rounded-xl bg-white/5 p-3">
          <div className="flex items-center gap-3">
            <div className="grid size-9 place-items-center rounded-full bg-brand text-xs font-bold text-white">{initials}</div>
            <div className="min-w-0 leading-tight">
              <p className="truncate text-sm font-semibold text-white">{user.name}</p>
              <p className="text-xs text-ink-soft">{user.roleLabel}</p>
            </div>
          </div>
        </div>
      </aside>
      </div>

      {/* Mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
          <button className="absolute inset-0 bg-ink/60" aria-label={labels.closeMenu} onClick={() => setOpen(false)} />
          <aside className="relative flex h-full w-72 max-w-[85vw] flex-col bg-ink shadow-2xl">
            <div className="flex items-center justify-between px-5 pb-4 pt-5">
              <Brand tagline={labels.tagline} />
              <button className="grid size-9 place-items-center rounded-lg text-ink-soft hover:bg-white/10" aria-label={labels.closeMenu} onClick={() => setOpen(false)}>
                <X className="size-5" />
              </button>
            </div>
            <NavList items={items} onNavigate={() => setOpen(false)} />
            <div className="p-4">
              <LanguageToggle locale={locale} label={labels.language} onDark />
            </div>
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-col">
        <header className="no-print sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line bg-background/85 px-4 backdrop-blur sm:px-6 lg:px-8">
          <button className="grid size-10 place-items-center rounded-xl border border-line bg-surface text-foreground lg:hidden" aria-label={labels.openMenu} onClick={() => setOpen(true)}>
            <Menu className="size-5" />
          </button>
          <div className="lg:hidden">
            <Brand tagline="" onDark={false} compact />
          </div>
          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            {demo && <span className="hidden rounded-full bg-accent-tint px-3 py-1 text-xs font-bold text-warn ring-1 ring-inset ring-accent/40 sm:inline">DEMO DATA</span>}
            <div className="hidden sm:block">
              <LanguageToggle locale={locale} label={labels.language} />
            </div>
            {showSwitcher && <BranchSwitcher branches={branches} selected={selected} allLabel={labels.allBranches} label={labels.branch} />}
            <form action={logoutAction}>
              <button className="inline-flex h-10 items-center gap-2 rounded-xl border border-line bg-surface px-3 text-sm font-semibold text-muted hover:text-bad" aria-label={labels.signOut}>
                <LogOut className="size-4" aria-hidden />
                <span className="hidden sm:inline">{labels.signOut}</span>
              </button>
            </form>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </div>
  );
}
