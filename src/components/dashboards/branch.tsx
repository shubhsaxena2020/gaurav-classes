import Link from "@/components/ui/link";
import { CalendarDays, ChevronDown, CalendarOff, ClipboardCheck, ClipboardX, Inbox, IndianRupee, MessageCircle, Wallet } from "lucide-react";
import { buttonClass } from "@/components/ui/button-class";
import { StatTile } from "@/components/ui/stat-tile";
import { Table, Td, Th } from "@/components/ui/table";
import { addDays, formatDate, formatINR } from "@/lib/money";
import { waLink } from "@/lib/whatsapp";
import { countPendingRequests } from "@/server/admissions";
import { classesOn, dayOps, unmarkedClasses, upcomingClosures, collectionsTrend } from "@/server/dashboards";
import { duesPage, feeSummary, totalDues } from "@/server/fees";
import { pendingRequestCount } from "@/server/requests";
import { formatHm } from "@/server/timetable";
import { TrendChart } from "./charts";
import { ClassItem, DashCard, SoftEmpty, inrCompact } from "./parts";
import { getDb, prepareToday, type DashCtx } from "./context";

function Tile({ href, ...p }: { href: string } & React.ComponentProps<typeof StatTile>) {
  return (
    <Link href={href} prefetch={false} className="block rounded-xl focus-visible:outline-2" data-testid={`tile-${p.label.toLowerCase().replace(/[^a-z]+/g, "-")}`}>
      <StatTile {...p} className="h-full" />
    </Link>
  );
}

