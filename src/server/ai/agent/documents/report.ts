import { teacherSummary } from "./teacher";
import { addDays, formatDate, isRealDate, todayIST } from "@/lib/money";
import { and, asc, eq, gte, isNotNull, lte, or, sql } from "drizzle-orm";
import { attempts, batches, tests, testQuestions, timetableOccurrences as occ, timetableSlots as slot, users } from "@/db/schema";
import { branchCond } from "@/server/scope";
import { listTests } from "@/server/tests";
import type { CardSource, ChartCard } from "../events";
import { refreshReport } from "../reports";
import type { ToolCtx } from "../tools";
import { WorkResults, type Cell, type CellType, type WorkResult } from "../work";
import { cellValue, chartKind, grid, readableMonths, type Block, type DocumentSpec, type Grid } from "./spec";

// Older refresh tools return formatted cells only. Rehydrate their units on the server.
function parse(s: string): { value: Cell; unit: CellType } {
  if (!s || s === "—") return { value: null, unit: "text" };
  if (isRealDate(s)) return { value: s, unit: "date" };
  const n = s.replaceAll(",", "").replace("−", "-");
  if (/^-?₹?\d+(\.\d+)?%?$/.test(n)) return {
    value: Number(n.replace(/[₹%]/g, "")), unit: n.includes("₹") ? "rupees" : n.endsWith("%") ? "percent" : "number",
  };
  return { value: s, unit: "text" };
}

function chart(c: ChartCard): Grid {
  return { type: c.labels.length >= 3 ? "chart" : "table", kind: chartKind(c.kind, c.labels), title: readableMonths(c.title), basis: readableMonths(c.note ?? ""),
    columns: [{ key: "label", label: "Category", type: "text" }, ...c.series.map((s, i) => ({
      label: s.name, key: String(i), type: c.unit === "count" ? "number" as const : c.unit }))],
    rows: c.labels.map((label, i) => [readableMonths(label), ...c.series.map(s => s.values[i])]) };
}

function personSummary(tables: WorkResult[]): Grid | undefined {
  const payments = tables.find(t => t.source.args.table === "Collections and refunds handled");
  if (payments?.rows.length) {
    const groups = Map.groupBy(payments.rows, row => String(row.mode));
    return { type: "chart", title: "Net collections by payment method", basis: "Refunds deducted", kind: "bar",
      columns: [{ key: "mode", label: "Method", type: "text" }, { key: "amount", label: "Net", type: "rupees" }],
      rows: Array.from(groups, ([mode, rows]) => [cellValue(mode, { key: "mode", label: "Method", type: "text" }),
        rows.reduce((n, r) => n + Math.round(Number(r.amount) * 100), 0) / 100]) };
  }
  for (const [section, key, value] of [["Monthly attendance", "month", "percent"], ["Batches", "batch", "students"],
    ["Test results", "test", "score"], ["Active fees", "batch", "balance"]]) {
    const t = tables.find(t => t.source.args.table === section);
    if (!t) continue;
    const label = t.columns.find(c => c.key === key), series = t.columns.find(c => c.key === value);
    const rows = t.rows.filter(row => typeof row[value] === "number").slice(0, 6);
    if (!label || !series || rows.length < 3) continue;
    if (key === "month") rows.reverse();
    return grid({ ...t, rows, basis: "" }, [label, series], section === "Batches" ? "Students by batch" : section, "bar");
  }
}

function weekly(g: Grid) {
  const days = [...new Set(g.rows.map(r => String(r[0])))];
  const minutes = (s: Cell) => {
    const [h, m, period] = String(s).split(/[: ]/);
    return (Number(h) % 12 + (period === "pm" ? 12 : 0)) * 60 + Number(m);
  };
  const short = (v: Cell) => String(v).replace(":00", "");
  const slots = Map.groupBy(g.rows.sort((a, b) => minutes(a[1]) - minutes(b[1])), r => {
    const start = short(r[1]), end = short(r[2]);
    return (start.slice(-2) === end.slice(-2) ? start.slice(0, -3) : start) + "–" + end;
  });
  g.columns = ["Time", ...days].map(label => ({ key: label, label, type: "text" }));
  g.rows = Array.from(slots, ([time, rows]) => [time, ...days.map(day =>
    rows.filter(r => r[0] === day).map(r => r.slice(3).filter(Boolean).join("\n")).join("\n"))]);
}

