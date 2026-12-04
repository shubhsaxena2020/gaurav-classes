import Link from "@/components/ui/link";
import { addDays, formatDate, formatINR } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { CalEvent, CalKind } from "@/server/calendar";
import type { OccurrenceRow } from "@/server/occurrences";
import type { Statement } from "@/server/ledger";
import type { Progress } from "@/server/progress";
import { Badge, Card, EmptyState } from "@/components/ui";
import { Table, Td, Th } from "@/components/ui/table";

const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const dayName = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { ...o, timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

// ---------------------------------------------------------------------------------------------
// Month calendar (server-rendered, no client script)
// ---------------------------------------------------------------------------------------------
const KIND: Record<CalKind, { label: string; chip: string }> = {
  class: { label: "Class", chip: "bg-brand-tint text-brand" },
  test: { label: "Test", chip: "bg-warn-tint text-warn" },
  closure: { label: "Holiday", chip: "bg-bad-tint text-bad" },
  notice: { label: "Notice", chip: "bg-surface-2 text-muted ring-1 ring-inset ring-line" },
  homework: { label: "Homework", chip: "bg-ok-tint text-ok" },
};

const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split("-").map(Number);
  const k = y * 12 + (mo - 1) + n;
  return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;
};

function Chip({ e }: { e: CalEvent }) {
  const body = (
    <span className={cn("block truncate rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-tight", KIND[e.kind].chip, e.off && "line-through opacity-70")} title={`${e.title}. ${e.detail}`}>
      {e.title}
    </span>
  );
  return e.href ? <Link href={e.href} prefetch={false}>{body}</Link> : body;
}

