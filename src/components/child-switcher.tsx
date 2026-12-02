"use client";

import { usePathname } from "next/navigation";
import { setChildAction } from "@/actions/session";
import { cn } from "@/lib/utils";

/** Shown to a parent with more than one linked child. The choice is kept in a cookie and re-checked on the server every time. */
export function ChildSwitcher({ kids, selectedId, label }: { kids: { studentId: string; name: string }[]; selectedId: string | null; label: string }) {
  const pathname = usePathname() ?? "";
  if (kids.length < 2) return null;
  return (
    <form action={setChildAction} className="mb-4" aria-label={label}>
      <input type="hidden" name="back" value={pathname} />
      <div role="group" aria-label={label} className="flex flex-wrap gap-2">
        {kids.map((k) => (
          <button key={k.studentId} type="submit" name="child" value={k.studentId} aria-pressed={k.studentId === selectedId} className={cn("min-h-10 max-w-full truncate rounded-full border px-4 text-sm font-bold", k.studentId === selectedId ? "border-brand bg-brand text-brand-fg" : "border-line bg-surface text-muted hover:text-foreground")}>
            {k.name}
          </button>
        ))}
      </div>
    </form>
  );
}