async function changes(ctx: ToolCtx, id: string): Promise<Block> {
  const from = todayIST(ctx.now);
  const rows = await ctx.db.select({ o: occ, batch: batches.name, regular: slot.teacherId, room: slot.room, teacher: users.name })
    .from(occ).innerJoin(batches, eq(occ.batchId, batches.id)).leftJoin(slot, eq(occ.slotId, slot.id)).leftJoin(users, eq(users.id, occ.teacherId))
    .where(and(branchCond(ctx.scope, occ.branchId), or(eq(occ.teacherId, id), eq(slot.teacherId, id)),
      gte(occ.date, from), lte(occ.date, addDays(from, 13)))).orderBy(asc(occ.date), asc(occ.startMin));
  const time = (m: number) => (Math.floor(m / 60) % 12 || 12) + ":" + String(m % 60).padStart(2, "0") + (m < 720 ? " am" : " pm");
  const data = rows.flatMap(({ o, batch, regular, teacher, room }) => {
    const change = o.status === "cancelled" ? "Cancelled" : o.status === "rescheduled" ? "Moved away" :
      o.movedFromId ? "Moved here" : o.source === "exception" ? "Extra class" :
      regular && regular !== o.teacherId ? "Covered by " + (teacher ?? "another teacher") :
      room != null && room !== o.room ? "Room changed to " + o.room : "";
    return change ? [[o.date, time(o.startMin) + " – " + time(o.endMin), batch, change]] : [];
  });
  return data.length ? { type: "table", title: "Timetable changes in the next 14 days", basis: "", rows: data,
    columns: ["Date", "Time", "Batch", "Change"].map((label, i) => ({ label, key: label, type: i ? "text" : "date" })) }
    : { type: "paragraph", text: "Next 14 days follow the weekly timetable." };
}

