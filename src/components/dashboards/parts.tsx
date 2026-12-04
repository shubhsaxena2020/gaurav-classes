import Link from "@/components/ui/link";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { Badge, Card } from "@/components/ui";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatHm } from "@/server/timetable";
import type { ClassRow } from "@/server/dashboards";

/** Compact rupees for tiles and charts: 1,23,456 paise-free as "1.2L", 4.5Cr; small amounts in full. */
export function inrCompact(paise: number): string {
  const r = Math.round(paise / 100);
  const a = Math.abs(r);
  const sign = r < 0 ? "-" : "";
  if (a >= 10_000_000) return `${sign}₹${(a / 10_000_000).toFixed(a >= 100_000_000 ? 0 : 1)}Cr`;
  if (a >= 100_000) return `${sign}₹${(a / 100_000).toFixed(a >= 1_000_000 ? 0 : 1)}L`;
  return `${sign}₹${a.toLocaleString("en-IN")}`;
}

/** A card with a title row, an optional "see all" link and a body. Cards in a `.stagger` grid rise in one after another. */
export function DashCard({ title, href, linkLabel = "See all", children, className, testId, flush }: { title: string; href?: string; linkLabel?: string; children: React.ReactNode; className?: string; testId?: string; flush?: boolean }) {
  return (
    <Card className={cn("flex min-w-0 flex-col", className)} data-testid={testId}>
      <div className="flex items-center justify-between gap-3 px-5 pt-4">
        <h2 className="font-[family-name:var(--font-display)] text-base font-bold">{title}</h2>
        {href && (
          <Link href={href} prefetch={false} className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs font-bold text-brand hover:bg-brand-tint">
            {linkLabel} <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        )}
      </div>
      <div className={cn("min-w-0 flex-1", flush ? "pt-3" : "px-5 pb-5 pt-3")}>{children}</div>
    </Card>
  );
}

/** A friendly empty state inside a card, with the one next step that would fill it. */
export function SoftEmpty({ text, action }: { text: string; action?: { href: string; label: string } }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-xl border border-dashed border-line px-4 py-5 text-sm text-muted">
      <p className="flex items-center gap-2">
        <CheckCircle2 className="size-4 shrink-0 text-ok" aria-hidden />
        {text}
      </p>
      {action && (
        <Link href={action.href} prefetch={false} className="font-bold text-brand hover:underline">
          {action.label}
        </Link>
      )}
    </div>
  );
}

export const TilesSkeleton = ({ n = 4, label = "Loading key numbers" }: { n?: number; label?: string }) => (
  <div role="status" aria-label={label} className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-5" style={{ ["--tiles" as string]: n }}>
    {Array.from({ length: n }, (_, i) => (
      <div key={i} className="rounded-2xl border border-line bg-surface p-4 shadow-card">
        <Skeleton className="h-8 w-8" />
        <Skeleton className="mt-3 h-7 w-24" />
        <Skeleton className="mt-2 h-3 w-32" />
      </div>
    ))}
  </div>
);

export const CardSkeleton = ({ rows = 4, label = "Loading", className }: { rows?: number; label?: string; className?: string }) => (
  <div role="status" aria-label={label} className={cn("rounded-2xl border border-line bg-surface p-5 shadow-card", className)}>
    <Skeleton className="h-5 w-40" />
    <div className="mt-4 space-y-3">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-10" />
      ))}
    </div>
  </div>
);

const STATUS: Record<string, { text: string; tone: "bad" | "warn" | "brand" }> = { cancelled: { text: "Cancelled", tone: "bad" }, rescheduled: { text: "Moved", tone: "warn" }, extra: { text: "Extra class", tone: "brand" } };

/** One class in a day list: time, what, where, with its state. `action` is the optional button (mark attendance). */
export function ClassItem({ c, action, showBranch }: { c: ClassRow; action?: React.ReactNode; showBranch?: boolean }) {
  const off = c.status === "cancelled" || c.status === "rescheduled";
  const st = STATUS[c.status];
  return (
    <li className="flex items-center gap-3 px-5 py-3" data-testid="dash-class" data-status={c.status} data-marked={c.marked ? "1" : "0"}>
      <p className={cn("tabular w-[7.4rem] shrink-0 whitespace-nowrap text-sm font-bold", off ? "text-muted line-through" : "text-brand")}>
        {formatHm(c.startMin)}
        <span className="font-medium text-muted"> - </span>
        {formatHm(c.endMin)}
      </p>
      <div className="min-w-0 flex-1">
        <p className={cn("truncate text-sm font-semibold", off && "text-muted line-through")}>{c.subject || c.batchName}</p>
        <p className="truncate text-xs text-muted">
          {c.batchName}
          {showBranch ? ` · ${c.branchName}` : ""}
          {c.room ? ` · ${c.room}` : ""}
          {c.teacherName && !off ? ` · ${c.teacherName}` : ""}
        </p>
      </div>
      {st ? <Badge tone={st.tone}>{st.text}</Badge> : c.marked ? <Badge tone="ok">Marked</Badge> : action}
    </li>
  );
}
