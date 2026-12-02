import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays, ClipboardCheck, ClipboardList, FileText, Library, PlayCircle, Link2, ChevronRight } from "lucide-react";
import { requirePath } from "@/lib/auth";
import { requireFamily } from "@/lib/family";
import { fmtDate, fmtDateTime, type Locale, type Translate } from "@/lib/i18n";
import { formatINR, todayIST } from "@/lib/money";
import { attendanceByStudent, monthOf } from "@/server/attendance";
import { feeView, newContent, todaysClasses } from "@/server/family";
import { resultsList, studentTests } from "@/server/tests";
import { formatHm } from "@/server/timetable";
import { fmtMarks } from "@/server/tests-core";
import { Bar, TestCard } from "@/components/family-views";
import { ChildSwitcher } from "@/components/child-switcher";
import { Badge, Card, EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

const TEACHER_LINKS = [
  { href: "/attendance", label: "Mark attendance", body: "Today's classes, one tap per absentee.", Icon: ClipboardCheck },
  { href: "/timetable", label: "My timetable", body: "Your weekly classes.", Icon: CalendarDays },
  { href: "/content", label: "Content library", body: "Add videos, notes and DPPs to your batches.", Icon: Library },
  { href: "/tests", label: "Tests", body: "Question bank, build tests and see results.", Icon: ClipboardList },
] as const;

export default async function PortalPage() {
  const user = await requirePath("/portal");
  if (user.role === "teacher") {
    return (
      <>
        <h1 className="text-2xl font-extrabold tracking-tight">Welcome, {user.name.split(" ")[0]}</h1>
        <p className="mb-6 mt-1 text-sm text-muted">Signed in as Teacher.</p>
        <ul className="grid max-w-3xl gap-3 sm:grid-cols-2">
          {TEACHER_LINKS.map(({ href, label, body, Icon }) => (
            <li key={href}>
              <Link href={href} prefetch={false} className="flex h-full items-start gap-3 rounded-2xl border border-line bg-surface p-5 shadow-card hover:border-brand/40">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand">
                  <Icon className="size-5" aria-hidden />
                </span>
                <span>
                  <span className="block font-bold">{label}</span>
                  <span className="text-sm text-muted">{body}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </>
    );
  }
  return user.role === "student" ? <StudentHome /> : <ParentHome />;
}

const typeIcon = { video: PlayCircle, notes: FileText, dpp: FileText, link: Link2 } as const;

async function StudentHome() {
  const { user, db, ctx, t, locale } = await requireFamily("/portal");
  if (!ctx || !ctx.batchIds.length) return <EmptyState title={t("home.notEnrolled")} body={t("home.notEnrolledBody")} />;
  const now = new Date();
  const [classes, fresh, tests, fee, att] = await Promise.all([
    todaysClasses(db, ctx, now),
    newContent(db, ctx, now),
    studentTests(db, ctx, now),
    feeView(db, ctx, user.id),
    attendanceByStudent(db, ctx.studentId, monthOf(todayIST(now))),
  ]);
  const todo = tests.filter((x) => x.state === "open" || x.state === "in_progress" || x.state === "upcoming").sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()).slice(0, 3);
  const marked = att.reduce((s, r) => s + r.present + r.late + r.absent, 0);
  const attended = att.reduce((s, r) => s + r.present + r.late, 0);
  const attPct = marked ? Math.round((attended / marked) * 1000) / 10 : null;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">{t("home.greeting", { name: ctx.name.split(" ")[0] })}</h1>
        <p className="mt-1 text-sm text-muted">{t("home.sub")}</p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <SummaryFees fee={fee} t={t} locale={locale} href="/learn/fees" />
        <SummaryAttendance pct={attPct} t={t} href="/learn/attendance" />
      </div>

      <Section title={t("home.classesToday")}>
        {classes.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">{t("home.noClasses")}</p>
        ) : (
          <Card className="divide-y divide-line" data-testid="today-classes">
            {classes.map((c) => (
              <div key={c.id} className="flex items-center gap-3 px-4 py-3">
                <p className="tabular w-[5.5rem] shrink-0 text-sm font-extrabold text-brand">
                  {formatHm(c.startMin)}
                  <span className="font-semibold text-muted"> - </span>
                  {formatHm(c.endMin)}
                </p>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{c.subject || c.batchName}</p>
                  <p className="truncate text-xs text-muted">
                    {c.batchName}
                    {c.room ? ` · ${c.room}` : ""}
                  </p>
                </div>
              </div>
            ))}
          </Card>
        )}
      </Section>

      <Section title={t("home.tests")} more={{ href: "/learn/tests", label: t("home.seeAll") }}>
        {todo.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">{t("home.noTests")}</p>
        ) : (
          <div className="space-y-3">
            {todo.map((x) => (
              <TestCard key={x.id} test={x} href={`/learn/tests/${x.id}`} t={t} locale={locale} />
            ))}
          </div>
        )}
      </Section>

      <Section title={t("home.newContent")} more={{ href: "/learn", label: t("home.seeAll") }}>
        {fresh.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">{t("home.noContent")}</p>
        ) : (
          <Card className="divide-y divide-line">
            {fresh.map((c) => {
              const Icon = typeIcon[c.type];
              return (
                <Link key={c.id} href={`/learn/item/${c.id}`} prefetch={false} className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-background/60">
                  <Icon className="size-5 shrink-0 text-brand" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{c.title}</span>
                    <span className="block truncate text-xs text-muted">
                      {t(`type.${c.type}` as "type.video")} &middot; {c.chapter} &middot; {fmtDate(c.at.toISOString().slice(0, 10), locale)}
                    </span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
                </Link>
              );
            })}
          </Card>
        )}
      </Section>
    </div>
  );
}