/** Only the read descriptor comes from the browser. Never accept cached card content. */
export async function reportDocument(ctx: ToolCtx, source: CardSource, full = false): Promise<DocumentSpec> {
  const results = new WorkResults();
  const card = await refreshReport({ ...ctx, results }, source);
  const blocks: Block[] = [];
  const date = formatDate(todayIST(ctx.now));
  if (card.type === "chart") return { title: card.title, date, blocks: [chart(card)] };
  const tables = results.all();
  const topics = tables.find(t => t.source.args.table === "Weak and strong topics");
  const teacher = source.tool === "person_report" && source.args.kind === "teacher";
  const overview = teacher ? await teacherSummary(ctx, tables, String(source.args.name), full) : undefined;
  const noClasses = teacher && !tables.find(t => t.source.args.table === "Classes and attendance")?.rows.length;
  const stats = card.stats.filter(s => (!/^(Lowest|Highest) topic$/.test(s.label) || (topics?.rows.length ?? 0) >= 2)
    && !(noClasses && ["Classes taken", "Cancelled", "Covered", "Covered for others"].includes(s.label)) && s.value !== "Not recorded");
  if (overview) blocks.push(...overview.intro);
  else if (stats.length) blocks.push({ type: "stats", items: stats.map(s => ({ label: s.label === "Covered" ? "Covered for others" : s.label,
    ...parse(s.value) })) });
  if (source.tool === "person_report") {
    const filled = tables.filter(t => t.rows.length);
    const missing = tables.filter(t => !t.rows.length && t.source.args.table !== "Upcoming classes").map(t => t.source.args.table);
    if (!stats.length) blocks.push({ type: "stats", items: tables.filter(t => t.source.args.table !== "Profile").slice(0, 3).map(t => ({
      label: String(t.source.args.table), value: t.rows.length, unit: "number" })) });
    const overdue = tables.find(t => t.source.args.table === "Instalments")?.rows
      .filter(r => r.status === "overdue" && Number(r.balance) > 0).map(r => String(r.date)).sort();
    let alerts = card.sections.filter(s => s.heading === "Needs attention").map(s => s.text).join(" ");
    if (overdue?.length) {
      const since = new Set(overdue).size === 1 ? " since " : ", oldest instalment due on ";
      alerts = alerts.replace(" overdue.", " overdue" + since + formatDate(overdue[0]) + ". Please contact the accounts team.");
    }
    if (alerts) blocks.push({ type: "heading", text: "Needs attention" }, { type: "paragraph", text: readableMonths(alerts) });
    const summary = personSummary(tables);
    if (!overview && summary && summary.rows.length >= 3) blocks.push(summary);
    for (const t of filled) {
      const title = String(t.source.args.table);
      if (overview && ["Classes and attendance", "Profile", "Batches"].includes(title)) continue;
      if (teacher && title === "Upcoming classes") continue;
      if (teacher && title === "Next 14 days" && t.rows.length === 1 && t.columns.length === 1 && t.rows[0].schedule) {
        blocks.push({ type: "paragraph", text: String(t.rows[0].schedule) });
        continue;
      }
      const g = grid({ ...t, basis: card.sections.find(s => s.heading === title)?.text ?? "" }, t.columns, title);
      if (teacher && title === "Weekly timetable" && g.columns[0].key === "weekday") weekly(g);
      if (title === "Tests made") {
        g.rows.sort((a, b) => String(b[0]).localeCompare(String(a[0])));
        g.columns = g.columns.map(c => c.key === "date" ? { ...c, label: "Last day" } : c);
      }
      if (title === "Results by batch" && teacher && g.columns[2]?.key === "average") {
        const maxima = await ctx.db.select({ batch: batches.name, maximum: sql<number>`sum(${testQuestions.marks}) / 100.0` })
          .from(tests).innerJoin(batches, eq(tests.batchId, batches.id)).innerJoin(testQuestions, eq(testQuestions.testId, tests.id))
          .where(and(branchCond(ctx.scope, tests.branchId), eq(tests.createdBy, String(t.source.args.name)),
            sql`exists (select 1 from ${attempts} where ${attempts.testId} = ${tests.id} and ${isNotNull(attempts.submittedAt)})`))
          .groupBy(tests.id, batches.name);
        g.columns[2] = { ...g.columns[2], label: "Average marks", type: "text" };
        for (const row of g.rows) {
          const max = new Set(maxima.filter(m => m.batch === row[0]).map(m => Number(m.maximum)));
          if (typeof row[2] === "number") row[2] = row[2].toFixed(1) + (max.size === 1 ? " of " + [...max][0] : "");
        }
      }
      if (source.args.kind === "student") {
        if (title === "Profile") {
          const joined = tables.find(t => t.source.args.table === "Batches")?.rows.map(r => r.date).filter(Boolean).sort()[0];
          const date = g.columns.findIndex(c => c.key === "date");
          if (date >= 0) {
            g.columns = g.columns.map(c => c.key === "date" ? { ...c, label: "Joined" } : c);
            for (const row of g.rows) row[date] = joined ?? null;
          }
        }
        if (title === "Batches") g.columns = g.columns.map(c => c.key === "date" ? { ...c, label: "Since" } : c);
        if (title.startsWith("Absences") && g.columns.at(-1)?.key === "absent" && g.rows.every(r => r.at(-1) === 1)) {
          g.columns = g.columns.slice(0, -1);
          g.rows = g.rows.map(row => row.slice(0, -1));
        }
      }
      if (title === "Other batch tests") {
        const tests = await listTests(ctx.db, ctx.scope, ctx.now);
        g.columns = [{ key: "batch", label: "Batch", type: "text" }, { key: "test", label: "Test", type: "text" },
          { key: "schedule", label: "Schedule", type: "text" }];
        g.rows = t.rows.map(r => {
          const match = tests.find(test => test.batchName === r.batch && test.title === r.test && todayIST(test.endsAt) === r.date);
          const schedule = r.status === "upcoming" && match ? "Starts " + formatDate(todayIST(match.startsAt))
            : (r.status === "open" ? "Open until " : r.status === "upcoming" ? "Ends " : "Closed ") + formatDate(String(r.date));
          return [r.batch, r.test, schedule];
        });
      }
      blocks.push(g);
    }
    if (teacher && tables.some(t => t.source.args.table === "Upcoming classes"))
      blocks.push(await changes(ctx, String(tables[0].source.args.name)));
    if (missing.length) blocks.push({ type: "paragraph", text: "No records yet for " + missing.join(", ") + "." });
    if (overview) blocks.push(overview.detail);
    return { title: card.title, subtitle: overview?.subtitle ?? card.subtitle, date, blocks,
      landscape: blocks.some(b => b.type === "table" && b.columns.length > 8) };
  }
  // The progress card rounds topic scores down to a floor of zero. Use the
  // same released, scoped marks as the student's study-plan table instead.
  if (source.tool === "my_progress" || source.tool === "student_progress") {
    const details = new WorkResults();
    await refreshReport({ ...ctx, results: details }, { tool: "person_report", args: { name: source.args.studentId ?? source.args.student, kind: "student" } });
    const topics = details.all().find(t => t.source.args.table === "Weak and strong topics");
    for (const section of card.sections) {
      if (section.heading === "Results" && section.chart && section.rows) {
        const averages = section.chart.series[1].values;
        section.columns = ["Test", "Date", "Batch", "Score", "Batch average", "Rank"];
        section.rows = section.rows.map(([test, date, batch, score, rank], i) =>
          [test, date, batch, score, averages[i] + "%", rank.replace("/", " of ")]);
        delete section.chart;
      }
      if (section.heading === "Latest test by topic") {
        delete section.columns;
        if (topics?.rows.length) {
          const sorted = topics.rows.filter(r => typeof r.percent === "number").sort((a, b) => Number(a.percent) - Number(b.percent));
          const weak = sorted[0], strong = sorted.at(-1);
          if (strong && weak && strong.percent !== weak.percent)
            blocks.unshift({ type: "paragraph", text: "Strongest topic: " + strong.topic + ". Practise " + weak.topic + " next." });
          const scores = grid(topics, topics.columns, "Net scores by topic");
          const i = scores.columns.findIndex(c => c.key === "percent");
          if (i >= 0 && scores.rows.some(r => Number(r[i]) < 0)) {
            scores.columns[i] = { ...scores.columns[i], type: "text" };
            for (const r of scores.rows) if (typeof r[i] === "number")
              r[i] = Number(r[i]) < 0 ? "Wrong answer, marks deducted" : r[i] + "%";
          }
          blocks.push(scores);
        }
      }
    }
  }
  for (const section of card.sections) {
    if (section.text && (!tables.length || !section.columns)) blocks.push({ type: "heading", text: section.heading }, { type: "paragraph", text: section.text });
    if (section.chart?.labels.length) blocks.push(chart(section.chart));
    if (tables.length || !section.columns?.length) continue;
    const data = (section.rows ?? []).map(row => row.map(parse));
    const columns = section.columns.map((label, i) => {
      const units = new Set(data.flatMap(row => row[i]?.value == null ? [] : [row[i].unit]));
      return { label, key: String(i), type: units.size === 1 ? [...units][0] : "text" as const };
    });
    blocks.push({ type: "table", title: section.heading, basis: "", columns,
      rows: data.map((row, j) => columns.map((c, i) => c.type === "text" ? section.rows![j][i] ?? null : row[i]?.value ?? null)) });
  }
  // Cards can be display-limited. Export every result row, even when the screen shows a sample.
  for (const r of tables) blocks.push(grid(r));
  return { title: card.title, subtitle: card.subtitle, date, blocks };
}
