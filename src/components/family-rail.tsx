import Link from "@/components/ui/link";
import { BarChart3, Bell, CalendarDays, ClipboardCheck, ClipboardList, FolderOpen, GraduationCap, Home, IndianRupee, Megaphone, NotebookPen, Phone, PlayCircle, Receipt, TrendingUp, Trophy, Video, ShoppingBag, Package, Ellipsis, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export const FAMILY_ICONS: Record<string, LucideIcon> = { timetable: CalendarDays, classes: Video, store: ShoppingBag, orders: Package, home: Home, learn: PlayCircle, tests: GraduationCap, fees: IndianRupee, attendance: ClipboardCheck, results: BarChart3, notes: NotebookPen, requests: ClipboardList, inbox: Bell, notices: Megaphone, calendar: CalendarDays, homework: ClipboardList, progress: TrendingUp, statement: Receipt, contacts: Phone, wins: Trophy, documents: FolderOpen };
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
  { href: "/shop", label: "Store", icon: "store" },
  { href: "/shop/orders", label: "My orders", icon: "orders" },
];

/** Native disclosure works on the zero-JavaScript home as well. */
export function FamilyMore({ items }: { items: RailItem[] }) {
  return <li className="min-w-0 flex-1">
    <details>
      <summary className="flex h-16 cursor-pointer list-none flex-col items-center justify-center gap-0.5 text-[11px] font-bold text-muted">
        <Ellipsis className="h-7 w-5" aria-hidden />More
      </summary>
      <div className="absolute inset-x-0 bottom-full grid max-h-[70dvh] grid-cols-2 gap-1 overflow-y-auto rounded-t-2xl border border-line bg-surface p-3 shadow-pop">
        {items.map(item => {
          const Icon = FAMILY_ICONS[item.icon];
          return <a key={item.href} href={item.href} className="flex min-h-11 items-center gap-2 rounded-xl px-2 text-sm font-semibold hover:bg-brand-tint"><Icon className="size-4" aria-hidden />{item.label}</a>;
        })}
      </div>
    </details>
  </li>;
}

/** The student and parent menu on a desktop screen: the same pages as the phone tab bar, plus the ones that live under "More" on a phone. Pure markup, no script. */
export function FamilyRail({ items, label, staticLinks }: { items: RailItem[]; label: string; staticLinks?: boolean }) {
  return (
    <aside className="no-print hidden border-r border-line bg-surface lg:block" data-testid="family-rail">
      <nav aria-label={label} className="sticky top-14 max-h-[calc(100dvh-3.5rem)] overflow-y-auto p-3">
        <ul className="space-y-1">
          {items.map((i) => {
            const Icon = FAMILY_ICONS[i.icon];
            const cls = cn("press flex min-h-9 items-center gap-3 rounded-xl px-3 text-sm font-semibold transition-colors", i.active ? "bg-brand-tint text-brand" : "text-muted hover:bg-surface-2 hover:text-foreground");
            const inner = (
              <>
                <Icon className="size-[18px] shrink-0" aria-hidden />
                <span className="truncate">{i.label}</span>
              </>
            );
            return (
              <li key={i.href}>
                {staticLinks || i.href === "/home" ? (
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