export function MonthCalendar({ month, today, events, basePath = "/calendar", extra = "" }: { month: string; today: string; events: CalEvent[]; basePath?: string; extra?: string }) {
  const first = `${month}-01`;
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`)];
  while (cells.length % 7) cells.push(null);
  const by = new Map<string, CalEvent[]>();
  for (const e of events) by.set(e.date, [...(by.get(e.date) ?? []), e]);
  const href = (m: string) => `${basePath}?month=${m}${extra}`;
  const withEvents = [...by.keys()].sort();
  return (
    <div data-testid="month-calendar">
      <nav aria-label="Month" className="mb-4 flex flex-wrap items-center gap-2">
        <Link href={href(shiftMonth(month, -1))} prefetch={false} className="press inline-flex h-10 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold hover:bg-surface-2">Previous</Link>
        <h2 className="min-w-36 text-center text-base font-bold" aria-live="polite">{dayName(first, { month: "long", year: "numeric" })}</h2>
        <Link href={href(shiftMonth(month, 1))} prefetch={false} className="press inline-flex h-10 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold hover:bg-surface-2">Next</Link>
        <Link href={href(today.slice(0, 7))} prefetch={false} className="press ml-auto inline-flex h-10 items-center rounded-lg px-3 text-sm font-bold text-brand hover:underline">This month</Link>
      </nav>
      <ul className="mb-3 flex flex-wrap gap-2 text-xs" aria-label="Key">
        {(Object.keys(KIND) as CalKind[]).map((k) => (
          <li key={k} className={cn("rounded-md px-2 py-0.5 font-semibold", KIND[k].chip)}>{KIND[k].label}</li>
        ))}
      </ul>
      <div className="hidden overflow-hidden rounded-2xl border border-line bg-surface shadow-card md:block" role="grid" aria-label={`Calendar for ${dayName(first, { month: "long", year: "numeric" })}`}>
        <div role="row" className="grid grid-cols-7 border-b border-line bg-surface-2 text-xs font-bold text-muted">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <div key={d} role="columnheader" className="px-2 py-2">{d}</div>
          ))}
        </div>
        {Array.from({ length: cells.length / 7 }, (_, r) => (
          <div key={r} role="row" className="grid grid-cols-7">
            {cells.slice(r * 7, r * 7 + 7).map((d, i) => {
              const ev = d ? (by.get(d) ?? []) : [];
              return (
                <div
                  key={i}
                  role="gridcell"
                  tabIndex={d ? 0 : -1}
                  aria-label={d ? `${dayName(d, { weekday: "long", day: "numeric", month: "long" })}: ${ev.length ? ev.map((e) => `${KIND[e.kind].label} ${e.title}`).join(", ") : "nothing scheduled"}` : undefined}
                  className={cn("min-h-28 border-b border-r border-line/70 p-1.5 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand", !d && "bg-surface-2/50", d === today && "bg-brand-tint/50")}
                >
                  {d && (
                    <>
                      <p className={cn("mb-1 text-xs font-bold", d === today ? "text-brand" : "text-muted")}>{Number(d.slice(8))}</p>
                      <div className="space-y-1">
                        {ev.slice(0, 3).map((e, k) => (
                          <Chip key={k} e={e} />
                        ))}
                        {ev.length > 3 && <p className="px-1 text-[11px] font-semibold text-muted">+{ev.length - 3} more</p>}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="md:hidden" data-testid="calendar-agenda">
        {!withEvents.length ? (
          <EmptyState title="Nothing scheduled this month" />
        ) : (
          <ol className="space-y-3">
            {withEvents.map((d) => (
              <li key={d} className={cn("rounded-2xl border bg-surface p-3 shadow-card", d === today ? "border-brand/50" : "border-line")}>
                <p className={cn("mb-2 text-sm font-extrabold", d === today && "text-brand")}>{dayName(d, { weekday: "short", day: "numeric", month: "short" })}{d === today && " (today)"}</p>
                <ul className="space-y-1.5">
                  {by.get(d)!.map((e, k) => (
                    <li key={k} className={cn("rounded-lg px-2.5 py-1.5 text-sm", KIND[e.kind].chip, e.off && "opacity-70")}>
                      <span className={cn("font-bold", e.off && "line-through")}>{e.title}</span>
                      <span className="block text-xs">{e.detail}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Week timetable grid
// ---------------------------------------------------------------------------------------------
export function WeekGrid({ monday, today, rows, basePath = "/calendar/week", extra = "", showTeacher = true }: { monday: string; today: string; rows: OccurrenceRow[]; basePath?: string; extra?: string; showTeacher?: boolean }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const go = (d: string) => `${basePath}?date=${d}${extra}`;
  return (
    <div data-testid="week-grid">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <form method="get" action={basePath} className="flex items-end gap-2">
          {extra.startsWith("&batch=") && <input type="hidden" name="batch" value={extra.slice(7)} />}
          <label className="text-xs font-semibold text-muted">
            Go to a date
            <input type="date" name="date" defaultValue={monday} className="mt-1 block h-10 rounded-lg border border-line bg-surface px-3 text-sm text-foreground" />
          </label>
          <button type="submit" className="press h-10 rounded-lg bg-brand px-4 text-sm font-bold text-brand-fg">Go</button>
        </form>
        <Link href={go(addDays(monday, -7))} prefetch={false} className="press inline-flex h-10 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold hover:bg-surface-2">Previous week</Link>
        <Link href={go(addDays(monday, 7))} prefetch={false} className="press inline-flex h-10 items-center rounded-lg border border-line bg-surface px-3 text-sm font-semibold hover:bg-surface-2">Next week</Link>
        <Link href={go(today)} prefetch={false} className="press inline-flex h-10 items-center px-2 text-sm font-bold text-brand hover:underline">This week</Link>
        <p className="ml-auto text-sm font-semibold text-muted">{formatDate(monday)} to {formatDate(addDays(monday, 6))}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        {days.map((d) => {
          const list = rows.filter((r) => r.date === d);
          return (
            <section key={d} aria-label={dayName(d, { weekday: "long", day: "numeric", month: "long" })} className={cn("min-w-0 rounded-2xl border bg-surface p-3 shadow-card", d === today ? "border-brand ring-1 ring-brand/40" : "border-line")} data-testid={d === today ? "week-today" : undefined}>
              <h3 className={cn("mb-2 text-sm font-extrabold", d === today && "text-brand")}>{dayName(d, { weekday: "short", day: "numeric", month: "short" })}{d === today && <span className="ml-1 text-xs font-semibold">today</span>}</h3>
              {!list.length ? (
                <p className="text-xs text-muted">No classes.</p>
              ) : (
                <ul className="space-y-2">
                  {list.map((o) => (
                    <li key={o.id} className={cn("rounded-xl border p-2 text-xs", o.live ? "border-line bg-surface-2/60" : "border-bad/30 bg-bad-tint/50")} data-testid={o.live ? "week-class" : "week-class-off"}>
                      <p className="tabular font-bold">{hm(o.startMin)}-{hm(o.endMin)}</p>
                      <p className={cn("break-words text-sm font-bold", !o.live && "line-through")}>{o.subject || o.batchName}</p>
                      <p className="break-words text-muted">{o.batchName}{o.room ? ` · ${o.room}` : ""}{showTeacher && o.teacherName ? ` · ${o.teacherName}` : ""}</p>
                      {o.badges.length > 0 && (
                        <p className="mt-1 flex flex-wrap gap-1">
                          {o.badges.map((b, k) => (
                            <Badge key={k} tone={b.kind === "cancelled" || b.kind === "moved_away" ? "bad" : "warn"}>{b.text}</Badge>
                          ))}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Fee statement
// ---------------------------------------------------------------------------------------------
const STATUS_TONE = { paid: "ok", partial: "warn", due: "neutral", overdue: "bad" } as const;

export function StatementView({ s, receiptHref }: { s: Statement; receiptHref: (paymentId: string) => string }) {
  if (!s.lines.length && !s.schedule.length) return <EmptyState title="No fee entries yet" body="Charges and payments appear here once a fee is assigned." />;
  return (
    <div className="space-y-6" data-testid="statement">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { l: "Fee charged", v: s.totals.chargedPaise, t: "" },
          { l: "Paid", v: s.totals.paidPaise, t: "text-ok" },
          { l: "Refunded", v: s.totals.refundedPaise, t: "" },
          { l: s.totals.balancePaise < 0 ? "Paid in advance" : "Balance due", v: Math.abs(s.totals.balancePaise), t: s.totals.balancePaise > 0 ? "text-bad" : "text-ok" },
        ].map((x) => (
          <div key={x.l} className="rounded-2xl border border-line bg-surface p-4 shadow-card">
            <p className="text-xs font-bold text-muted">{x.l}</p>
            <p className={cn("tabular mt-1 font-[family-name:var(--font-display)] text-2xl font-bold", x.t)}>{formatINR(x.v)}</p>
          </div>
        ))}
      </div>
      <section>
        <h2 className="mb-2 text-base font-extrabold">Statement</h2>
        <Table>
          <thead>
            <tr>
              <Th>Date</Th>
              <Th>Entry</Th>
              <Th>Batch</Th>
              <Th className="text-right">Charge</Th>
              <Th className="text-right">Paid or credit</Th>
              <Th className="text-right">Balance</Th>
              <Th className="no-print">Receipt</Th>
            </tr>
          </thead>
          <tbody>
            {s.lines.map((l) => (
              <tr key={l.key} data-testid="ledger-line">
                <Td label="Date" className="whitespace-nowrap">{formatDate(l.date)}</Td>
                <Td label="Entry" className="break-words">{l.label}</Td>
                <Td label="Batch" className="text-muted">{l.batchName}</Td>
                <Td label="Charge" className="tabular text-right">{l.debitPaise ? formatINR(l.debitPaise) : ""}</Td>
                <Td label="Paid or credit" className="tabular text-right text-ok">{l.creditPaise ? formatINR(l.creditPaise) : ""}</Td>
                <Td label="Balance" className={cn("tabular text-right font-bold", l.balancePaise > 0 ? "text-bad" : "text-ok")}>{formatINR(l.balancePaise)}</Td>
                <Td label="Receipt" className="no-print">{l.paymentId ? <Link href={receiptHref(l.paymentId)} prefetch={false} className="font-semibold text-brand hover:underline">{l.receipt}</Link> : ""}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </section>
      {s.schedule.map((b) => (
        <section key={b.batchName}>
          <h2 className="mb-2 text-base font-extrabold">Instalments · {b.batchName}</h2>
          <Table>
            <thead>
              <tr>
                <Th>No.</Th>
                <Th>Due on</Th>
                <Th className="text-right">Amount</Th>
                <Th className="text-right">Paid</Th>
                <Th>Status</Th>
              </tr>
            </thead>
            <tbody>
              {b.instalments.map((i) => (
                <tr key={i.id}>
                  <Td label="No.">{i.seq}</Td>
                  <Td label="Due on">{formatDate(i.dueOn)}</Td>
                  <Td label="Amount" className="tabular text-right">{formatINR(i.amountPaise)}</Td>
                  <Td label="Paid" className="tabular text-right">{formatINR(i.paidPaise)}</Td>
                  <Td label="Status"><Badge tone={STATUS_TONE[i.status]}>{i.status === "due" ? "Upcoming" : i.status[0].toUpperCase() + i.status.slice(1)}</Badge></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Progress charts (inline SVG)
// ---------------------------------------------------------------------------------------------
const PALETTE = ["var(--brand)", "var(--accent)", "var(--ok)", "var(--bad)", "var(--warn)"];

type Series = { name: string; color: string; dashed?: boolean; points: { x: number; y: number; label: string }[] };

/** A small multi-line chart on a 0-100 percent axis; x is the position among the dates (equal spacing). Every point has a native tooltip and the whole figure a text summary. */
function LineChart({ dates, series, label }: { dates: string[]; series: Series[]; label: string }) {
  const W = 600, H = 200, pad = { l: 34, r: 8, t: 10, b: 22 };
  const x = (i: number) => pad.l + (dates.length === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (dates.length - 1));
  const y = (v: number) => pad.t + (1 - Math.min(100, Math.max(0, v)) / 100) * (H - pad.t - pad.b);
  return (
    <figure className="m-0">
      <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full">
        {[0, 25, 50, 75, 100].map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={y(g)} y2={y(g)} stroke="var(--line)" strokeWidth="1" />
            <text x={pad.l - 6} y={y(g) + 4} textAnchor="end" fontSize="10" fill="var(--muted)">{g}</text>
          </g>
        ))}
        {series.map((s) => (
          <g key={s.name}>
            <path d={s.points.map((p, k) => `${k ? "L" : "M"}${x(p.x).toFixed(1)} ${y(p.y).toFixed(1)}`).join(" ")} fill="none" stroke={s.color} strokeWidth="2.25" strokeDasharray={s.dashed ? "5 4" : undefined} strokeLinecap="round" strokeLinejoin="round" />
            {s.points.map((p, k) => (
              <circle key={k} cx={x(p.x)} cy={y(p.y)} r={s.dashed ? 2.5 : 4} fill={s.color} stroke="var(--surface)" strokeWidth="1.5">
                <title>{`${s.name}: ${p.label}`}</title>
              </circle>
            ))}
          </g>
        ))}
        {dates.map((d, i) => (dates.length <= 6 || i % Math.ceil(dates.length / 6) === 0 || i === dates.length - 1 ? <text key={i} x={x(i)} y={H - 6} textAnchor="middle" fontSize="10" fill="var(--muted)">{dayName(d, { day: "numeric", month: "short" })}</text> : null))}
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold">
        {series.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block h-0.5 w-5" style={{ background: s.color, borderTop: s.dashed ? `2px dashed ${s.color}` : undefined }} />{s.name}</span>
        ))}
      </figcaption>
    </figure>
  );
}

export function ProgressView({ p }: { p: Progress }) {
  const dates = [...new Set(p.tests.map((t) => t.date))].sort();
  const idx = (d: string) => dates.indexOf(d);
  const summary = p.tests.map((t) => `${t.title} ${t.percent}%`).join(", ");
  const months = p.attendance;
  return (
    <div className="space-y-6" data-testid="progress">
      {!p.tests.length ? (
        <EmptyState title="No published results yet" body="Scores appear here once a teacher publishes a test's results." />
      ) : (
        <>
          <Card className="p-4">
            <h2 className="mb-1 text-base font-extrabold">Test scores over time</h2>
            <p className="mb-3 text-xs text-muted">Each test as a percentage of its maximum, with the batch average dashed.</p>
            <LineChart dates={dates} label={`Test scores over time: ${summary}`} series={[{ name: "Your score", color: PALETTE[0], points: p.tests.map((t) => ({ x: idx(t.date), y: t.percent, label: `${t.title} ${t.percent}%` })) }, { name: "Batch average", color: "var(--muted)", dashed: true, points: p.tests.map((t) => ({ x: idx(t.date), y: t.averagePercent, label: `${t.title} ${t.averagePercent}%` })) }]} />
          </Card>
          {p.subjects.length > 0 && (
            <Card className="p-4">
              <h2 className="mb-1 text-base font-extrabold">By subject</h2>
              <p className="mb-3 text-xs text-muted">Marks earned in each subject, test by test.</p>
              <LineChart dates={dates} label={`Scores by subject: ${p.subjects.map((s) => `${s.subject} ${s.points[s.points.length - 1].percent}% latest`).join(", ")}`} series={p.subjects.map((s, i) => ({ name: s.subject, color: PALETTE[i % PALETTE.length], points: s.points.map((q) => ({ x: idx(q.date), y: q.percent, label: `${q.title} ${q.percent}%` })) }))} />
            </Card>
          )}
          <Table>
            <thead>
              <tr>
                <Th>Test</Th>
                <Th>Date</Th>
                <Th className="text-right">Score</Th>
                <Th className="text-right">Batch average</Th>
                <Th className="text-right">Rank</Th>
              </tr>
            </thead>
            <tbody>
              {[...p.tests].reverse().map((t) => (
                <tr key={t.testId}>
                  <Td label="Test" className="break-words font-semibold">{t.title}</Td>
                  <Td label="Date">{formatDate(t.date)}</Td>
                  <Td label="Score" className="tabular text-right">{t.percent}%</Td>
                  <Td label="Batch average" className="tabular text-right text-muted">{t.averagePercent}%</Td>
                  <Td label="Rank" className="tabular text-right">{t.rank} of {t.participants}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
      <Card className="p-4">
        <h2 className="mb-1 text-base font-extrabold">Attendance, last 6 months</h2>
        {months.some((m) => m.percent !== null) ? (
          <div role="img" aria-label={`Attendance by month: ${months.map((m) => `${dayName(`${m.month}-01`, { month: "short" })} ${m.percent === null ? "no classes" : `${m.percent}%`}`).join(", ")}`} className="mt-3 flex h-28 items-end gap-2">
            {months.map((m) => (
              <div key={m.month} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${m.percent === null ? "No classes" : `${m.percent}%`}`}>
                <span className="tabular text-[11px] font-bold">{m.percent === null ? "" : `${Math.round(m.percent)}%`}</span>
                <div className={cn("w-full rounded-t-md", m.percent === null ? "bg-line" : m.percent < 75 ? "bg-bad" : "bg-ok")} style={{ height: `${m.percent === null ? 6 : Math.max(8, m.percent * 0.7)}%` }} />
                <span className="text-[10px] font-semibold text-muted">{dayName(`${m.month}-01`, { month: "short" })}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-sm text-muted">Shows up once classes are marked.</p>
        )}
      </Card>
    </div>
  );
}
