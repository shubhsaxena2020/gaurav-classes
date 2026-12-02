import { cn } from "@/lib/utils";

export function Brand({ tagline, onDark = true, compact = false }: { tagline: string; onDark?: boolean; compact?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <div className="grid size-10 place-items-center rounded-xl bg-accent text-lg font-extrabold text-ink shadow-sm" aria-hidden>
        G
      </div>
      <div className={cn("leading-tight", compact && "hidden sm:block")}>
        <p className={cn("text-[15px] font-extrabold tracking-tight", onDark ? "text-white" : "text-foreground")}>Gaurav Classes</p>
        <p className={cn("text-[11px] font-medium", onDark ? "text-ink-soft" : "text-muted")}>{tagline}</p>
      </div>
    </div>
  );
}
