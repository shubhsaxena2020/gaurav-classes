import type { GetServerSideProps } from "next";
import Head from "next/head";
import { JoinMeeting } from "@/components/live/join";
import { ArrowRight, BellRing, ChevronRight, ClipboardList, FileText, GraduationCap, Link2, NotebookPen, PlayCircle, Trophy } from "lucide-react";
import { fmtDate, translator, type Locale, type Translate } from "@/lib/i18n";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { formatDate, formatINR, todayIST } from "@/lib/money";
import { indiaTime, watchUntil } from "@/lib/live";
import { fmtMarks } from "@/server/tests-core";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";
import { Bar, TestCard } from "@/components/ui-parts";
import { classBuffer, nowMinIST } from "@/lib/dashboard-math";
import { R3_FAMILY_LINKS, type RailItem } from "@/components/family-rail";
import type { BellFeed } from "@/server/notifications";
import { StaticShell } from "@/components/static-shell";
import { Badge, Card, EmptyState } from "@/components/ui";
import type { StudentTestRow } from "@/server/tests";

/** The family home is server rendered. Its header also hydrates for live inbox updates.
 * Child selection, sign-out and the notice board still work as ordinary forms without JavaScript. */

type ClassView = { id: string; date: string; startMin: number; endMin: number; subject: string; batchName: string; room: string; teacherName: string; live: boolean; badges: { kind: string; text: string }[]; /** A change to this class that this login has not opened in the inbox yet. */ isNew: boolean };

type Home = {
  feed: BellFeed;
  role: "student" | "parent";
  sample: boolean;
  locale: Locale;
  name: string;
  kids: { studentId: string; name: string }[];
  selectedId: string | null;
  enrolled: boolean;
  hasChild: boolean;
  balancePaise: number;
  nextDue: { dueOn: string; amountPaise: number; overdue: boolean } | null;
  attPct: number | null;
  /** Unread inbox items (a parent: for the chosen child), capped at 100. */
  unread: number;
  /** Phone alerts (web push) are configured: show the link to the opt-in page. */
  alerts: boolean;
  classes: ClassView[];
  /** Changed classes in the next 7 days (cancelled, moved, extra, substitute, room). */
  changes: ClassView[];
  tests: { id: string; title: string; batchName: string; startsAt: string; endsAt: string; durationMin: number; questions: number; state: StudentTestRow["state"] }[];
  fresh: { id: string; type: "video" | "notes" | "dpp" | "link"; title: string; chapter: string; at: string }[];
  notices: { id: string; title: string; body: string; pinned: boolean; category: string; target: "all" | "branch" | "course" | "batch"; branchName: string; batchName: string; programmeName: string; at: string; /** This login's own read receipt: the row to mark read (null when the notice predates this student's enrolment). */ recipientId: string | null; read: boolean }[];
  /** Student only: attended classes still open for a rating (48 hours), plus the message from the last rating. */
  /** Classes beyond the three shown that are still open for a rating. */
  rateMore: number;
  /** Newest wins of the wall (names only with the family's consent). */
  wins: { id: string; name: string; result: string; exam: string }[];
  /** Homework still to finish and how much of it is overdue (student only). */
  hw: { open: number; overdue: number };
  rate: { sheetId: string; date: string; subject: string; batchName: string; teacherName: string; closesAt: string }[];
  flash: { kind: "notice" | "error"; text: string } | null;
  syllabus: { batchId: string; batchName: string; total: number; covered: number; plannedPercent: number; percent: number }[];
  /** Per subject, for the batches this student is in. */
  subjects: { batchId: string; batchName: string; subject: string; total: number; covered: number }[];
  /** The newest published results (at most three). */
  latest: { testId: string; title: string; batchName: string; endsAt: string; score: number; max: number; rank: number; participants: number }[];
  /** Attendance for each of the last six months, oldest first. */
  trend: { month: string; percent: number | null; classes: number }[];
  /** Classes that can still be missed (or must be attended) this month to stay at the 75% line. */
  buffer: { kind: "spare" | "need"; n: number } | null;
  today: string;
  rooms?: { id: string; title: string; planned: string; provider: "zoom" | "meet" | null }[];
  /** Minutes since midnight in India when the page was built: marks the class that is on now and the next one. */
  nowMin: number;
};

const cookieOf = (header: string | undefined, name: string) => {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(header ?? "");
  return m ? decodeURIComponent(m[1]) : undefined;
};

