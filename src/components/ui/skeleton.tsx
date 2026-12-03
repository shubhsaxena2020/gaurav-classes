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