/** Branch admin: the day in four numbers. */
export async function BranchKpis({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const { scope, today } = ctx;
  await prepareToday(ctx);
  const [ops, todayFees, monthFees, dues, admissions, requests] = await Promise.all([
    dayOps(db, scope, today),
    feeSummary(db, scope, { from: today, to: today }),
    feeSummary(db, scope, { from: `${today.slice(0, 7)}-01`, to: today }),
    totalDues(db, scope),
    countPendingRequests(db, scope),
    pendingRequestCount(db, scope),
  ]);
  return (
    <section aria-label="Key numbers" className="stagger grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile href="/fees/payments" label="Collected today" value={Math.round(todayFees.collectedPaise / 100)} inr hint={`${inrCompact(monthFees.collectedPaise)} this month`} icon={<IndianRupee aria-hidden />} tone="ok" />
      <Tile href="/fees/dues" label="Overdue fees" value={Math.round(dues.overduePaise / 100)} inr hint={`${formatINR(dues.balancePaise)} outstanding`} icon={<Wallet aria-hidden />} tone={dues.overduePaise > 0 ? "bad" : "ok"} />
      <Tile href="/attendance" label="Classes marked" value={`${ops.marked} of ${ops.running}`} hint={ops.running ? (ops.pending ? `${ops.pending} still to mark${ops.cancelled || ops.moved ? `, ${ops.cancelled} cancelled, ${ops.moved} moved` : ""}` : "All marked") : "No classes today"} icon={<ClipboardCheck aria-hidden />} tone={ops.pending ? "bad" : "ok"} />
      <Tile href={admissions ? "/admissions" : "/approvals"} label="Waiting for you" value={admissions + requests} hint={`${admissions} admission${admissions === 1 ? "" : "s"}, ${requests} request${requests === 1 ? "" : "s"}`} icon={<Inbox aria-hidden />} tone="brand" />
    </section>
  );
}

/** Today's classes in the branch with their attendance state; an unmarked live class gets a Mark button straight to its sheet. */
export async function BranchToday({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  await prepareToday(ctx);
  const rows = await classesOn(db, ctx.scope, ctx.today, 40);
  const active = rows.filter(c => !["cancelled", "rescheduled"].includes(c.status));
  const next = active.find(c => c.endMin > ctx.nowMin);
  const shown = rows.slice(0, 10);
  return (
    <details className="group rounded-2xl border border-line bg-surface" data-testid="branch-today-section">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:text-brand [&::-webkit-details-marker]:hidden">
        <CalendarDays className="size-5 shrink-0 text-brand" aria-hidden />
        <span className="min-w-0 flex-1 items-center gap-4 sm:flex">
          <strong>Today&apos;s classes</strong>
          <span className="block text-sm text-muted">{next
            ? [next.startMin <= ctx.nowMin ? "Now" : "Next", formatHm(next.startMin) + " – " + formatHm(next.endMin), next.batchName, next.subject, next.room].filter(Boolean).join(" · ")
            : active.length ? "Finished for today" : "No classes scheduled"}</span>
        </span>
        <ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="border-t border-line" data-testid="branch-today">
      {shown.length ? (
        <>
          <ul className="divide-y divide-line">
            {shown.map((c) => (
              <ClassItem key={c.id} c={c} action={<Link href={`/attendance/${c.batchId}?date=${ctx.today}&class=${c.id}`} prefetch={false} className={buttonClass("secondary", "sm")}>Mark</Link>} />
            ))}
          </ul>
          <Link href="/timetable" className="block border-t border-line px-4 py-3 text-sm font-semibold text-brand">View full timetable →</Link>
        </>
      ) : (
        <div className="px-4 pb-4">
          <SoftEmpty text="No classes today. Weekly slots on the timetable show up here each morning." action={{ href: "/timetable", label: "Open the timetable" }} />
        </div>
      )}
      </div>
    </details>
  );
}

/** The most overdue students, each with one-tap follow-up: collect a payment, or send the guardian a WhatsApp reminder. */
export async function BranchDues({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const page = await duesPage(db, ctx.scope, { sort: "overdue", onlyOverdue: true, today: ctx.today }, 6);
  return (
    <DashCard title="Overdue fees" href="/fees/dues" linkLabel="All dues" flush testId="branch-dues">
      {page.rows.length ? (
        <div className="px-3 pb-3">
          <Table>
            <thead>
              <tr>
                <Th>Student</Th>
                <Th>Batch</Th>
                <Th className="text-right">Overdue</Th>
                <Th>Late by</Th>
                <Th>Follow up</Th>
              </tr>
            </thead>
            <tbody>
              {page.rows.map((r) => {
                const wa = waLink(r.guardianPhone || r.studentPhone, `Namaste. This is a gentle reminder from Gaurav Classes: ${r.studentName} has ${formatINR(r.overduePaise)} fee overdue. Please pay at the centre or reply here for help.`);
                return (
                  <tr key={r.enrolmentId} data-testid="dues-row">
                    <Td label="Student" className="font-semibold">{r.studentName}</Td>
                    <Td label="Batch" className="text-muted">{r.batchName}</Td>
                    <Td label="Overdue" className="tabular text-right font-bold text-bad">{formatINR(r.overduePaise)}</Td>
                    <Td label="Late by">{r.daysOverdue ? `${r.daysOverdue} days` : "-"}</Td>
                    <Td label="Follow up">
                      <span className="flex flex-wrap gap-2">
                        <Link href={`/fees/collect?enrolment=${r.enrolmentId}`} prefetch={false} className={buttonClass("secondary", "sm")}>
                          Collect
                        </Link>
                        {wa && (
                          <a href={wa} target="_blank" rel="noopener noreferrer" className={buttonClass("ghost", "sm")} aria-label={`WhatsApp reminder to ${r.studentName}'s guardian`}>
                            <MessageCircle className="size-3.5" aria-hidden /> Remind
                          </a>
                        )}
                      </span>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </div>
      ) : (
        <div className="px-4 pb-4">
          <SoftEmpty text="No overdue fees." action={{ href: "/fees/collect", label: "Collect a payment" }} />
        </div>
      )}
    </DashCard>
  );
}

/** The queue: new admissions and requests to decide, classes nobody marked, and closures coming up. */
export async function BranchQueue({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const { scope, today, nowMin } = ctx;
  await prepareToday(ctx);
  const [admissions, requests, unmarked, closures] = await Promise.all([
    countPendingRequests(db, scope),
    pendingRequestCount(db, scope),
    unmarkedClasses(db, scope, { from: addDays(today, -3), to: today, today, nowMin, limit: 4 }),
    upcomingClosures(db, scope, today, 30, 4),
  ]);
  return (
    <section aria-label="Queue" className="stagger grid gap-4 lg:grid-cols-3">
      <DashCard title="Waiting for a decision" testId="branch-waiting">
        <ul className="-my-1 divide-y divide-line">
          <li>
            <Link href="/admissions" prefetch={false} className="flex min-h-12 items-center justify-between gap-3 py-2.5 text-sm font-semibold hover:text-brand">
              <span className="flex items-center gap-2"><Inbox className="size-4 text-muted" aria-hidden /> Admission requests</span>
              <span className={admissions ? "text-[13px] text-foreground" : "text-[13px] text-muted"}>{admissions || "None"}</span>
            </Link>
          </li>
          <li>
            <Link href="/approvals" prefetch={false} className="flex min-h-12 items-center justify-between gap-3 py-2.5 text-sm font-semibold hover:text-brand">
              <span className="flex items-center gap-2"><ClipboardCheck className="size-4 text-muted" aria-hidden /> Leave, certificate and other requests</span>
              <span className={requests ? "text-[13px] text-foreground" : "text-[13px] text-muted"}>{requests || "None"}</span>
            </Link>
          </li>
        </ul>
      </DashCard>
      <DashCard title="Attendance not saved" href="/attendance" linkLabel="Attendance" testId="branch-unmarked">
        {unmarked.total ? (
          <ul className="-my-1 divide-y divide-line">
            {unmarked.rows.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-2.5">
                <ClipboardX className="size-4 shrink-0 text-bad" aria-hidden />
                <div className="min-w-0 flex-1">
                  <Link href={`/attendance/${c.batchId}?date=${c.date}&class=${c.id}`} prefetch={false} className="block truncate text-sm font-semibold hover:text-brand">
                    {c.subject || c.batchName}
                  </Link>
                  <p className="truncate text-xs text-muted">
                    {formatDate(c.date)} · {formatHm(c.startMin)} · {c.batchName}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <SoftEmpty text="Every finished class in the last three days has its attendance." />
        )}
      </DashCard>
      <DashCard title="Upcoming closures" href="/timetable/closures" linkLabel="Calendar" testId="branch-closures">
        {closures.length ? (
          <ul className="-my-1 divide-y divide-line">
            {closures.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-2.5">
                <CalendarOff className="size-4 shrink-0 text-warn" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{c.title}</p>
                  <p className="truncate text-xs text-muted">
                    {c.dateFrom === c.dateTo ? formatDate(c.dateFrom) : `${formatDate(c.dateFrom)} to ${formatDate(c.dateTo)}`}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <SoftEmpty text="No holidays or closures in the next 30 days." action={{ href: "/timetable/closures", label: "Add a closure" }} />
        )}
      </DashCard>
    </section>
  );
}

/** A 14-day collections line for the centre. */
export async function BranchCollections({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const pts = await collectionsTrend(db, ctx.scope, ctx.today, 14);
  const total = pts.reduce((a, p) => a + p.value, 0);
  return (
    <DashCard title="Collections, last 14 days" href="/reports" linkLabel="Reports" testId="branch-collections">
      <p className="tabular -mt-1 mb-2 font-[family-name:var(--font-display)] text-2xl font-bold">{formatINR(total)}</p>
      <TrendChart points={pts} label="Collections per day, last 14 days" format={(v) => formatINR(v)} color="var(--ok)" height={104} />
    </DashCard>
  );
}