export const getServerSideProps: GetServerSideProps<{ home: Home | null }> = async ({ req, res, query }) => {
  res.setHeader("Cache-Control", "private, no-store");
  const user = await userFromToken(req.cookies[SESSION_COOKIE]);
  if (!user) return { redirect: { destination: "/login?next=/home", permanent: false } };
  if (user.role !== "student" && user.role !== "parent") {
    const { homeFor } = await import("@/lib/permissions");
    return { redirect: { destination: homeFor(user.role), permanent: false } };
  }
  const [{ getDb }, access, family, tests, attendance, announcements, notifications] = await Promise.all([import("@/db"), import("@/server/access"), import("@/server/family"), import("@/server/tests"), import("@/server/attendance"), import("@/server/announcements"), import("@/server/notifications")]);
  const [feedback, syllabusLib, winsLib, hwLib] = await Promise.all([import("@/server/feedback"), import("@/server/syllabus"), import("@/server/wins"), import("@/server/homework")]);
  const db = await getDb();
  const locale = "en" as const;
  const kids = user.role === "parent" ? await access.parentChildren(db, user.id) : [];
  const remembered = kids.find((k) => k.studentId === cookieOf(req.headers.cookie, "gc_child"))?.studentId;
  const ctx = await access.viewerContext(db, user, remembered);
  const feed = await notifications.bellFeed(db, user.id);
  const base = { feed, role: user.role, sample: user.email?.endsWith("@demo.gauravclasses.test") ?? false, locale, name: user.name, kids: kids.map((k) => ({ studentId: k.studentId, name: k.name })), selectedId: ctx?.studentId ?? null, alerts: (await import("@/server/push")).pushEnabled() };
  const dash = await import("@/server/dashboards");
  const empty = { enrolled: false, hasChild: !!ctx, balancePaise: 0, nextDue: null, attPct: null, unread: 0, classes: [], changes: [], tests: [], fresh: [], notices: [], rate: [], rateMore: 0, wins: [], hw: { open: 0, overdue: 0 }, syllabus: [], subjects: [], latest: [], trend: [], buffer: null, today: todayIST(), nowMin: nowMinIST(), flash: null };
  if (!ctx) return { props: { home: { ...base, ...empty, name: user.name } } };
  const now = new Date();
  const student = user.role === "student";
  // The tests list is read once and shared: the "to do" cards and the latest results both need it.
  const testsP = tests.studentTests(db, ctx, now);
  const [{ classes, changes }, fresh, list, fee, att, results, notices, unread, rate, plan, trend, subjects, wins, hwList] = await Promise.all([
    family.homeClasses(db, ctx, now),
    student ? family.newContent(db, ctx, now) : Promise.resolve([]),
    student ? testsP : Promise.resolve([]),
    family.homeFees(db, ctx, user.id, todayIST(now)),
    attendance.attendanceByStudent(db, ctx.studentId, attendance.monthOf(todayIST(now))),
    dash.latestResults(db, ctx, now, 3, testsP),
    announcements.announcementsFor(db, ctx, 5, { userId: user.id, role: user.role }),
    notifications.unreadCount(db, user.id, user.role === "parent" ? ctx.studentId : null),
    student ? feedback.feedbackDue(db, ctx, now) : Promise.resolve([]),
    syllabusLib.syllabusForBatches(db, ctx.batchIds),
    dash.studentAttendanceTrend(db, ctx, todayIST(now), 6),
    dash.syllabusBySubject(db, ctx.batchIds),
    winsLib.familyWins(db, ctx.branchId, null, 3),
    student ? hwLib.familyHomework(db, ctx, todayIST(now), 100) : Promise.resolve([]),
  ]);
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v.slice(0, 240) : "");
  const flash = one(query.error) ? { kind: "error" as const, text: one(query.error) } : one(query.notice) ? { kind: "notice" as const, text: one(query.notice) } : null;
  // Which of the shown classes have a change this login has not opened yet (a second, indexed query only when something is unread).
  const fresh_ = unread > 0 ? await notifications.unreadOccurrenceIds(db, user.id, user.role === "parent" ? ctx.studentId : null, [...classes, ...changes].map((c) => c.id)) : new Set<string>();
  const todo = list.filter((x) => x.state === "open" || x.state === "in_progress" || x.state === "upcoming").sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()).slice(0, 3);
  const thisMonth = trend[trend.length - 1];
  return {
    props: {
      home: {
        ...base,
        name: ctx.name,
        enrolled: ctx.batchIds.length > 0,
        rooms: student ? (await (await import("@/server/live-classes")).listRooms(db, (await import("@/server/scope")).makeScope(user)))
          .filter(r => !r.endedAt && (r.startedAt || watchUntil(r) > Date.now()))
          .map(({ id, title, provider, startedAt, plannedAt }) => ({ id, title, provider,
            planned: startedAt ? "" : formatDate(todayIST(plannedAt)) + " · " + indiaTime(plannedAt) + " IST" })) : [],
        hasChild: true,
        balancePaise: fee.balancePaise,
        nextDue: fee.nextDue,
        attPct: attendance.combinedPercent(att),
        unread,
        classes: classes.map((c) => toView(c, fresh_.has(c.id))),
        changes: changes.map((c) => toView(c, fresh_.has(c.id))),
        tests: todo.map((x) => ({ id: x.id, title: x.title, batchName: x.batchName, startsAt: x.startsAt.toISOString(), endsAt: x.endsAt.toISOString(), durationMin: x.durationMin, questions: x.questions, state: x.state })),
        fresh: fresh.map((c) => ({ id: c.id, type: c.type, title: c.title, chapter: c.chapter, at: c.at.toISOString() })),
        notices: notices.map((n) => ({ id: n.id, title: n.title, body: n.body, pinned: n.pinned, category: n.category, target: n.target, branchName: n.branchName, batchName: n.batchName, programmeName: n.programmeName, at: n.createdAt.toISOString(), recipientId: n.recipientId, read: n.read })),
        wins: wins.rows.map((w) => ({ id: w.id, name: w.shownName, result: w.result, exam: w.exam })),
        hw: { open: hwList.filter((h) => !h.done).length, overdue: hwList.filter((h) => h.overdue).length },
        rateMore: Math.max(0, rate.length - 1),
        rate: rate.slice(0, 10).map((r) => ({ sheetId: r.sheetId, date: r.date, subject: r.subject, batchName: r.batchName, teacherName: r.teacherName, closesAt: r.closesAt.toISOString() })),
        flash,
        syllabus: plan.map((p) => ({ batchId: p.batchId, batchName: p.batchName, total: p.total, covered: p.covered, plannedPercent: p.plannedPercent, percent: p.percent })),
        subjects,
        latest: results.map((r) => ({ testId: r.testId, title: r.title, batchName: r.batchName, endsAt: r.endsAt.toISOString(), score: r.score, max: r.max, rank: r.rank, participants: r.participants })),
        trend: trend.map((p) => ({ month: p.month, percent: p.percent, classes: p.classes })),
        buffer: thisMonth && thisMonth.classes > 0 ? classBuffer(thisMonth.classes - thisMonth.absent, thisMonth.classes) : null,
        today: todayIST(now),
        nowMin: nowMinIST(now),
      },
    },
  };
};

