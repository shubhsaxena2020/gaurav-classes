import Link from "@/components/ui/link";
import { BarChart3, Bell, CalendarDays, ClipboardCheck, ClipboardList, FolderOpen, GraduationCap, Home, IndianRupee, Megaphone, NotebookPen, Phone, PlayCircle, Receipt, TrendingUp, Trophy, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export const FAMILY_ICONS: Record<string, LucideIcon> = { home: Home, learn: PlayCircle, tests: GraduationCap, fees: IndianRupee, attendance: ClipboardCheck, results: BarChart3, notes: NotebookPen, requests: ClipboardList, inbox: Bell, notices: Megaphone, calendar: CalendarDays, homework: ClipboardList, progress: TrendingUp, statement: Receipt, contacts: Phone, wins: Trophy, documents: FolderOpen };
export type RailItem = { href: string; label: string; icon: keyof typeof FAMILY_ICONS; active?: boolean };

/** R3 pages every student and parent can open from the menu (a student marks homework; a parent sees remarks on Progress). */
export const R3_FAMILY_LINKS: RailItem[] = [
  { href: "/notices", label: "Notices", icon: "notices" },
  { href: "/calendar", label: "Calendar", icon: "calendar" },
  { href: "/homework", label: "Homework", icon: "homework" },
  { href: "/progress", label: "Progress", icon: "progress" },
  { href: "/statement", label: "Fee statement", icon: "statement" },
  { href: "/documents", label: "Documents", icon: "documents" },
  { href: "/wins", label: "Wins", icon: "wins" },
  { href: "/contacts", label: "Contacts", icon: "contacts" },
  { href: "/shop", label: "Store", icon: "notes" },
  { href: "/shop/orders", label: "My orders", icon: "statement" },
];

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
