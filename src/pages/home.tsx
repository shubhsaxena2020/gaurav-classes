import type { GetServerSideProps } from "next";
import Head from "next/head";
import { ChevronRight, FileText, Link2, PlayCircle } from "lucide-react";
import { fmtDate, translator, type Locale, type Translate } from "@/lib/i18n";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { formatINR, todayIST } from "@/lib/money";
import { fmtMarks } from "@/server/tests-core";
import { SESSION_COOKIE, userFromToken } from "@/server/session-user";
import { Bar, TestCard } from "@/components/ui-parts";
import { StaticShell } from "@/components/static-shell";
import { Badge, Card, EmptyState } from "@/components/ui";
import type { StudentTestRow } from "@/server/tests";

/**
 * Student and parent home. This one page is a Pages Router page rendered on the server with NO client JavaScript at all
 * (`unstable_runtimeJS: false`): it is read-only, so the page weighs a few KB of HTML and CSS, paints at once and has
 * nothing to hydrate. Every other screen is a normal App Router page. Language, child and sign-out are plain forms
 * (/api/session/*). Access goes through the same gate as the rest of the app (viewerContext).
 */
export const config = { unstable_runtimeJS: false } as { maxDuration?: number };

type ClassView = { id: string; date: string; startMin: number; endMin: number; subject: string; batchName: string; room: string; teacherName: string; live: boolean; badges: { kind: string; text: string }[]; /** A change to this class that this login has not opened in the inbox yet. */ isNew: boolean };

type Home = {
  role: "student" | "parent";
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
  /** Phone alerts (web push) are configured: show the link to the opt-in page. A plain link, so this page stays free of client script. */
  alerts: boolean;
  classes: ClassView[];
  /** Changed classes in the next 7 days (cancelled, moved, extra, substitute, room). */
  changes: ClassView[];
  tests: { id: string; title: string; batchName: string; startsAt: string; endsAt: string; durationMin: number; questions: number; state: StudentTestRow["state"] }[];
  fresh: { id: string; type: "video" | "notes" | "dpp" | "link"; title: string; chapter: string; at: string }[];
  notices: { id: string; title: string; body: string; pinned: boolean; category: string; target: "all" | "branch" | "course" | "batch"; branchName: string; batchName: string; programmeName: string; at: string; /** This login's own read receipt: the row to mark read (null when the notice predates this student's enrolment). */ recipientId: string | null; read: boolean }[];
  /** Student only: attended classes still open for a rating (48 hours), plus the message from the last rating. */
  rate: { sheetId: string; date: string; subject: string; batchName: string; teacherName: string; closesAt: string }[];
  flash: { kind: "notice" | "error"; text: string } | null;
  syllabus: { batchId: string; batchName: string; total: number; covered: number; plannedPercent: number; percent: number }[];
  latest: { testId: string; title: string; batchName: string; endsAt: string; score: number; max: number; rank: number; participants: number } | null;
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
  const [feedback, syllabusLib] = await Promise.all([import("@/server/feedback"), import("@/server/syllabus")]);
  const db = await getDb();
  const locale = "en" as const;
  const kids = user.role === "parent" ? await access.parentChildren(db, user.id) : [];
  const remembered = kids.find((k) => k.studentId === cookieOf(req.headers.cookie, "gc_child"))?.studentId;
  const ctx = await access.viewerContext(db, user, remembered);
  const base = { role: user.role, locale, name: user.name, kids: kids.map((k) => ({ studentId: k.studentId, name: k.name })), selectedId: ctx?.studentId ?? null, alerts: (await import("@/server/push")).pushEnabled() };
  const empty = { enrolled: false, hasChild: !!ctx, balancePaise: 0, nextDue: null, attPct: null, unread: 0, classes: [], changes: [], tests: [], fresh: [], notices: [], rate: [], syllabus: [], latest: null, flash: null };
  if (!ctx) return { props: { home: { ...base, ...empty, name: user.name } } };
  const now = new Date();
  const student = user.role === "student";
  const [classes, changes, fresh, list, fee, att, results, notices, unread, rate, plan] = await Promise.all([
    family.todaysClasses(db, ctx, now),
    family.upcomingChanges(db, ctx, now),
    student ? family.newContent(db, ctx, now) : Promise.resolve([]),
    student ? tests.studentTests(db, ctx, now) : Promise.resolve([]),
    family.feeView(db, ctx, user.id),
    attendance.attendanceByStudent(db, ctx.studentId, attendance.monthOf(todayIST(now))),
    student ? Promise.resolve([]) : tests.resultsList(db, ctx, now),
    announcements.announcementsFor(db, ctx, 5, { userId: user.id, role: user.role }),
    notifications.unreadCount(db, user.id, user.role === "parent" ? ctx.studentId : null),
    student ? feedback.feedbackDue(db, ctx, now) : Promise.resolve([]),
    syllabusLib.syllabusForBatches(db, ctx.batchIds),
  ]);
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v.slice(0, 240) : "");
  const flash = one(query.error) ? { kind: "error" as const, text: one(query.error) } : one(query.notice) ? { kind: "notice" as const, text: one(query.notice) } : null;
  // Which of the shown classes have a change this login has not opened yet (a second, indexed query only when something is unread).
  const fresh_ = unread > 0 ? await notifications.unreadOccurrenceIds(db, user.id, user.role === "parent" ? ctx.studentId : null, [...classes, ...changes].map((c) => c.id)) : new Set<string>();
  const todo = list.filter((x) => x.state === "open" || x.state === "in_progress" || x.state === "upcoming").sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()).slice(0, 3);
  const latest = results[0];
  return {
    props: {
      home: {
        ...base,
        name: ctx.name,
        enrolled: ctx.batchIds.length > 0,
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
        rate: rate.map((r) => ({ sheetId: r.sheetId, date: r.date, subject: r.subject, batchName: r.batchName, teacherName: r.teacherName, closesAt: r.closesAt.toISOString() })),
        flash,
        syllabus: plan.map((p) => ({ batchId: p.batchId, batchName: p.batchName, total: p.total, covered: p.covered, plannedPercent: p.plannedPercent, percent: p.percent })),
        latest: latest ? { testId: latest.testId, title: latest.title, batchName: latest.batchName, endsAt: latest.endsAt.toISOString(), score: latest.score, max: latest.max, rank: latest.rank, participants: latest.participants } : null,
      },
    },
  };
};

