import Link from "@/components/ui/link";
import { ChevronRight } from "lucide-react";
import { fmtDateTime, type Locale, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { StudentTestRow } from "@/server/tests";
import { Badge } from "@/components/ui";

type V = { t: Translate; locale: Locale };

export function Bar({ percent, tone = "brand", label }: { percent: number; tone?: "brand" | "ok" | "bad" | "warn"; label: string }) {
  const color = { brand: "bg-brand", ok: "bg-ok", bad: "bg-bad", warn: "bg-warn" }[tone];
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100} className="h-2 w-full overflow-hidden rounded-full bg-line">
      <div className={cn("h-full rounded-full", color)} style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
    </div>
  );
}

const STATE_TONE = { upcoming: "neutral", open: "brand", in_progress: "warn", submitted: "ok", missed: "bad", results: "ok" } as const;

export function TestCard({ test, href, t, locale }: { test: StudentTestRow; href: string } & V) {
  const when =
    test.state === "upcoming" ? t("tests.opensOn", { date: fmtDateTime(test.startsAt, locale) }) : test.state === "open" || test.state === "in_progress" || new Date(test.endsAt) > new Date() ? t("tests.openUntil", { date: fmtDateTime(test.endsAt, locale) }) : t("tests.closedOn", { date: fmtDateTime(test.endsAt, locale) });
  return (
    <Link href={href} prefetch={false} className="block rounded-2xl border border-line bg-surface p-4 shadow-card hover:border-brand/40" data-testid="test-card">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="break-words font-bold">{test.title}</p>
          <p className="mt-0.5 truncate text-xs text-muted">{test.batchName}</p>
        </div>
        <Badge tone={STATE_TONE[test.state]} className="shrink-0">
          {t(`tests.state.${test.state}` as "tests.state.open")}
        </Badge>
      </div>
      <p className="mt-2 text-xs text-muted">
        {t("tests.questions", { n: test.questions })} &middot; {t("tests.minutes", { n: test.durationMin })}
      </p>
      <p className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-foreground/80">
        <span className="min-w-0 flex-1">{when}</span>
        <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
      </p>
    </Link>
  );
}

