"use client";

import Link from "@/components/ui/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/fees", label: "Overview", exact: true },
  { href: "/fees/collect", label: "Collect" },
  { href: "/fees/dues", label: "Dues" },
  { href: "/fees/reminders", label: "Reminders" },
  { href: "/fees/payments", label: "Payments" },
  { href: "/fees/plans", label: "Plans" },
  { href: "/fees/close", label: "Cash close" },
];

export function FeesNav() {
  const pathname = usePathname() ?? "";
  return (
    <nav aria-label="Fees sections" className="no-print mb-4 sm:mb-6">
      <ul className="flex flex-wrap gap-1 rounded-xl border border-line bg-surface p-1 shadow-card">
        {TABS.map((t) => {
          const active = t.exact ? pathname === t.href : pathname === t.href || pathname.startsWith(t.href + "/");
          return (
            <li key={t.href} className="max-sm:grow">
              <Link
                href={t.href}
                prefetch={false}
                aria-current={active ? "page" : undefined}
                className={cn("block rounded-lg px-2 py-2.5 text-center md:py-2 text-[13px] font-semibold transition-colors sm:px-4 sm:text-sm", active ? "bg-brand text-brand-fg shadow-sm" : "text-muted hover:bg-background hover:text-foreground")}
              >
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function PrintButton({ label = "Print or save as PDF" }: { label?: string }) {
  return (
    <button type="button" onClick={() => window.print()} className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-4 text-sm font-semibold hover:bg-background">
      {label}
    </button>
  );
}
