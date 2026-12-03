import Link from "next/link";
import { BarChart3, Bell, ClipboardCheck, ClipboardList, GraduationCap, Home, IndianRupee, NotebookPen, PlayCircle, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export const FAMILY_ICONS: Record<string, LucideIcon> = { home: Home, learn: PlayCircle, tests: GraduationCap, fees: IndianRupee, attendance: ClipboardCheck, results: BarChart3, notes: NotebookPen, requests: ClipboardList, inbox: Bell };
export type RailItem = { href: string; label: string; icon: keyof typeof FAMILY_ICONS; active?: boolean };

/** The student and parent menu on a desktop screen: the same pages as the phone tab bar, plus the ones that live under "More" on a phone. Pure markup, no script. */
export function FamilyRail({ items, label }: { items: RailItem[]; label: string }) {
  return (
    <aside className="no-print hidden border-r border-line bg-surface lg:block" data-testid="family-rail">
      <nav aria-label={label} className="sticky top-14 p-3">
        <ul className="space-y-1">
          {items.map((i) => {
            const Icon = FAMILY_ICONS[i.icon];
            const cls = cn("press flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-semibold transition-colors", i.active ? "bg-brand-tint text-brand" : "text-muted hover:bg-surface-2 hover:text-foreground");
            const inner = (
              <>
                <Icon className="size-[18px] shrink-0" aria-hidden />
                <span className="truncate">{i.label}</span>
              </>
            );
            return (
              <li key={i.href}>
                {i.href === "/home" ? (
                  <a href={i.href} aria-current={i.active ? "page" : undefined} className={cls}>
                    {inner}
                  </a>
                ) : (
                  <Link href={i.href} prefetch={false} aria-current={i.active ? "page" : undefined} className={cls}>
                    {inner}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </nav>
    </aside>
  );
}
