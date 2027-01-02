import { cn } from "@/lib/utils";

/** Placeholder block shown inside a Suspense fallback while a slow section loads. Purely visual: hidden from screen readers. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("skeleton h-4 w-full", className)} />;
}

/** A ready-made fallback: a heading line and `rows` table-ish rows. */
export function SkeletonPanel({ rows = 4, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="rounded-2xl border border-line bg-surface p-5 shadow-card">
      <Skeleton className="h-5 w-40" />
      <div className="mt-5 space-y-3">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-10" />
        ))}
      </div>
    </div>
  );
}

/**
 * Whole-page loading state for `loading.tsx`: a title row, optional stat tiles, optional chart panels and a list.
 * It is the first thing painted when a sidebar link is clicked, so the click always gets visible feedback.
 */
export function PageSkeleton({ stats = 0, charts = 0, rows = 6, cards = 0, narrow, week, conversation, label = "Loading page" }: {
  stats?: number; charts?: number; rows?: number; cards?: number; narrow?: boolean; week?: boolean; conversation?: boolean; label?: string;
}) {
  return (
    <div role="status" aria-label={label} aria-busy="true" data-testid="page-skeleton" className={cn("min-h-[75vh]", narrow && "mx-auto max-w-3xl")}>
      <div className="mb-5 space-y-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      {stats > 0 && (
        <div className={cn("mb-4 grid grid-cols-2 gap-3", stats === 3 ? "lg:grid-cols-3" : stats === 4 && "lg:grid-cols-4")}>
          {Array.from({ length: stats }, (_, i) => (
            <Skeleton key={i} className="h-20 rounded-xl" />
          ))}
        </div>
      )}
      {conversation && <Skeleton className="mb-4 h-[52vh] rounded-xl" />}
      {cards > 0 && <div className="grid gap-3 sm:grid-cols-2">
        {Array.from({ length: cards }, (_, i) => <Skeleton key={i} className="h-40 rounded-xl" />)}
      </div>}
      {week && <div className="grid gap-2 md:grid-cols-7">
        {Array.from({ length: 7 }, (_, i) => <Skeleton key={i} className="h-24 rounded-xl md:h-[60vh]" />)}
      </div>}
      {charts > 0 && (
        <div className="mb-4 grid gap-3 lg:grid-cols-2">
          {Array.from({ length: charts }, (_, i) => (
            <Skeleton key={i} className="h-56 rounded-xl" />
          ))}
        </div>
      )}
      <div className="space-y-2">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-12 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