async function ParentHome() {
  const { user, db, ctx, kids, t, locale } = await requireFamily("/portal");
  if (!ctx) return <EmptyState title={t("parent.noChild")} body={t("parent.noChildBody")} />;
  const now = new Date();
  const [fee, att, results] = await Promise.all([feeView(db, ctx, user.id), attendanceByStudent(db, ctx.studentId, monthOf(todayIST(now))), resultsList(db, ctx, now)]);
  const marked = att.reduce((s, r) => s + r.present + r.late + r.absent, 0);
  const attended = att.reduce((s, r) => s + r.present + r.late, 0);
  const attPct = marked ? Math.round((attended / marked) * 1000) / 10 : null;
  const latest = results[0];
  return (
    <div className="space-y-6">
      <ChildSwitcher kids={kids} selectedId={ctx.studentId} label={t("parent.child")} />
      <h1 className="break-words text-2xl font-extrabold tracking-tight">{t("parent.title", { name: ctx.name })}</h1>
      <div className="grid grid-cols-2 gap-3">
        <SummaryFees fee={fee} t={t} locale={locale} href="/parent/fees" />
        <SummaryAttendance pct={attPct} t={t} href="/parent/attendance" />
      </div>
      <Section title={t("parent.latest")} more={{ href: "/parent/results", label: t("home.seeAll") }}>
        {latest ? (
          <Link href={`/parent/results/${latest.testId}`} prefetch={false} className="block rounded-2xl border border-line bg-surface p-4 shadow-card hover:border-brand/40">
            <p className="break-words font-bold">{latest.title}</p>
            <p className="truncate text-xs text-muted">
              {latest.batchName} &middot; {fmtDateTime(latest.endsAt, locale)}
            </p>
            <div className="mt-3 flex items-end justify-between gap-3">
              <p className="tabular text-2xl font-extrabold">
                {fmtMarks(latest.score)}
                <span className="text-sm font-semibold text-muted"> / {fmtMarks(latest.max)}</span>
              </p>
              <Badge tone="brand">{t("result.rankOf", { rank: latest.rank, n: latest.participants })}</Badge>
            </div>
          </Link>
        ) : (
          <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">{t("parent.noResult")}</p>
        )}
      </Section>
    </div>
  );
}

function Section({ title, more, children }: { title: string; more?: { href: string; label: string }; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-extrabold">{title}</h2>
        {more && (
          <Link href={more.href} prefetch={false} className="text-sm font-bold text-brand">
            {more.label}
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function SummaryFees({ fee, t, locale, href }: { fee: Awaited<ReturnType<typeof feeView>>; t: Translate; locale: Locale; href: string }) {
  const clear = fee.balancePaise <= 0;
  return (
    <Link href={href} prefetch={false} className="block min-w-0 rounded-2xl border border-line bg-surface p-4 shadow-card hover:border-brand/40" data-testid="home-fees">
      <p className="text-[11px] font-bold uppercase tracking-wide text-muted">{t("home.fees")}</p>
      {clear ? (
        <p className="mt-1 text-sm font-bold text-ok">{t("home.feesClear")}</p>
      ) : (
        <>
          <p className="mt-1 text-[11px] text-muted">{t("home.balance")}</p>
          <p className="tabular break-words text-xl font-extrabold text-warn">{formatINR(fee.balancePaise)}</p>
          {fee.nextDue && (
            <p className="mt-1 break-words text-xs text-muted">
              {fee.nextDue.overdue && <span className="font-bold text-bad">{t("home.overdue")}. </span>}
              {t("home.nextDue", { amount: formatINR(fee.nextDue.amountPaise), date: fmtDate(fee.nextDue.dueOn, locale) })}
            </p>
          )}
        </>
      )}
    </Link>
  );
}

function SummaryAttendance({ pct, t, href }: { pct: number | null; t: Translate; href: string }) {
  return (
    <Link href={href} prefetch={false} className="block min-w-0 rounded-2xl border border-line bg-surface p-4 shadow-card hover:border-brand/40" data-testid="home-attendance">
      <p className="text-[11px] font-bold uppercase tracking-wide text-muted">{t("home.attendance")}</p>
      <p className={`tabular mt-1 text-3xl font-extrabold ${pct !== null && pct < 75 ? "text-bad" : "text-ok"}`}>{pct === null ? "-" : `${pct}%`}</p>
      <div className="mt-2">
        <Bar percent={pct ?? 0} tone={pct !== null && pct < 75 ? "bad" : "ok"} label={t("home.attendance")} />
      </div>
    </Link>
  );
}