const toView = (c: Awaited<ReturnType<(typeof import("@/server/family"))["homeClasses"]>>["classes"][number], isNew: boolean): ClassView => ({
  id: c.id,
  date: c.date,
  startMin: c.startMin,
  endMin: c.endMin,
  subject: c.subject,
  batchName: c.batchName,
  room: c.room,
  teacherName: c.teacherName,
  live: c.live,
  badges: c.badges.map((b) => ({ kind: b.kind, text: b.text })),
  isNew,
});
const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const typeIcon = { video: PlayCircle, notes: FileText, dpp: FileText, link: Link2 } as const;

export default function HomePage({ home }: { home: Home }) {
  const t = translator(home.locale);
  const student = home.role === "student";
  const tabs = student
    ? [
        { href: "/home", label: t("tab.home"), icon: "home" as const, active: true },
        { href: "/timetable", label: "Timetable", icon: "timetable" as const },
        { href: "/learn", label: t("tab.learn"), icon: "learn" as const },
        { href: "/learn/tests", label: t("tab.tests"), icon: "tests" as const },

        { href: "/learn/attendance", label: t("tab.attendance"), icon: "attendance" as const },
      ]
    : [
        { href: "/home", label: t("tab.home"), icon: "home" as const, active: true },
        { href: "/timetable", label: "Timetable", icon: "timetable" as const },
        { href: "/parent/attendance", label: t("tab.attendance"), icon: "attendance" as const },
        { href: "/parent/fees", label: t("tab.fees"), icon: "fees" as const },
        { href: "/parent/results", label: t("tab.results"), icon: "results" as const },
      ];
  // Desktop menu: the phone tabs plus the pages a phone reaches from the home screen.
  const rail: RailItem[] = [...tabs, ...(student ? [{ href: "/learn/fees", label: t("tab.fees"), icon: "fees" as const }, { href: "/classes", label: "Live classes", icon: "classes" as const }, { href: "/learn/notes", label: "My notes", icon: "notes" as const }] : []), { href: "/requests", label: "Requests", icon: "requests" as const }, { href: "/inbox", label: "Inbox", icon: "inbox" as const }, ...R3_FAMILY_LINKS];
  return (
    <>
      <Head>
        <title>{`${t("tab.home")} | Gaurav Classes`}</title>
      </Head>
      <StaticShell initial={home.feed} tabs={tabs} rail={rail} labels={{ tagline: home.sample ? "Sample data" : "", signOut: t("common.signOut"), menu: t("common.menu") }}>
        <a href="/assistant" className="no-print fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-20 inline-flex min-h-12 items-center gap-2 rounded-full border border-brand/20 bg-surface px-4 text-sm font-bold text-brand shadow-pop hover:bg-brand-tint lg:right-6 lg:bottom-6">Ask AI</a>
        {!home.hasChild ? (
          <EmptyState title={t("parent.noChild")} body={t("parent.noChildBody")} />
        ) : student && !home.enrolled ? (
          <EmptyState title={t("home.notEnrolled")} body={t("home.notEnrolledBody")} />
        ) : (
          <Body home={home} t={t} />
        )}
        {home.hasChild && (
          <p className="mt-4 text-center text-sm">
            <a href="/requests" className="font-bold text-brand" data-testid="home-requests-link">
              {t("home.requests")}
            </a>
          </p>
        )}
        {home.alerts && (
          <p className="mt-4 text-center text-sm">
            <a href="/inbox/alerts" className="inline-flex items-center gap-1.5 font-bold text-brand" data-testid="home-alerts-link">
              <BellRing className="size-4" aria-hidden /> Phone alerts
            </a>
          </p>
        )}
      </StaticShell>
    </>
  );
}

const MONTH = (m: string) => new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));

