import { cn } from "@/lib/utils";

/** Logo mark: a red tile with a tick, the teacher's mark of a correct answer, beside the name. */
export function Brand({ tagline, onDark = false, compact = false, iconOnly = false }: { tagline: string; onDark?: boolean; compact?: boolean; iconOnly?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <div className="relative grid size-10 shrink-0 place-items-center rounded-xl bg-brand font-[family-name:var(--font-display)] text-xl font-bold text-brand-fg" aria-hidden>
        G
        <svg viewBox="0 0 16 16" className="absolute -bottom-1 -right-1 size-4 rounded-full bg-surface p-[3px] text-brand ring-1 ring-line" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8.5l3.2 3L13 4.5" />
        </svg>
      </div>
      {!iconOnly && (
        <div className={cn("leading-tight", compact && "hidden sm:block")}>
          <p className={cn("font-[family-name:var(--font-display)] text-base font-bold tracking-tight", "text-foreground")}>Gaurav Classes</p>
          {tagline && <p className={cn("text-[11px] font-medium", "text-muted")}>{tagline}</p>}
        </div>
      )}
    </div>
  );
}
