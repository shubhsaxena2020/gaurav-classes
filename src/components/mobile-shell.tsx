"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, ClipboardCheck, GraduationCap, Home, IndianRupee, LogOut, PlayCircle, type LucideIcon } from "lucide-react";
import { logoutAction } from "@/actions/session";
import { Brand } from "@/components/brand";
import { LanguageToggle } from "@/components/language-toggle";
import { PHONE_FONT } from "@/lib/fonts";
import type { Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const ICONS: Record<string, LucideIcon> = { home: Home, learn: PlayCircle, tests: GraduationCap, fees: IndianRupee, attendance: ClipboardCheck, results: BarChart3 };
/** /home is a separate (JavaScript-free) page, so its tab is an ordinary link and the browser does a normal page load. */
function TabLink({ href, ...rest }: React.ComponentProps<"a">) {
  return href === "/home" ? <a href={href} {...rest} /> : <Link href={href ?? "#"} prefetch={false} {...rest} />;
}

export type Tab = { href: string; label: string; icon: keyof typeof ICONS; /** Pathname prefixes that keep this tab highlighted. */ match: string[] };

/**
 * Student and parent layout: a slim top bar and a thumb-reach bottom tab bar. Built for 360 px phones;
 * on a wide screen it stays a centred column.
 */
export function MobileShell({ tabs, user, locale, labels, children }: { tabs: Tab[]; user: { name: string }; locale: Locale; labels: { tagline: string; signOut: string; language: string; menu: string }; children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  const active = [...tabs].sort((a, b) => Math.max(...b.match.map((m) => m.length)) - Math.max(...a.match.map((m) => m.length))).find((t) => t.match.some((m) => (pathname === m || pathname.startsWith(m + "/"))));
  return (
    <div className="min-h-screen bg-background" style={{ fontFamily: PHONE_FONT }}>
      <header className="sticky top-0 z-30 border-b border-line bg-surface">
        <div className="mx-auto flex h-14 max-w-2xl items-center gap-2 px-4">
          <Link href="/home" prefetch={false} className="min-w-0 flex-1" aria-label={user.name}>
            <Brand tagline="" onDark={false} />
          </Link>
          <LanguageToggle locale={locale} label={labels.language} />
          <form action={logoutAction}>
            <button className="grid size-10 place-items-center rounded-xl border border-line bg-surface text-muted hover:text-bad" aria-label={labels.signOut} title={labels.signOut}>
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
            const on = active?.href === t.href;
            return (
              <li key={t.href} className="min-w-0 flex-1">
                <TabLink href={t.href} aria-current={on ? "page" : undefined} className={cn("flex h-16 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-bold", on ? "text-brand" : "text-muted hover:text-foreground")}>
                  <span className={cn("grid h-7 w-12 place-items-center rounded-full", on && "bg-brand-tint")}>
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <span className="max-w-full truncate">{t.label}</span>
                </TabLink>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
