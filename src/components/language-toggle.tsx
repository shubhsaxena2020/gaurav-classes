"use client";

import { usePathname } from "next/navigation";
import { setLocaleAction } from "@/actions/session";
import type { Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Two-button language switch. It posts to a server action that saves the choice in a cookie, then reloads the same page. */
export function LanguageToggle({ locale, label, onDark = false }: { locale: Locale; label: string; onDark?: boolean }) {
  const pathname = usePathname() ?? "";
  return (
    <form action={setLocaleAction} className="inline-flex" aria-label={label}>
      <input type="hidden" name="back" value={pathname} />
      <div role="group" aria-label={label} className={cn("inline-flex h-10 overflow-hidden rounded-xl border text-sm font-bold", onDark ? "border-white/20" : "border-line bg-surface")}>
        {(["hi", "en"] as const).map((l) => (
          <button
            key={l}
            type="submit"
            name="lang"
            value={l}
            lang={l}
            aria-pressed={locale === l}
            className={cn("min-w-11 px-3 transition-colors", locale === l ? "bg-brand text-brand-fg" : onDark ? "text-ink-soft hover:bg-white/10" : "text-muted hover:bg-brand-tint")}
          >
            {l === "hi" ? "हिन्दी" : "EN"}
          </button>
        ))}
      </div>
    </form>
  );
}
