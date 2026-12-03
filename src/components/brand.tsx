import { cn } from "@/lib/utils";

/** Logo mark: a marigold tile with a tick, the teacher's mark of a correct answer, beside the name. */
export function Brand({ tagline, onDark = true, compact = false, iconOnly = false }: { tagline: string; onDark?: boolean; compact?: boolean; iconOnly?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <div className="relative grid size-10 shrink-0 place-items-center rounded-xl bg-accent font-[family-name:var(--font-display)] text-xl font-bold text-ink shadow-sm" aria-hidden>
        G
        <svg viewBox="0 0 16 16" className="absolute -bottom-1 -right-1 size-4 rounded-full bg-brand p-[3px] text-brand-fg" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8.5l3.2 3L13 4.5" />
        </svg>
      </div>
      {!iconOnly && (
        <div className={cn("leading-tight", compact && "hidden sm:block")}>
          <p className={cn("font-[family-name:var(--font-display)] text-base font-bold tracking-tight", onDark ? "text-white" : "text-foreground")}>Gaurav Classes</p>
          {tagline && <p className={cn("text-[11px] font-medium", onDark ? "text-ink-soft" : "text-muted")}>{tagline}</p>}
        </div>
      )}
    </div>
  );
}