const toView = (c: Awaited<ReturnType<(typeof import("@/server/family"))["todaysClasses"]>>[number], isNew: boolean): ClassView => ({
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

/** The notes page is an App Router page, so a plain link (not next/link) is right from this zero-JS page. */
const NOTES_HREF = "/learn/notes";
const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const typeIcon = { video: PlayCircle, notes: FileText, dpp: FileText, link: Link2 } as const;

export default function HomePage({ home }: { home: Home }) {
  const t = translator(home.locale);
  const student = home.role === "student";
  const tabs = student
    ? [
        { href: "/home", label: t("tab.home"), icon: "home" as const, active: true },
        { href: "/learn", label: t("tab.learn"), icon: "learn" as const },
        { href: "/learn/tests", label: t("tab.tests"), icon: "tests" as const },
        { href: "/learn/fees", label: t("tab.fees"), icon: "fees" as const },
        { href: "/learn/attendance", label: t("tab.attendance"), icon: "attendance" as const },
      ]
    : [
        { href: "/home", label: t("tab.home"), icon: "home" as const, active: true },
        { href: "/parent/attendance", label: t("tab.attendance"), icon: "attendance" as const },
        { href: "/parent/fees", label: t("tab.fees"), icon: "fees" as const },
        { href: "/parent/results", label: t("tab.results"), icon: "results" as const },
      ];
  return (
    <>
      <Head>
        <title>{`${t("tab.home")} | Gaurav Classes`}</title>
      </Head>
      <StaticShell tabs={tabs} labels={{ signOut: t("common.signOut"), menu: t("common.menu") }}>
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
            <a href="/inbox/alerts" className="font-bold text-brand" data-testid="home-alerts-link">
              Phone alerts
            </a>
          </p>
        )}
      </StaticShell>
    </>
  );
}

