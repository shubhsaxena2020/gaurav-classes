import Link from "next/link";
import { CheckCircle2, ChevronRight, CircleX, MinusCircle } from "lucide-react";
import { fmtDate, fmtDateTime, fmtMonth, fmtWeekday, type Locale, type Translate } from "@/lib/i18n";
import { formatINR } from "@/lib/money";
import { cn } from "@/lib/utils";
import { fmtMarks } from "@/server/tests-core";
import { LOW_ATTENDANCE_PERCENT } from "@/server/attendance";
import type { FeeView } from "@/server/family";
import type { StudentTestRow, studentResult } from "@/server/tests";
import { Badge, Card, EmptyState } from "@/components/ui";

type V = { t: Translate; locale: Locale };

export function Bar({ percent, tone = "brand", label }: { percent: number; tone?: "brand" | "ok" | "bad" | "warn"; label: string }) {
  const color = { brand: "bg-brand", ok: "bg-ok", bad: "bg-bad", warn: "bg-warn" }[tone];
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100} className="h-2 w-full overflow-hidden rounded-full bg-line">
      <div className={cn("h-full rounded-full", color)} style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------------------------
export type AttendanceRow = { batchId: string; batchName: string; present: number; late: number; absent: number; percent: number | null };
export type RecentMark = { date: string; batchName: string; status: "present" | "absent" | "late" };

