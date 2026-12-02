import Link from "next/link";
import { BarChart3, ClipboardCheck, GraduationCap, Home, IndianRupee, LogOut, PlayCircle, type LucideIcon } from "lucide-react";
import { Brand } from "@/components/brand";
import { cn } from "@/lib/utils";

/**
 * The phone shell for pages that ship NO JavaScript (the student and parent home). It looks the same as MobileShell but is
 * plain markup: tabs are ordinary links and the language, child and sign-out controls are plain forms posting to
 * /api/session/*. Nothing here is interactive in the browser, so there is nothing to download, parse or hydrate.
 */
const ICONS: Record<string, LucideIcon> = { home: Home, learn: PlayCircle, tests: GraduationCap, fees: IndianRupee, attendance: ClipboardCheck, results: BarChart3 };
export type StaticTab = { href: string; label: string; icon: keyof typeof ICONS; active?: boolean };

export function StaticShell({ tabs, locale, back, labels, children }: { tabs: StaticTab[]; locale: "hi" | "en"; back: string; labels: { signOut: string; language: string; menu: string }; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-30 border-b border-line bg-surface">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-4">
          <Link href="/home" className="min-w-0 flex-1">
            <Brand tagline="" onDark={false} />
          </Link>
          <form method="post" action="/api/session/lang" className="inline-flex" aria-label={labels.language}>
            <input type="hidden" name="back" value={back} />
            <div role="group" aria-label={labels.language} className="inline-flex h-10 overflow-hidden rounded-xl border border-line bg-surface text-sm font-bold">
              {(["hi", "en"] as const).map((l) => (
                <button key={l} type="submit" name="lang" value={l} lang={l} aria-pressed={locale === l} className={cn("min-w-11 px-3", locale === l ? "bg-brand text-brand-fg" : "text-muted")}>
                  {l === "hi" ? "हिन्दी" : "EN"}
                </button>
              ))}
            </div>
          </form>
          <form method="post" action="/api/session/logout">
            <button className="grid size-10 place-items-center rounded-xl border border-line bg-surface text-muted" aria-label={labels.signOut} title={labels.signOut}>
              <LogOut className="size-4" aria-hidden />
            </button>
          </form>
        </div>
      </header>
      <main className="mx-auto w-full max-w-2xl px-4 pb-28 pt-5">{children}</main>
      <nav aria-label={labels.menu} className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]">
        <ul className="mx-auto flex max-w-2xl">
          {tabs.map((t) => {
            const Icon = ICONS[t.icon];
            return (
              <li key={t.href} className="min-w-0 flex-1">
                <a href={t.href} aria-current={t.active ? "page" : undefined} className={cn("flex h-16 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-bold", t.active ? "text-brand" : "text-muted")}>
                  <span className={cn("grid h-7 w-12 place-items-center rounded-full", t.active && "bg-brand-tint")}>
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <span className="max-w-full truncate">{t.label}</span>
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