function Body({ home, t }: { home: Home; t: Translate }) {
  const student = home.role === "student";
  const locale = home.locale;
  return (
    <div className="stagger space-y-6">
      {!student && home.kids.length > 1 && (
        <form method="post" action="/api/session/child" aria-label={t("parent.child")}>
          <input type="hidden" name="back" value="/home" />
          <div role="group" aria-label={t("parent.child")} className="flex flex-wrap gap-2">
            {home.kids.map((k) => (
              <button key={k.studentId} type="submit" name="child" value={k.studentId} aria-pressed={k.studentId === home.selectedId} className={`min-h-10 max-w-full truncate rounded-full border px-4 text-sm font-bold ${k.studentId === home.selectedId ? "border-brand bg-brand text-brand-fg" : "border-line bg-surface text-muted"}`}>
                {k.name}
              </button>
            ))}
          </div>
        </form>
      )}
      <div>
        <h1 className="break-words text-2xl font-extrabold tracking-tight">{student ? t("home.greeting", { name: home.name.split(" ")[0] }) : t("parent.title", { name: home.name })}</h1>
        {student && <p className="mt-1 text-sm text-muted">{t("home.sub")}</p>}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <a href={student ? "/learn/fees" : "/parent/fees"} className="block min-w-0 rounded-2xl border border-line bg-surface p-4 shadow-card" data-testid="home-fees">
          <p className="text-[11px] font-bold uppercase tracking-wide text-muted">{t("home.fees")}</p>
          {home.balancePaise <= 0 ? (
            <p className="mt-1 text-sm font-bold text-ok">{t("home.feesClear")}</p>
          ) : (
            <>
              <p className="mt-1 text-[11px] text-muted">{t("home.balance")}</p>
              <p className="tabular break-words text-xl font-extrabold text-warn">{formatINR(home.balancePaise)}</p>
              {home.nextDue && (
                <p className="mt-1 break-words text-xs text-muted">
                  {home.nextDue.overdue && <span className="font-bold text-bad">{t("home.overdue")}. </span>}
                  {t("home.nextDue", { amount: formatINR(home.nextDue.amountPaise), date: fmtDate(home.nextDue.dueOn, locale) })}
                </p>
              )}
            </>
          )}
        </a>
        <a href={student ? "/learn/attendance" : "/parent/attendance"} className="block min-w-0 rounded-2xl border border-line bg-surface p-4 shadow-card" data-testid="home-attendance">
          <p className="text-[11px] font-bold uppercase tracking-wide text-muted">{t("home.attendance")}</p>
          <p className={`tabular mt-1 text-3xl font-extrabold ${home.attPct !== null && home.attPct < LOW_ATTENDANCE_PERCENT ? "text-bad" : "text-ok"}`}>{home.attPct === null ? "-" : `${home.attPct}%`}</p>
          <div className="mt-2">
            <Bar percent={home.attPct ?? 0} tone={home.attPct !== null && home.attPct < LOW_ATTENDANCE_PERCENT ? "bad" : "ok"} label={t("home.attendance")} />
          </div>
        </a>
      </div>

      <Section title={t("home.notices")}>
        {home.notices.length === 0 ? (
          <Empty text={t("home.noNotices")} />
        ) : (
          <div className="space-y-3" data-testid="home-notices">
            {home.notices.map((n) => (
              <article key={n.id} className="rounded-2xl border border-line bg-surface p-4 shadow-card">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {n.pinned && <Badge tone="warn">{t("notice.pinned")}</Badge>}
                  {n.recipientId && !n.read && <Badge tone="brand">New</Badge>}
                  {n.category !== "general" && <Badge tone="neutral">{n.category.charAt(0).toUpperCase() + n.category.slice(1)}</Badge>}
                  <Badge tone={n.target === "all" ? "brand" : "neutral"}>{n.target === "all" ? t("notice.all") : n.target === "branch" ? t("notice.forBranch", { name: n.branchName }) : n.target === "course" ? n.programmeName : t("notice.forBatch", { name: n.batchName })}</Badge>
                </div>
                <h3 className="mt-2 break-words text-sm font-extrabold">{n.title}</h3>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted">{n.body}</p>
                <div className="mt-2 flex items-center justify-between gap-3">
                  <p className="text-[11px] text-muted">{fmtDate(n.at.slice(0, 10), locale)}</p>
                  {n.recipientId && !n.read && (
                    <form method="post" action="/api/notifications/read">
                      <input type="hidden" name="id" value={n.recipientId} />
                      <input type="hidden" name="back" value="/home" />
                      <button type="submit" className="min-h-10 px-2 text-xs font-bold text-brand" data-testid="notice-mark-read">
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

      {home.flash && (
        <p role={home.flash.kind === "error" ? "alert" : "status"} className={`rounded-2xl px-4 py-3 text-sm font-bold ${home.flash.kind === "error" ? "bg-bad-tint text-bad" : "bg-ok-tint text-ok"}`} data-testid="home-flash">
          {home.flash.text}
        </p>
      )}

      {student && home.rate.length > 0 && (
        <Section title="Rate your classes">
          <div className="space-y-3" data-testid="home-rate">
            {home.rate.map((r) => (
              <form key={r.sheetId} method="post" action="/api/feedback" className="rounded-2xl border border-line bg-surface p-4 shadow-card" data-testid="rate-form">
                <input type="hidden" name="sheetId" value={r.sheetId} />
                <input type="hidden" name="back" value="/home" />
                <p className="break-words text-sm font-extrabold">{r.subject || r.batchName}</p>
                <p className="text-xs text-muted">
                  {fmtDate(r.date, locale)} &middot; {r.batchName}
                  {r.teacherName ? ` · ${r.teacherName}` : ""}
                </p>
                <fieldset className="mt-3">
                  <legend className="sr-only">Rating from 1 to 5</legend>
                  <div className="flex flex-wrap gap-2">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <label key={n} className="relative">
                        <input type="radio" name="rating" value={n} required className="peer sr-only" />
                        <span className="grid size-11 cursor-pointer place-items-center rounded-full border border-line bg-surface text-sm font-bold text-muted peer-checked:border-brand peer-checked:bg-brand peer-checked:text-brand-fg peer-focus-visible:ring-4 peer-focus-visible:ring-brand/20">{n}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <label className="mt-3 block text-xs font-bold text-muted">
                  Comment (optional, kept anonymous)
                  <input name="comment" maxLength={300} className="mt-1 h-11 w-full rounded-lg border border-line bg-surface px-3 text-sm font-normal text-foreground" />
                </label>
                <button type="submit" className="mt-3 min-h-11 rounded-lg bg-brand px-5 text-sm font-bold text-brand-fg">
                  Send rating
                </button>
              </form>
            ))}
          </div>
        </Section>
      )}

      {home.syllabus.length > 0 && (
        <Section title="Syllabus">
          <Card className="divide-y divide-line" data-testid="home-syllabus">
            {home.syllabus.map((p) => (
              <div key={p.batchId} className="px-4 py-3" data-testid="syllabus-line">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="min-w-0 truncate text-sm font-semibold">{p.batchName}</p>
                  <p className="tabular text-sm font-extrabold">{p.percent}%</p>
                </div>
                <div className="mt-2">
                  <Bar percent={p.percent} tone="ok" label={`${p.batchName} syllabus covered`} />
                </div>
                <p className="mt-1 text-xs text-muted">
                  {p.covered} of {p.total} units covered; the plan expects {p.plannedPercent}% by today.
                </p>
              </div>
            ))}
          </Card>
        </Section>
      )}

      <Section title={t("home.classesToday")} badge={home.unread > 0 ? { href: "/inbox", label: t("home.inboxUnread", { n: home.unread >= 100 ? "99+" : home.unread }) } : undefined}>
        {home.unread > 0 && (
          <form method="post" action="/api/notifications/read" className="mb-2 flex items-center justify-between gap-3 rounded-2xl border border-brand/30 bg-brand-tint px-4 py-3" data-testid="home-inbox">
            <a href="/inbox" className="text-sm font-bold text-brand">
              {t("home.inbox")}
            </a>
            <input type="hidden" name="all" value="1" />
            <input type="hidden" name="back" value="/home" />
            <button type="submit" className="min-h-10 rounded-lg border border-brand/40 bg-surface px-3 text-sm font-bold text-brand">
              {t("home.markRead")}
            </button>
          </form>
        )}
        {home.classes.length === 0 ? <Empty text={t("home.noClasses")} /> : <Card className="divide-y divide-line" data-testid="today-classes">{home.classes.map((c) => <ClassLine key={c.id} c={c} locale={locale} t={t} />)}</Card>}
      </Section>
      {home.changes.length > 0 && (
        <Section title={t("home.changesTitle")}>
          <Card className="divide-y divide-line" data-testid="schedule-changes">
            {home.changes.map((c) => (
              <ClassLine key={c.id} c={c} locale={locale} showDate t={t} />
            ))}
          </Card>
        </Section>
      )}

      {student ? (
        <>

          <Section title={t("home.tests")} more={{ href: "/learn/tests", label: t("home.seeAll") }}>
            {home.tests.length === 0 ? (
              <Empty text={t("home.noTests")} />
            ) : (
              <div className="space-y-3">
                {home.tests.map((x) => (
                  <TestCard key={x.id} test={{ ...x, batchId: "", startsAt: new Date(x.startsAt), endsAt: new Date(x.endsAt), attemptId: null }} href={`/learn/tests/${x.id}`} t={t} locale={locale} />
                ))}
              </div>
            )}
          </Section>

          <a href={NOTES_HREF} className="block rounded-2xl border border-line bg-surface p-4 shadow-card" data-testid="home-notes">
            <p className="text-sm font-extrabold">{t("home.myNotes")}</p>
            <p className="mt-0.5 text-sm text-muted">{t("home.myNotesBody")}</p>
          </a>

          <Section title={t("home.newContent")} more={{ href: "/learn", label: t("home.seeAll") }}>
            {home.fresh.length === 0 ? (
              <Empty text={t("home.noContent")} />
            ) : (
              <Card className="divide-y divide-line">
                {home.fresh.map((c) => {
                  const Icon = typeIcon[c.type];
                  return (
                    <a key={c.id} href={`/learn/item/${c.id}`} className="flex min-h-14 items-center gap-3 px-4 py-3">
                      <Icon className="size-5 shrink-0 text-brand" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{c.title}</span>
                        <span className="block truncate text-xs text-muted">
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
        </>
      ) : (
        <Section title={t("parent.latest")} more={{ href: "/parent/results", label: t("home.seeAll") }}>
          {home.latest ? (
            <a href={`/parent/results/${home.latest.testId}`} className="block rounded-2xl border border-line bg-surface p-4 shadow-card">
              <p className="break-words font-bold">{home.latest.title}</p>
              <p className="truncate text-xs text-muted">{home.latest.batchName}</p>
              <div className="mt-3 flex items-end justify-between gap-3">
                <p className="tabular text-2xl font-extrabold">
                  {fmtMarks(home.latest.score)}
                  <span className="text-sm font-semibold text-muted"> / {fmtMarks(home.latest.max)}</span>
                </p>
                <Badge tone="brand">{t("result.rankOf", { rank: home.latest.rank, n: home.latest.participants })}</Badge>
              </div>
            </a>
          ) : (
            <Empty text={t("parent.noResult")} />
          )}
        </Section>
      )}
    </div>
  );
}

const BADGE_TONE: Record<string, "bad" | "warn" | "brand"> = { cancelled: "bad", moved_away: "warn", moved: "brand", extra: "brand", substitute: "warn", room: "warn" };

/** One class: time, subject, batch/room/teacher and a badge for every change. A cancelled or moved-away class stays visible, struck through. */
function ClassLine({ c, locale, showDate, t }: { c: ClassView; locale: Locale; showDate?: boolean; t: Translate }) {
  return (
    <div className="flex items-start gap-3 px-4 py-3" data-status={c.live ? "live" : "off"}>
      <p className={`tabular w-[5.5rem] shrink-0 text-sm font-extrabold ${c.live ? "text-brand" : "text-muted line-through"}`}>
        {hm(c.startMin)}
        <span className="font-semibold text-muted"> - </span>
        {hm(c.endMin)}
      </p>
      <div className="min-w-0 flex-1">
        <p className={`truncate text-sm font-semibold ${c.live ? "" : "text-muted line-through"}`}>{c.subject || c.batchName}</p>
        <p className="truncate text-xs text-muted">
          {showDate ? `${fmtDate(c.date, locale)} · ` : ""}
          {c.batchName}
          {c.room ? ` · ${c.room}` : ""}
          {c.live && c.teacherName ? ` · ${c.teacherName}` : ""}
        </p>
        {(c.badges.length > 0 || c.isNew) && (
          <p className="mt-1 flex flex-wrap gap-1.5">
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

const Empty = ({ text }: { text: string }) => <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">{text}</p>;

function Section({ title, more, badge, children }: { title: string; more?: { href: string; label: string }; badge?: { href: string; label: string }; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-extrabold">
          {title}
          {badge && (
            <a href={badge.href} className="ml-2 inline-flex items-center rounded-full bg-brand px-2.5 py-0.5 align-middle text-xs font-bold text-brand-fg" data-testid="home-unread">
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