/** Six small columns, one per month, oldest first; the current month is solid. Plain markup, so it needs no script. */
function MonthBars({ trend }: { trend: Home["trend"] }) {
  const summary = trend.map((p) => `${MONTH(p.month)} ${p.percent === null ? "no classes" : `${p.percent}%`}`).join(", ");
  return (
    <div role="img" aria-label={`Attendance by month: ${summary}`} className="flex h-14 items-end gap-1.5">
      {trend.map((p, i) => (
        <div key={p.month} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${MONTH(p.month)}: ${p.percent === null ? "no classes" : `${p.percent}%`}`}>
          <div className={`gc-grow-y w-full rounded-t-md ${p.percent === null ? "bg-line" : p.percent < LOW_ATTENDANCE_PERCENT ? "bg-bad" : "bg-ok"} ${i === trend.length - 1 ? "" : "opacity-55"}`} style={{ height: `${p.percent === null ? 6 : Math.max(8, p.percent * 0.62)}%` }} />
          <span className="text-xs font-semibold text-muted">{MONTH(p.month)}</span>
        </div>
      ))}
    </div>
  );
}

const stateOf = (c: ClassView, today: string, nowMin: number, nextId: string | null): "done" | "now" | "next" | null => {
  if (!c.live || c.date !== today) return null;
  if (c.endMin <= nowMin) return "done";
  if (c.startMin <= nowMin) return "now";
  return c.id === nextId ? "next" : null;
};

function Body({ home, t }: { home: Home; t: Translate }) {
  const student = home.role === "student";
  const locale = home.locale;
  const low = home.attPct !== null && home.attPct < LOW_ATTENDANCE_PERCENT;
  const monthly = home.trend[home.trend.length - 1];
  const nextId = home.classes.find((c) => c.live && c.startMin > home.nowMin)?.id ?? null;
  const liveNow = home.classes.find((c) => c.live && c.startMin <= home.nowMin && home.nowMin < c.endMin);
  const next = home.classes.find((c) => c.id === nextId);
  const feesHref = student ? "/learn/fees" : "/parent/fees";
  const resultHref = (id: string) => (student ? `/learn/tests/${id}` : `/parent/results/${id}`);
  const unreadFirst = [...home.notices].sort((a, b) => Number(!!b.recipientId && !b.read) - Number(!!a.recipientId && !a.read));
  const links = student
    ? [
        { href: "/learn/tests", label: "Tests", Icon: GraduationCap },
        { href: "/learn/notes", label: "My notes", Icon: NotebookPen },
        { href: "/requests", label: "Requests", Icon: ClipboardList },
      ]
    : [
        { href: "/parent/attendance", label: "Attendance", Icon: ClipboardList },
        { href: "/parent/results", label: "Results", Icon: Trophy },
        { href: "/requests", label: "Requests", Icon: ClipboardList },
      ];
  const primaryCta: { href: string; label: string; stake?: string } = student ? { href: "/learn", label: "Study material" } : { href: feesHref, label: "Fees", stake: home.balancePaise > 0 ? `${formatINR(home.balancePaise)} due` : undefined };
  return (
    <div className="stagger space-y-4 lg:space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="t-page break-words">{student ? t("home.title") : t("parent.title", { name: home.name })}</h1>
          <p className="mt-1 text-sm text-muted">{student && `${home.name} · `}{fmtDate(home.today, locale)}</p>
        </div>
        <div className="flex flex-wrap items-start gap-1.5 sm:gap-2" data-testid="home-actions">
          <a href="/shop" className="press inline-flex h-9 items-center rounded-xl border border-line bg-surface px-2.5 text-xs font-semibold">Store</a>
          {links.slice(0, 2).map((l) => (
            <a key={l.href + l.label} href={l.href} className="press inline-flex h-9 items-center rounded-xl border border-line bg-surface px-2.5 text-xs font-semibold hover:border-brand/30 hover:bg-brand-tint" data-testid={l.href === "/learn/notes" ? "home-notes" : undefined}>
              {l.label}
            </a>
          ))}
          <div className="flex flex-col items-end gap-1 max-lg:items-stretch">
            <a href={primaryCta.href} className="press group inline-flex h-9 min-w-20 items-center justify-center rounded-xl bg-brand px-3 text-xs font-semibold text-brand-fg hover:bg-brand-hover" data-testid="home-primary-cta">
              <span>{primaryCta.label}</span>
              {primaryCta.stake && (
                <span data-testid="primary-cta-stake" className="sr-only whitespace-pre lg:group-hover:not-sr-only lg:group-focus-visible:not-sr-only">
                  {" · "}
                  {primaryCta.stake}
                </span>
              )}
            </a>
            {primaryCta.stake && (
              <span aria-hidden data-testid="primary-cta-caption" className="text-center text-xs text-muted lg:hidden">
                {primaryCta.stake}
              </span>
            )}
          </div>
        </div>
        {!student && home.kids.length > 1 && (
          <form method="post" action="/api/session/child" aria-label={t("parent.child")} data-testid="child-switcher">
            <input type="hidden" name="back" value="/home" />
            <div role="group" aria-label={t("parent.child")} className="flex flex-wrap gap-2">
              {home.kids.map((k) => (
                <button key={k.studentId} type="submit" name="child" value={k.studentId} aria-pressed={k.studentId === home.selectedId} className={`press min-h-10 max-w-full wrap-anywhere rounded-full border px-4 text-sm font-bold ${k.studentId === home.selectedId ? "border-brand bg-brand text-brand-fg" : "border-line bg-surface text-muted hover:text-foreground"}`}>
                  {k.name}
                </button>
              ))}
            </div>
          </form>
        )}
      </div>

      {home.flash && (
        <p role={home.flash.kind === "error" ? "alert" : "status"} className={`rounded-xl px-4 py-3 text-sm font-bold ${home.flash.kind === "error" ? "bg-bad-tint text-bad" : "bg-ok-tint text-ok"}`} data-testid="home-flash">
          {home.flash.text}
        </p>
      )}

      {home.rooms?.map(r => r.planned ? (
        <a key={r.id} href={"/classes/" + r.id} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface p-4 text-sm">
          <span className="wrap-anywhere"><strong className="block">{r.title}</strong>{r.planned}</span>
          <strong className="shrink-0 text-brand">Open class</strong>
        </a>
      ) : r.provider ? (
        <section key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand/30 bg-brand-tint p-4">
          <div><strong className="block wrap-anywhere">Live now · {r.title}</strong>
            <a className="text-sm font-semibold text-brand underline" href={"/classes/" + r.id}>Class companion</a>
          </div>
          <JoinMeeting id={r.id} provider={r.provider} />
        </section>
      ) : (
        <a key={r.id} className="press flex items-center justify-between gap-3 rounded-xl border border-brand/30 bg-brand-tint px-4 py-3 text-sm font-bold text-brand" href={`/classes/${r.id}`}>
          <span className="wrap-anywhere">Live now · {r.title}</span>
          <span className="flex shrink-0 items-center gap-1">Join now <ArrowRight size={16} aria-hidden /></span>
        </a>
      ))}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-4">
        <a href={student ? "/learn/attendance" : "/parent/attendance"} className="lift block min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card" data-testid="home-attendance">
          <p className="text-sm font-semibold text-muted">{t("home.attendance")}</p>
          <p className={`mt-2 t-kpi ${home.attPct === null ? "" : low ? "text-bad" : "text-ok"}`}>{home.attPct === null ? "—" : `${home.attPct}%`}</p>
          <p className="mt-2 text-xs text-muted" data-testid="attendance-buffer">
            {home.buffer === null ? "No classes marked yet this month." : home.buffer.kind === "spare" && home.buffer.n === 0 ? `Attend every class to stay above ${LOW_ATTENDANCE_PERCENT}%.` : home.buffer.kind === "spare" ? `You can miss ${home.buffer.n} more class${home.buffer.n === 1 ? "" : "es"} and stay at ${LOW_ATTENDANCE_PERCENT}%.` : `Attend the next ${home.buffer.n} class${home.buffer.n === 1 ? "" : "es"} to get back to ${LOW_ATTENDANCE_PERCENT}%.`}
          </p>
        </a>

        <a href={feesHref} className="lift block min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card" data-testid="home-fees">
          <p className="text-sm font-semibold text-muted">{home.balancePaise > 0 ? "Fee balance" : t("home.fees")}</p>
          {home.balancePaise <= 0 ? (
            <>
              <p className="mt-2 text-lg font-bold text-ok">{t("home.feesClear")}</p>
              <p className="mt-2 text-xs text-muted">Nothing is due. Receipts are on the fees page.</p>
            </>
          ) : (
            <>
              <p className={`mt-2 tabular break-words t-kpi ${home.nextDue?.overdue ? "text-bad" : "text-warn"}`}>{formatINR(home.balancePaise)}</p>
              {home.nextDue && (
                <p className="mt-2 break-words text-xs text-muted">
                  {home.nextDue.overdue
                    ? <span className="font-bold text-bad">{t("home.overdue", { date: fmtDate(home.nextDue.dueOn, locale) })} · {formatINR(home.nextDue.amountPaise)}</span>
                    : t("home.nextDue", { amount: formatINR(home.nextDue.amountPaise), date: fmtDate(home.nextDue.dueOn, locale) })}
                </p>
              )}
            </>
          )}
        </a>

        <div className="hidden min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card lg:block" data-testid="home-nextclass">
          <p className="text-sm font-semibold text-muted">Scheduled classes today</p>
          <p className="tabular mt-2 t-kpi">{home.classes.filter((c) => c.live).length}</p>
          <p className="mt-1 break-words text-xs text-muted">
            {liveNow ? (
              <>
                <b className="text-brand">On now:</b> {liveNow.subject || liveNow.batchName}, until {hm(liveNow.endMin)}
              </>
            ) : next ? (
              <>
                <b className="text-foreground">Next:</b> {next.subject || next.batchName} at {hm(next.startMin)}
              </>
            ) : home.classes.some((c) => c.live) ? (
              "No more scheduled classes today."
            ) : (
              "No classes on the timetable."
            )}
          </p>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3 lg:gap-6">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Section title={t("home.classesToday")} badge={{ href: "/timetable", label: "Timetable" }}>
            {home.classes.length === 0 ? (
              home.rooms?.some(r => !r.planned) ? <Empty text="A class is live now." href="/classes" link="Open live classes" /> :
              <Empty text={t("home.noClasses")} href={student ? "/learn" : "/parent/attendance"} link={student ? "Open study material" : "See attendance"} />
            ) : (
              <Card className="divide-y divide-line" data-testid="today-classes">
                {home.classes.map((c) => (
                  <ClassLine key={c.id} c={c} locale={locale} t={t} state={stateOf(c, home.today, home.nowMin, nextId)} />
                ))}
              </Card>
            )}
          </Section>
          {home.changes.length > 0 && (
            <Section title={t("home.changesTitle")}>
              <Card className="divide-y divide-line" data-testid="schedule-changes">
                {home.changes.map((c) => (
                  <ClassLine key={c.id} c={c} locale={locale} showDate t={t} state={null} />
                ))}
              </Card>
            </Section>
          )}
        </div>
        <div className="min-w-0 space-y-3">
          {student && home.hw.open > 0 && (
            <a href="/homework" className={`lift flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-surface px-4 py-3 shadow-card ${home.hw.overdue ? "border-bad/50" : "border-line"}`} data-testid="home-homework">
              <p className="t-label">Homework</p>
              <p className="tabular text-lg font-bold">{home.hw.open} to finish</p>
              {home.hw.overdue > 0 && <p className="text-xs font-bold text-bad">{home.hw.overdue} overdue</p>}
            </a>
          )}
          <a href="/study" className="lift block rounded-xl border border-line bg-surface p-4 shadow-card">
            <h2 className="font-bold text-brand">{student ? "Study assistant" : "Family assistant"} →</h2>
            <p className="mt-1 text-sm text-muted">{student ? "Work through a doubt or plan your revision." : "Ask about progress, homework and classes."}</p>
          </a>
        </div>
      </div>

      <nav aria-label="Quick links" className="flex flex-wrap items-center gap-2" data-testid="home-quick-links">
        <span className="t-label mr-1">Go to</span>
        {links.slice(2).map(({ href, label }) => (
          <a key={href + label} href={href} className="press inline-flex h-8 items-center rounded-lg border border-line bg-surface px-3 text-[13px] font-medium hover:border-brand/40 hover:text-brand">
            {label}
          </a>
        ))}
        <a href="/wins" className="press inline-flex h-8 items-center rounded-lg border border-line bg-surface px-3 text-[13px] font-medium hover:border-brand/40 hover:text-brand">Wins</a>
      </nav>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          {home.unread > 0 && (
            <Section title={t("home.inbox")} badge={{ href: "/inbox", label: t("home.inboxUnread", { n: home.unread >= 100 ? "99+" : home.unread }) }}>
              <form method="post" action="/api/notifications/read" className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3" data-testid="home-inbox">
                <a href="/inbox" className="text-sm font-bold text-brand">
                  Open inbox
                </a>
                <input type="hidden" name="all" value="1" />
                <input type="hidden" name="back" value="/home" />
                <button type="submit" className="press min-h-10 rounded-lg border border-brand/40 bg-surface px-3 text-sm font-bold text-brand">
                  {t("home.markRead")}
                </button>
              </form>
            </Section>
          )}
          <Section title={t("home.notices")}>
            {home.notices.length === 0 ? (
              <Empty text={t("home.noNotices")} />
            ) : (
              <div className="space-y-3" data-testid="home-notices">
                {unreadFirst.map((n) => (
                  <article key={n.id} className={`rounded-xl border bg-surface p-4 shadow-card ${n.recipientId && !n.read ? "border-brand/40" : "border-line"}`}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {n.pinned && <Badge tone="warn">Important</Badge>}
                      {n.recipientId && !n.read && <Badge tone="brand">New</Badge>}
                      {n.category !== "general" && <Badge tone="neutral">{n.category.charAt(0).toUpperCase() + n.category.slice(1)}</Badge>}
                      <Badge tone={n.target === "all" ? "brand" : "neutral"}>{n.target === "all" ? t("notice.all") : n.target === "branch" ? t("notice.forBranch", { name: n.branchName }) : n.target === "course" ? n.programmeName : t("notice.forBatch", { name: n.batchName })}</Badge>
                    </div>
                    <h3 className="mt-2 break-words text-sm font-extrabold">{n.title}</h3>
                    <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted">{n.body}</p>
                    <div className="mt-2 flex items-center justify-between gap-3">
                      <p className="text-xs text-muted">{fmtDate(n.at.slice(0, 10), locale)}</p>
                      {n.recipientId && !n.read && (
                        <form method="post" action="/api/notifications/read">
                          <input type="hidden" name="id" value={n.recipientId} />
                          <input type="hidden" name="back" value="/home" />
                          <button type="submit" className="press min-h-10 px-2 text-xs font-bold text-brand" data-testid="notice-mark-read">
                            {t("notice.markRead")}
                          </button>
                        </form>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </Section>

          {student && home.rate.length > 0 && (
            <Section title="Rate your classes">
              <form method="post" action="/api/feedback" className="rounded-xl border border-line bg-surface p-4 shadow-card" data-testid="home-rate">
                <input type="hidden" name="back" value="/home" />
                <label className="block text-xs font-bold text-muted">
                  Class
                  <select name="sheetId" className="mt-1 h-11 w-full rounded-lg border border-line bg-surface px-3 text-sm font-semibold text-foreground" data-testid="rate-class">
                    {home.rate.map((r) => (
                      <option key={r.sheetId} value={r.sheetId}>
                        {r.subject || r.batchName} · {fmtDate(r.date, locale)}{r.teacherName ? ` · ${r.teacherName}` : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset className="mt-3">
                  <legend className="sr-only">Rating from 1 to 5</legend>
                  <div className="flex flex-wrap gap-2">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <label key={n} className="relative">
                        <input type="radio" name="rating" value={n} required className="peer sr-only" />
                        <span className="grid size-11 cursor-pointer place-items-center rounded-full border border-line bg-surface text-sm font-bold text-muted peer-checked:border-brand peer-checked:bg-brand peer-checked:text-brand-fg peer-focus-visible:ring-2 peer-focus-visible:ring-brand">{n}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label className="mt-3 block text-xs font-bold text-muted">
                  Comment (optional, kept anonymous)
                  <input name="comment" maxLength={300} className="mt-1 h-11 w-full rounded-lg border border-line bg-surface px-3 text-sm font-normal text-foreground" />
                </label>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button type="submit" className="press min-h-11 rounded-lg bg-brand px-5 text-sm font-bold text-brand-fg">
                    Send rating
                  </button>
                  {home.rateMore > 0 && <p className="text-xs text-muted" data-testid="rate-more">{home.rateMore} more to rate after this one</p>}
                </div>
              </form>
            </Section>
          )}
        </div>

        <div className="min-w-0 space-y-6">
          <div className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card">
            <p className="t-label">Attendance, 6 months</p>
            <div className="mt-2">{home.trend.some((p) => p.percent !== null) ? <MonthBars trend={home.trend} /> : <p className="text-xs text-muted">Shows up once classes are marked.</p>}</div>
            {monthly?.percent !== null && monthly !== undefined && <p className="sr-only">This month {monthly.percent}%.</p>}
          </div>
          {home.wins.length > 0 && (
            <Section title="Wins" more={{ href: "/wins", label: t("home.seeAll") }}>
              <ul className="space-y-2" data-testid="home-wins">
                {home.wins.map((w) => (
                  <li key={w.id} className="flex items-center gap-3 rounded-xl border border-line bg-surface p-3 shadow-card">
                    <Trophy className="size-5 shrink-0 text-warn" aria-hidden />
                    <p className="min-w-0 break-words text-sm">
                      <b>{w.name}</b> <span className="text-brand font-semibold">{w.result}</span>
                      <span className="block text-xs text-muted">{w.exam}</span>
                    </p>
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {student && (
            <Section title={t("home.tests")} more={{ href: "/learn/tests", label: t("home.seeAll") }}>
              {home.tests.length === 0 ? (
                <Empty text={t("home.noTests")} href="/learn/tests" link="See all tests" />
              ) : (
                <div className="space-y-3">
                  {home.tests.map((x) => (
                    <TestCard key={x.id} test={{ ...x, batchId: "", startsAt: new Date(x.startsAt), endsAt: new Date(x.endsAt), attemptId: null }} href={`/learn/tests/${x.id}`} t={t} locale={locale} />
                  ))}
                </div>
              )}
            </Section>
          )}

          <Section title={student ? "Latest results" : t("parent.latest")} more={{ href: student ? "/learn/tests" : "/parent/results", label: t("home.seeAll") }}>
            {home.latest.length === 0 ? (
              <Empty text={t("parent.noResult")} />
            ) : (
              <Card className="divide-y divide-line" data-testid="home-results">
                {home.latest.map((r) => (
                  <a key={r.testId} href={resultHref(r.testId)} className="block px-4 py-3 hover:bg-surface-2">
                    <p className="break-words text-sm font-bold">{r.title}</p>
                    <p className="wrap-anywhere text-xs text-muted">{r.batchName}</p>
                    <div className="mt-2 flex items-end justify-between gap-3">
                      <p className="tabular text-xl font-extrabold">
                        {fmtMarks(r.score)}
                        <span className="text-sm font-semibold text-muted"> / {fmtMarks(r.max)}</span>
                      </p>
                      <Badge tone="brand">{t("result.rankOf", { rank: r.rank, n: r.participants })}</Badge>
                    </div>
                  </a>
                ))}
              </Card>
            )}
          </Section>

          {home.syllabus.length > 0 && (
            <Section title="Syllabus">
              <Card className="divide-y divide-line" data-testid="home-syllabus">
                {home.syllabus.map((p) => {
                  const subs = home.subjects.filter((x) => x.batchId === p.batchId && x.subject);
                  return (
                    <div key={p.batchId} className="px-4 py-3" data-testid="syllabus-line">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="min-w-0 wrap-anywhere text-sm font-semibold">{p.batchName}</p>
                        <p className="tabular text-sm font-extrabold">{p.percent}%</p>
                      </div>
                      <div className="mt-2">
                        <Bar percent={p.percent} tone="ok" label={`${p.batchName} syllabus covered`} />
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        {p.covered} of {p.total} units covered; the plan expects {p.plannedPercent}% by today.
                      </p>
                      {subs.length > 1 && (
                        <ul className="mt-3 space-y-2" data-testid="syllabus-subjects">
                          {subs.map((x) => (
                            <li key={x.subject}>
                              <div className="flex items-baseline justify-between gap-3 text-xs">
                                <span className="min-w-0 wrap-anywhere font-semibold">{x.subject}</span>
                                <span className="tabular text-muted">
                                  {x.covered}/{x.total}
                                </span>
                              </div>
                              <Bar percent={x.total ? (x.covered * 100) / x.total : 0} tone="brand" label={`${x.subject} covered`} />
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </Card>
            </Section>
          )}

          {student && (
            <Section title={t("home.newContent")} more={{ href: "/learn", label: t("home.seeAll") }}>
              {home.fresh.length === 0 ? (
                <Empty text={t("home.noContent")} />
              ) : (
                <Card className="divide-y divide-line">
                  {home.fresh.map((c) => {
                    const Icon = typeIcon[c.type];
                    return (
                      <a key={c.id} href={`/learn/item/${c.id}`} className="flex min-h-14 items-center gap-3 px-4 py-3 hover:bg-surface-2">
                        <Icon className="size-5 shrink-0 text-brand" aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block wrap-anywhere text-sm font-semibold">{c.title}</span>
                          <span className="block wrap-anywhere text-xs text-muted">
                            {t(`type.${c.type}` as "type.video")} &middot; {c.chapter} &middot; {fmtDate(c.at.slice(0, 10), locale)}
                          </span>
                        </span>
                        <ChevronRight className="size-4 shrink-0 text-muted" aria-hidden />
                      </a>
                    );
                  })}
                </Card>
              )}
            </Section>
          )}

        </div>
      </div>
    </div>
  );
}

const BADGE_TONE: Record<string, "bad" | "warn" | "brand"> = { cancelled: "bad", moved_away: "warn", moved: "brand", extra: "brand", substitute: "warn", room: "warn" };

/** One class: time, subject, batch/room/teacher and a badge for every change. A cancelled or moved-away class stays visible, struck through. */
function ClassLine({ c, locale, showDate, t, state }: { c: ClassView; locale: Locale; showDate?: boolean; t: Translate; state: "done" | "now" | "next" | null }) {
  return (
    <div className={`flex items-start gap-3 px-4 py-3 ${state === "now" ? "bg-brand-tint/60" : ""}`} data-status={c.live ? "live" : "off"} data-state={state ?? undefined}>
      <p className={`tabular w-[7rem] shrink-0 whitespace-nowrap text-sm font-extrabold ${c.live && state !== "done" ? "text-brand" : "text-muted"} ${c.live ? "" : "line-through"}`}>
        {hm(c.startMin)}
        <span className="font-semibold text-muted"> - </span>
        {hm(c.endMin)}
      </p>
      <div className="min-w-0 flex-1">
        <p className={`wrap-anywhere text-sm font-semibold ${c.live ? "" : "text-muted line-through"}`}>{c.subject || c.batchName}</p>
        <p className="wrap-anywhere text-xs text-muted">
          {showDate ? `${fmtDate(c.date, locale)} · ` : ""}
          {c.batchName}
          {c.room ? ` · ${c.room}` : ""}
          {c.live && c.teacherName ? ` · ${c.teacherName}` : ""}
        </p>
        {(c.badges.length > 0 || c.isNew || state === "now" || state === "next") && (
          <p className="mt-1 flex flex-wrap gap-1.5">
            {state === "now" && <Badge tone="brand">On now</Badge>}
            {state === "next" && <Badge tone="neutral">Up next</Badge>}
            {c.isNew && (
              <Badge tone="brand" data-testid="class-new">
                {t("home.newChange")}
              </Badge>
            )}
            {c.badges.map((b, i) => (
              <Badge key={i} tone={BADGE_TONE[b.kind] ?? "neutral"}>
                {b.text}
              </Badge>
            ))}
          </p>
        )}
      </div>
    </div>
  );
}

const Empty = ({ text, href, link }: { text: string; href?: string; link?: string }) => (
  <div className="rounded-xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">
    <p>{text}</p>
    {href && link && (
      <a href={href} className="mt-2 inline-flex min-h-10 items-center gap-1 font-bold text-brand">
        {link} <ArrowRight className="size-4" aria-hidden />
      </a>
    )}
  </div>
);

function Section({ title, more, badge, children }: { title: string; more?: { href: string; label: string }; badge?: { href: string; label: string }; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-extrabold">
          {title}
          {badge && (
            <a href={badge.href} className="ml-2 inline-flex items-center rounded-full bg-brand px-2.5 py-0.5 align-middle text-xs font-bold text-brand-fg" data-testid={badge.href === "/inbox" ? "home-unread" : "home-timetable"}>
              {badge.label}
            </a>
          )}
        </h2>
        {more && (
          <a href={more.href} className="text-sm font-bold text-brand">
            {more.label}
          </a>
        )}
      </div>
      {children}
    </section>
  );
}
