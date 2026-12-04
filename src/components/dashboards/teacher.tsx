import Link from "@/components/ui/link";
import { ClipboardCheck, ClipboardList, Inbox, MessageSquareText, Star } from "lucide-react";
import { Badge } from "@/components/ui";
import { buttonClass } from "@/components/ui/button-class";
import { StatTile } from "@/components/ui/stat-tile";
import { Table, Td, Th } from "@/components/ui/table";
import { Bar } from "@/components/ui-parts";
import { addDays, formatDate } from "@/lib/money";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { classesOn, batchesWithAttendance, noticesPostedBy, testsNeedingWork, unmarkedClasses } from "@/server/dashboards";
import { teacherFeedback } from "@/server/feedback";
import { pendingRequestCount } from "@/server/requests";
import { syllabusForBatches } from "@/server/syllabus";
import { formatHm } from "@/server/timetable";
import { ClassItem, DashCard, SoftEmpty } from "./parts";
import { getDb, prepareToday, type DashCtx } from "./context";

const markHref = (c: { batchId: string; id: string }, date: string) => `/attendance/${c.batchId}?date=${date}&class=${c.id}`;

/** Four numbers for the teacher's day. */
export async function TeacherKpis({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const { scope, today, nowMin } = ctx;
  await prepareToday(ctx);
  const [classes, unmarked, requests, feedback] = await Promise.all([
    classesOn(db, scope, today, 40),
    unmarkedClasses(db, scope, { from: addDays(today, -7), to: today, today, nowMin, limit: 1 }),
    pendingRequestCount(db, scope),
    teacherFeedback(db, scope.userId, 30),
  ]);
  const live = classes.filter((c) => !["cancelled", "rescheduled"].includes(c.status));
  const rated = feedback.filter((g) => g.average !== null);
  const responses = rated.reduce((a, g) => a + g.count, 0);
  const avg = responses ? Math.round((rated.reduce((a, g) => a + (g.average ?? 0) * g.count, 0) / responses) * 10) / 10 : null;
  return (
    <section aria-label="Key numbers" className="stagger grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
      <StatTile label="Classes today" value={live.length} hint={`${live.filter((c) => c.marked).length} marked`} icon={<ClipboardCheck className="size-[18px]" aria-hidden />} tone="brand" />
      <Link href="/attendance" prefetch={false} className="block rounded-xl">
        <StatTile label="Still to mark" value={unmarked.total} hint={unmarked.total ? "Finished classes without attendance" : "You are all caught up"} icon={<ClipboardList className="size-[18px]" aria-hidden />} tone={unmarked.total ? "bad" : "ok"} className="h-full" />
      </Link>
      <Link href="/approvals" prefetch={false} className="block rounded-xl">
        <StatTile label="Requests waiting" value={requests} hint={requests ? "Leave and correction requests" : "Nothing waiting"} icon={<Inbox className="size-[18px]" aria-hidden />} tone="accent" className="h-full" />
      </Link>
      <Link href="/feedback" prefetch={false} className="block rounded-xl">
        <StatTile label="Class rating" value={avg === null ? "-" : `${avg} / 5`} hint={avg === null ? "Not enough ratings yet" : `${responses} ratings, last 30 days`} icon={<Star className="size-[18px]" aria-hidden />} tone="ok" className="h-full" />
      </Link>
    </section>
  );
}

/** Today's classes, each with a Mark attendance button until its sheet is saved. */
export async function TeacherToday({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  await prepareToday(ctx);
  const rows = await classesOn(db, ctx.scope, ctx.today, 20);
  return (
    <DashCard title="Today's classes" href="/timetable" linkLabel="My timetable" flush testId="teacher-today">
      {rows.length ? (
        <ul className="divide-y divide-line">
          {rows.map((c) => {
            const late = !c.marked && c.endMin <= ctx.nowMin;
            return (
              <ClassItem
                key={c.id}
                c={c}
                action={
                  <Link href={markHref(c, ctx.today)} prefetch={false} className={buttonClass(late ? "accent" : "primary", "sm")} data-testid="mark-attendance">
                    Mark attendance
                  </Link>
                }
              />
            );
          })}
        </ul>
      ) : (
        <div className="px-4 pb-4">
          <SoftEmpty text="No classes on your timetable today." action={{ href: "/timetable", label: "See your week" }} />
        </div>
      )}
    </DashCard>
  );
}

/** What is waiting on this teacher: past classes with no attendance, tests that are open or have results to publish, requests. */
export async function TeacherPending({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const { scope, today, nowMin } = ctx;
  await prepareToday(ctx);
  const [unmarked, tests, requests] = await Promise.all([
    unmarkedClasses(db, scope, { from: addDays(today, -7), to: today, today, nowMin, limit: 4 }),
    testsNeedingWork(db, scope, new Date(), 4),
    pendingRequestCount(db, scope),
  ]);
  const empty = !unmarked.total && !tests.length && !requests;
  return (
    <DashCard title="Needs attention" testId="teacher-pending">
      {empty ? (
        <SoftEmpty text="Nothing is waiting on you." />
      ) : (
        <ul className="-my-1 divide-y divide-line">
          {unmarked.rows.map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2.5" data-testid="pending-unmarked">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{c.subject || c.batchName}</p>
                <p className="truncate text-xs text-muted">
                  {c.date === today ? "Today" : formatDate(c.date)} · {formatHm(c.startMin)} · attendance not marked
                </p>
              </div>
              <Link href={markHref(c, c.date)} prefetch={false} className={buttonClass("secondary", "sm")}>
                Mark
              </Link>
            </li>
          ))}
          {unmarked.total > unmarked.rows.length && <li className="py-2.5 text-xs text-muted">and {unmarked.total - unmarked.rows.length} more classes without attendance</li>}
          {tests.map((t) => (
            <li key={t.id} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{t.title}</p>
                <p className="truncate text-xs text-muted">
                  {t.batchName} · {t.phase === "open" ? `open, ${t.attempts} submitted` : t.phase === "upcoming" ? `starts ${formatDate(t.startsAt.toISOString().slice(0, 10))}` : `closed, ${t.attempts} submitted`}
                </p>
              </div>
              <Link href={`/tests/${t.id}`} prefetch={false} className={buttonClass("secondary", "sm")}>
                {t.phase === "closed" ? "Publish results" : "Open"}
              </Link>
            </li>
          ))}
          {requests > 0 && (
            <li className="flex items-center gap-3 py-2.5">
              <p className="min-w-0 flex-1 text-sm font-semibold">{requests} request{requests === 1 ? "" : "s"} from students and parents</p>
              <Link href="/approvals" prefetch={false} className={buttonClass("secondary", "sm")}>
                Review
              </Link>
            </li>
          )}
        </ul>
      )}
    </DashCard>
  );
}

/** The teacher's batches: students, this month's attendance, syllabus progress and whether today is marked. */
export async function TeacherBatches({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const { rows, total } = await batchesWithAttendance(db, ctx.scope, ctx.today, 12);
  const plans = await syllabusForBatches(db, rows.map((r) => r.batchId));
  const plan = new Map(plans.map((p) => [p.batchId, p]));
  return (
    <DashCard title="My batches" href="/batches" linkLabel={total > rows.length ? `All ${total}` : "Batches"} flush testId="teacher-batches">
      {rows.length ? (
        <div className="px-3 pb-3">
          <Table>
            <thead>
              <tr>
                <Th>Batch</Th>
                <Th className="text-right">Students</Th>
                <Th>Attendance this month</Th>
                <Th>Syllabus</Th>
                <Th>Today</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((b) => {
                const p = plan.get(b.batchId);
                return (
                  <tr key={b.batchId} data-testid="teacher-batch-row">
                    <Td label="Batch" className="font-semibold">
                      <Link href={`/attendance/${b.batchId}/report`} prefetch={false} className="hover:text-brand">{b.batchName}</Link>
                    </Td>
                    <Td label="Students" className="tabular text-right">{b.students}</Td>
                    <Td label="Attendance">
                      {b.attendancePct === null ? (
                        <span className="text-muted">No classes yet</span>
                      ) : (
                        <span className="flex min-w-32 items-center gap-2">
                          <span className="w-12 shrink-0 text-sm font-bold tabular">{b.attendancePct}%</span>
                          <Bar percent={b.attendancePct} tone={b.attendancePct < LOW_ATTENDANCE_PERCENT ? "bad" : "ok"} label={`${b.batchName} attendance`} />
                        </span>
                      )}
                    </Td>
                    <Td label="Syllabus">
                      {p ? (
                        <span className="flex min-w-32 items-center gap-2">
                          <span className="w-12 shrink-0 text-sm font-bold tabular">{p.percent}%</span>
                          <Bar percent={p.percent} tone={p.behind ? "warn" : "ok"} label={`${b.batchName} syllabus`} />
                        </span>
                      ) : (
                        <Link href="/syllabus" prefetch={false} className="text-xs font-bold text-brand">Add a plan</Link>
                      )}
                    </Td>
                    <Td label="Today">{b.markedToday ? <span className="text-muted">Marked</span> : <span className="text-muted">-</span>}</Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </div>
      ) : (
        <div className="px-4 pb-4">
          <SoftEmpty text="You are not assigned to a batch yet. Ask your branch admin to add you." />
        </div>
      )}
    </DashCard>
  );
}

/** Recent session feedback ratings (anonymous aggregates) and the notices this teacher posted with how many recipients opened them. */
export async function TeacherVoices({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const [groups, notices] = await Promise.all([teacherFeedback(db, ctx.scope.userId, 30), noticesPostedBy(db, ctx.scope.userId, 4)]);
  return (
    <section aria-label="Feedback and notices" className="stagger grid gap-4 lg:grid-cols-2">
      <DashCard title="Class ratings" href="/feedback" linkLabel="Details" testId="teacher-feedback">
        {groups.length ? (
          <ul className="-my-1 divide-y divide-line">
            {groups.slice(0, 5).map((g) => (
              <li key={`${g.batchId}-${g.subject}`} className="flex items-center gap-3 py-2.5">
                <MessageSquareText className="size-4 shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{g.subject || g.batchName}</p>
                  <p className="truncate text-xs text-muted">{g.batchName} · {g.count} rating{g.count === 1 ? "" : "s"}</p>
                </div>
                {g.average === null ? <Badge>Held until 3 ratings</Badge> : <Badge tone={g.average >= 4 ? "ok" : g.average >= 3 ? "warn" : "bad"}>{g.average} / 5</Badge>}
              </li>
            ))}
          </ul>
        ) : (
          <SoftEmpty text="No ratings yet. Students can rate a class for 48 hours after it is marked." />
        )}
      </DashCard>
      <DashCard title="Notices I posted" href="/announcements" linkLabel="Announcements" testId="teacher-notices">
        {notices.length ? (
          <ul className="-my-1 divide-y divide-line">
            {notices.map((n) => {
              const rec = (n.counts?.students.recipients ?? 0) + (n.counts?.parents.recipients ?? 0);
              const opened = (n.counts?.students.opened ?? 0) + (n.counts?.parents.opened ?? 0);
              return (
                <li key={n.id} className="flex items-center gap-3 py-2.5" data-testid="teacher-notice">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{n.title}</p>
                    <p className="truncate text-xs text-muted">{n.target} · {formatDate(n.createdAt.toISOString().slice(0, 10))}</p>
                  </div>
                  <Badge tone={rec && opened >= rec ? "ok" : "neutral"}>{rec ? `${opened} of ${rec} read` : "No logins"}</Badge>
                </li>
              );
            })}
          </ul>
        ) : (
          <SoftEmpty text="You have not posted a notice yet." action={{ href: "/announcements", label: "Post a notice to a batch" }} />
        )}
      </DashCard>
    </section>
  );
}