export function AttendanceView({ rows, recent, month, t, locale }: { rows: AttendanceRow[]; recent: RecentMark[]; month: string } & V) {
  const tone = { present: "ok", late: "warn", absent: "bad" } as const;
  return (
    <div className="space-y-4">
      <p className="text-sm font-semibold text-muted">
        {t("att.month")}: {fmtMonth(month, locale)}
      </p>
      {rows.length === 0 ? (
        <EmptyState title={t("att.noneMonth")} />
      ) : (
        rows.map((r) => {
          const low = r.percent !== null && r.percent < LOW_ATTENDANCE_PERCENT;
          return (
            <Card key={r.batchId} className="p-4" data-testid="attendance-card">
              <h2 className="break-words text-base font-bold">{r.batchName}</h2>
              <p className={cn("tabular mt-1 text-4xl font-extrabold", low ? "text-bad" : "text-ok")}>{r.percent === null ? "-" : `${r.percent}%`}</p>
              <div className="mt-2">
                <Bar percent={r.percent ?? 0} tone={low ? "bad" : "ok"} label={t("att.title")} />
              </div>
              <p className="mt-3 flex flex-wrap gap-2 text-xs font-semibold">
                <Badge tone="ok">
                  {t("att.present")} {r.present}
                </Badge>
                <Badge tone="warn">
                  {t("att.late")} {r.late}
                </Badge>
                <Badge tone="bad">
                  {t("att.absent")} {r.absent}
                </Badge>
              </p>
              <p className="mt-2 text-xs text-muted">{t("att.classes", { n: r.present + r.late + r.absent })}</p>
              {low && <p className="mt-2 rounded-lg bg-bad-tint px-3 py-2 text-sm font-semibold text-bad">{t("att.low")}</p>}
            </Card>
          );
        })
      )}
      <h2 className="pt-2 text-base font-bold">{t("att.recent")}</h2>
      {recent.length === 0 ? (
        <p className="text-sm text-muted">{t("att.none")}</p>
      ) : (
        <Card className="divide-y divide-line">
          {recent.map((m, i) => (
            <div key={`${m.date}-${i}`} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{fmtWeekday(m.date, locale)}</p>
                <p className="truncate text-xs text-muted">{m.batchName}</p>
              </div>
              <Badge tone={tone[m.status]}>{t(`att.${m.status}` as "att.present")}</Badge>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Fees
// ---------------------------------------------------------------------------------------------
export function FeesView({ fee, t, locale }: { fee: FeeView } & V) {
  if (!fee.ledgers.length) return <EmptyState title={t("fees.noBatch")} body={t("fees.none")} />;
  const instTone = { paid: "ok", partial: "warn", due: "neutral", overdue: "bad" } as const;
  const pct = fee.totalFeePaise ? (fee.paidPaise / fee.totalFeePaise) * 100 : 0;
  return (
    <div className="space-y-4">
      <Card className="p-4" data-testid="fee-summary">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase text-muted">{t("fees.total")}</p>
            <p className="tabular break-words text-lg font-extrabold">{formatINR(fee.totalFeePaise)}</p>
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase text-muted">{t("fees.paid")}</p>
            <p className="tabular break-words text-lg font-extrabold text-ok">{formatINR(fee.paidPaise)}</p>
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase text-muted">{t("fees.balance")}</p>
            <p className={cn("tabular break-words text-lg font-extrabold", fee.balancePaise > 0 ? "text-warn" : "text-ok")}>{formatINR(fee.balancePaise)}</p>
          </div>
        </div>
        <div className="mt-3">
          <Bar percent={pct} tone="ok" label={t("fees.paid")} />
        </div>
        {fee.balancePaise <= 0 && <p className="mt-3 text-center text-sm font-semibold text-ok">{t("fees.paidAll")}</p>}
      </Card>

      {fee.ledgers.map((l) => (
        <Card key={l.enrolmentId} className="overflow-hidden">
          <div className="border-b border-line bg-background/60 px-4 py-3">
            <h2 className="break-words text-base font-bold">{l.batchName}</h2>
            {l.discountPaise > 0 && <p className="text-xs text-muted">{t("fees.discount", { amount: formatINR(l.discountPaise) })}</p>}
          </div>
          <h3 className="px-4 pt-3 text-xs font-bold uppercase tracking-wide text-muted">{t("fees.instalments")}</h3>
          <ul className="divide-y divide-line">
            {l.instalments.map((i) => (
              <li key={i.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="tabular text-sm font-bold">{formatINR(i.amountPaise)}</p>
                  <p className="text-xs text-muted">{t("fees.dueOn", { date: fmtDate(i.dueOn, locale) })}</p>
                </div>
                <Badge tone={instTone[i.status]}>{t(`inst.${i.status}` as "inst.paid")}</Badge>
              </li>
            ))}
          </ul>
          <h3 className="border-t border-line px-4 pt-3 text-xs font-bold uppercase tracking-wide text-muted">{t("fees.payments")}</h3>
          {l.payments.length === 0 ? (
            <p className="px-4 pb-4 pt-1 text-sm text-muted">{t("fees.noPayments")}</p>
          ) : (
            <ul className="divide-y divide-line">
              {l.payments.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="tabular text-sm font-bold">{formatINR(p.amountPaise)}</p>
                    <p className="truncate text-xs text-muted">
                      {fmtDate(p.receivedOn, locale)} &middot; {t(`mode.${p.mode}` as "mode.cash")} &middot; {t("fees.receipt", { no: p.receiptLabel })}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ))}

      {fee.balancePaise > 0 && (
        <Card className="p-4">
          <h2 className="text-base font-bold">{t("fees.payHow")}</h2>
          <p className="mt-1 break-words text-sm text-muted">{fee.upi ? t("fees.payBody", { vpa: fee.upi.vpa, name: fee.upi.name }) : t("fees.payBodyNoUpi")}</p>
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Tests and results
// ---------------------------------------------------------------------------------------------
const STATE_TONE = { upcoming: "neutral", open: "brand", in_progress: "warn", submitted: "ok", missed: "bad", results: "ok" } as const;

export function TestCard({ test, href, t, locale }: { test: StudentTestRow; href: string } & V) {
  const when =
    test.state === "upcoming" ? t("tests.opensOn", { date: fmtDateTime(test.startsAt, locale) }) : test.state === "open" || test.state === "in_progress" ? t("tests.openUntil", { date: fmtDateTime(test.endsAt, locale) }) : t("tests.closedOn", { date: fmtDateTime(test.endsAt, locale) });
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

export type ResultSummary = { testId: string; title: string; batchName: string; endsAt: Date; score: number; max: number; rank: number; participants: number };

export function ResultsListView({ rows, base, t, locale }: { rows: ResultSummary[]; base: string } & V) {
  if (!rows.length) return <EmptyState title={t("results.none")} body={t("results.noneBody")} />;
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.testId}>
          <Link href={`${base}/${r.testId}`} prefetch={false} className="block rounded-2xl border border-line bg-surface p-4 shadow-card hover:border-brand/40" data-testid="result-card">
            <p className="break-words font-bold">{r.title}</p>
            <p className="truncate text-xs text-muted">
              {r.batchName} &middot; {fmtDateTime(r.endsAt, locale)}
            </p>
            <div className="mt-3 flex items-end justify-between gap-3">
              <p className="tabular text-2xl font-extrabold">
                {fmtMarks(r.score)}
                <span className="text-sm font-semibold text-muted"> / {fmtMarks(r.max)}</span>
              </p>
              <Badge tone="brand">{t("result.rankOf", { rank: r.rank, n: r.participants })}</Badge>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

type ResultData = NonNullable<Awaited<ReturnType<typeof studentResult>>>;

export function ResultView({ r, t }: { r: ResultData; t: Translate }) {
  const icon = { correct: CheckCircle2, wrong: CircleX, skipped: MinusCircle } as const;
  const tone = { correct: "text-ok", wrong: "text-bad", skipped: "text-muted" } as const;
  return (
    <div className="space-y-5">
      <Card className="p-4">
        <p className="text-xs font-bold uppercase tracking-wide text-muted">{t("result.score")}</p>
        <p className="tabular text-4xl font-extrabold" data-testid="result-score">
          {fmtMarks(r.score)}
          <span className="text-base font-semibold text-muted"> {t("result.outOf", { max: fmtMarks(r.max) })}</span>
        </p>
        <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div className="min-w-0 rounded-xl bg-brand-tint p-3">
            <p className="text-[11px] font-bold uppercase text-brand">{t("result.rank")}</p>
            <p className="tabular text-lg font-extrabold" data-testid="result-rank">
              {t("result.rankOf", { rank: r.rank, n: r.participants })}
            </p>
          </div>
          <div className="min-w-0 rounded-xl bg-background p-3">
            <p className="text-[11px] font-bold uppercase text-muted">{t("result.average")}</p>
            <p className="tabular text-lg font-extrabold">{fmtMarks(r.average)}</p>
          </div>
        </div>
        <p className="mt-3 flex flex-wrap gap-2">
          <Badge tone="ok">
            {t("result.correct")} {r.correct}
          </Badge>
          <Badge tone="bad">
            {t("result.wrong")} {r.wrong}
          </Badge>
          <Badge>
            {t("result.skipped")} {r.skipped}
          </Badge>
        </p>
      </Card>

      <section>
        <h2 className="text-base font-bold">{t("result.topics")}</h2>
        <p className="mb-2 text-xs text-muted">{t("result.topicHint")}</p>
        <Card className="divide-y divide-line">
          {r.topics.map((x) => (
            <div key={`${x.subject}-${x.chapter}`} className="px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <p className="min-w-0 flex-1 break-words text-sm font-semibold">
                  {x.chapter} <span className="text-xs font-normal text-muted">{x.subject}</span>
                </p>
                <p className="tabular shrink-0 text-sm font-bold">{x.percent}%</p>
              </div>
              <div className="mt-1.5">
                <Bar percent={x.percent} tone={x.percent >= 70 ? "ok" : x.percent >= 40 ? "warn" : "bad"} label={x.chapter} />
              </div>
            </div>
          ))}
        </Card>
      </section>

      <section>
        <h2 className="mb-2 text-base font-bold">{t("result.review")}</h2>
        <div className="space-y-2">
          {r.review.map((q) => {
            const Icon = icon[q.verdict];
            return (
              <details key={q.ord} className="group rounded-2xl border border-line bg-surface shadow-card" data-testid="review-q">
                <summary className="flex cursor-pointer list-none items-start gap-3 p-4">
                  <Icon className={cn("mt-0.5 size-5 shrink-0", tone[q.verdict])} aria-label={t(`result.verdict.${q.verdict}` as "result.verdict.correct")} />
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm font-semibold">
                    {q.ord}. {q.body}
                  </span>
                  <span className={cn("tabular shrink-0 text-sm font-bold", tone[q.verdict])}>{q.delta > 0 ? "+" : ""}{fmtMarks(q.delta)}</span>
                </summary>
                <div className="space-y-2 border-t border-line px-4 py-3 text-sm">
                  <p className="break-words">
                    <span className="font-semibold">{t("result.yourAnswer")}: </span>
                    {q.yourAnswer || t("result.noAnswer")}
                  </p>
                  <p className="break-words">
                    <span className="font-semibold">{t("result.correctAnswer")}: </span>
                    {q.correctAnswer}
                  </p>
                  {q.explanation && (
                    <p className="whitespace-pre-wrap break-words text-muted">
                      <span className="font-semibold text-foreground">{t("result.explanation")}: </span>
                      {q.explanation}
                    </p>
                  )}
                </div>
              </details>
            );
          })}
        </div>
      </section>
    </div>
  );
}
