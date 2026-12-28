import { can } from "@/lib/permissions";
import { addDays, formatINR, todayIST } from "@/lib/money";
import type { ChartCard, ReportCard } from "./events";
import type { ToolCtx } from "./tools";
import type { Row } from "./datasets/base";
import { balances, movements, records } from "./datasets/records";
import { enquiries } from "./datasets/centre";
import { attendance, classAlerts } from "./datasets/learning";
import { examRows, type QuestionCount } from "./datasets/scores";

export const reviews = ["money", "teaching", "students", "growth"] as const;
type Review = (typeof reviews)[number];
type Section = ReportCard["sections"][number];
const n = (x: number) => x.toLocaleString("en-IN");
const cash = (paise: number) => formatINR(Math.round(paise));
const paise = (amount: number) => Math.round(amount * 100);
const rate = (score: number, max: number) => Math.round((score * 1000) / max) / 10;
const sum = (rows: Row[], key: string) => rows.reduce((acc, r) => acc + Number(r[key]), 0);

export function comparison(
  asOf: string,
  title: string,
  series: string[],
  rows: [string, ...number[]][],
  money = false,
  line = false,
): ChartCard | undefined {
  if (!rows.length || (line && rows.length < 2)) return;
  const cap = Math.floor(8 / series.length);
  const visible = line || rows.length <= cap ? rows : rows.slice(0, cap - 1);
  const rest = rows.slice(visible.length);
  return {
    type: "chart",
    asOf,
    title,
    kind: line ? "line" : "bar",
    unit: money ? "rupees" : "count",
    labels: [...visible.map((r) => r[0]), ...(rest.length ? ["Others"] : [])],
    series: series.map((name, i) => {
      const values = visible.map((r) => Number(r[i + 1]));
      if (rest.length) values.push(rest.reduce((v, r) => v + Number(r[i + 1]), 0));
      return { name, values: money ? values.map((x) => x / 100) : values };
    }),
  };
}

type Schedule = Awaited<ReturnType<typeof balances>>[number]["instalments"];
type Transactions = Awaited<ReturnType<typeof movements>>;

// A settlement is late only if that instalment was still short at the end of its due date.
// Multiple receipts or simultaneous accounts do not count as repeated late dates.
export function lateDates(items: Schedule, payments: Transactions, from: string, today: string) {
  const ledger = Map.groupBy(payments, (p) => p.enrolment_id);
  const late = new Map<string, { student: string; dates: Set<string> }>();
  for (const [id, plan] of Map.groupBy(items, (i) => i.enrolment_id)) {
    const events = (ledger.get(id) ?? []).sort((a, b) => a.date.localeCompare(b.date));
    let due = 0,
      paid = 0,
      cursor = 0;
    for (const i of plan.sort((a, b) => a.instalment - b.instalment)) {
      due += paise(i.amount);
      while (cursor < events.length && events[cursor].date <= i.date) paid += paise(events[cursor++].net);
      if (i.date < from || i.date >= today || i.balance || paid >= due) continue;
      const r = late.get(i.student_id) ?? { student: i.student, dates: new Set<string>() };
      r.dates.add(i.date);
      late.set(i.student_id, r);
    }
  }
  return [...late.values()].filter((r) => r.dates.size >= 2).sort((a, b) => b.dates.size - a.dates.size);
}

async function money(ctx: ToolCtx, today: string, asOf: string): Promise<Section[]> {
  const payments = await movements(ctx);
  const items = (await balances(ctx, undefined, payments)).flatMap((r) => r.instalments);
  const calendar = new Date(today.slice(0, 8) + "01");
  calendar.setUTCMonth(calendar.getUTCMonth() - 5);
  const from = calendar.toISOString().slice(0, 10),
    end = addDays(today, 30);
  const due = items.filter((i) => i.date >= from && i.date <= today);
  const basis =
    from +
    " to " +
    today +
    " · " +
    n(due.length) +
    " active instalments. Paid against each due date as of today, after refunds, oldest first.";
  const collected = due.reduce((s, r) => s + paise(r.paid), 0),
    billed = due.reduce((s, r) => s + paise(r.amount), 0);
  const title = due.length ? cash(collected) + " collected against " + cash(billed) + " due" : "Not enough data for collections";
  const batch = (r: Schedule[number]) => r.batch + " · " + r.branch;
  function group(key: (r: Schedule[number]) => string) {
    return Array.from(Map.groupBy(due, key), ([label, rows]): [string, number, number, number] => [
      label,
      rows.reduce((v, r) => v + paise(r.amount), 0),
      rows.reduce((v, r) => v + paise(r.paid), 0),
      rows.length,
    ]);
  }
  const months = group((r) => r.date.slice(0, 7)).sort(([a], [b]) => a.localeCompare(b));
  const batches = group(batch).sort((a, b) => b[1] - a[1]);
  const late = lateDates(items, payments, from, today);
  const future = items.filter((i) => i.date > today && i.date <= end);
  const expected = future.reduce((s, i) => s + paise(i.balance), 0);
  return [
    {
      heading: title,
      text: basis,
      chart: comparison(asOf, title, ["Due", "Collected"], months, true, true),
      columns: ["Due month", "Batch and centre", "Instalments", "Due", "Collected"],
      rows: group((r) => r.date.slice(0, 7) + batch(r))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([label, d, p, c]) => [label.slice(0, 7), label.slice(7), n(c), cash(d), cash(p)]),
    },
    {
      heading: "By batch",
      text: basis,
      chart: comparison(asOf, title, ["Due", "Collected"], batches, true),
      columns: ["Batch and centre", "Instalments", "Due", "Collected"],
      rows: batches.map(([b, d, p, c]) => [b, n(c), cash(d), cash(p)]),
    },
    {
      heading: new Set(due.map(i => i.date)).size < 2 ? "Not enough data for repeat late payments" : n(late.length) + " students paid late on at least two dates",
      text:
        from +
        " to " +
        today +
        " · " +
        n(due.length) +
        " instalments checked. " +
        (due.length < 2 ? "Not enough data. " : "") +
        "Only fully settled instalments count.",
      columns: ["Student", "Late dates", "Due dates"],
      rows: late.map((r) => [r.student, n(r.dates.size), [...r.dates].sort().join(", ")]),
    },
    {
      heading: future.length ? cash(expected) + " still scheduled in the next 30 days" : "Not enough data for the next 30 days",
      text:
        addDays(today, 1) +
        " to " +
        end +
        " · " +
        n(future.length) +
        " instalments. Excludes arrears and money already received. Payment is not guaranteed.",
      columns: ["Due", "Batch and centre", "Student", "Remaining"],
      rows: future
        .filter((i) => i.balance > 0)
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((i) => [i.date, batch(i), i.student, cash(paise(i.balance))]),
    },
  ];
}

async function growth(ctx: ToolCtx, today: string, asOf: string): Promise<Section[]> {
  const from = addDays(today, -89);
  const leads = (await enquiries(ctx)).filter((q) => q.date >= from && q.date <= today);
  const sources = Array.from(
    Map.groupBy(leads, (r) => r.source || "Source not recorded"),
    ([label, group]): [string, number, number] => [label, group.length, sum(group, "joined")],
  ).sort((a, b) => b[1] - a[1]);
  const joined = sum(leads, "joined");
  const title = leads.length ? n(joined) + " of " + n(leads.length) + " enquiries joined" : "Not enough data on enquiries";
  const batches = (await records.find((d) => d.name === "batches")!.load(ctx, {})).filter((b) => b.status === "active");
  const seats = batches
    .map((r): [string, number, number, number] => [
      r.batch + " · " + r.branch,
      Math.max(0, Number(r.capacity) - Number(r.enrolled)),
      Number(r.enrolled),
      Number(r.capacity),
    ])
    .sort((a, b) => b[1] - a[1]);
  const available = batches.length
    ? n(seats.reduce((total, row) => total + row[1], 0)) + " seats left in " + n(batches.length) + " batches"
    : "Not enough data on seats";
  return [
    {
      heading: title,
      text:
        from +
        " to " +
        today +
        " · " +
        n(leads.length) +
        " requests. Joined means approved with a linked student. Source is the recorded intake channel.",
      chart: comparison(asOf, title, ["Enquiries", "Joined"], sources),
      columns: ["Source", "Enquiries", "Joined"],
      rows: sources.map(([label, count, done]) => [label, n(count), n(done)]),
    },
    {
      heading: available,
      text: "As of " + today + " · " + n(batches.length) + " active batches, " + n(sum(batches, "enrolled")) + " active enrolments.",
      chart: comparison(asOf, available, ["Seats left"], seats),
      columns: ["Batch and centre", "Seats left", "Enrolled", "Capacity"],
      rows: seats.map(([label, left, used, max]) => [label, n(left), n(used), n(max)]),
    },
  ];
}

export function trends(rows: Row[], split: string, kind: "batch" | "topic" | "student") {
  const student = kind === "student",
    minimum = student ? 2 : 3;
  const groups = Map.groupBy(
    rows.filter((r) => Number(r.maximum) > 0),
    (r) => JSON.stringify(student ? [r.student_id] : kind === "batch" ? [r.batch_id] : [r.batch_id, r.subject, r.topic]),
  );
  const changes: { label: string; before: number; after: number; oldCount: number; newCount: number; delta: number }[] = [];
  let comparable = 0;
  for (const group of groups.values()) {
    const old = group.filter((r) => String(r.date) < split),
      recent = group.filter((r) => String(r.date) >= split);
    if ([old, recent].some((set) => new Set(set.map((r) => (student ? r.test_id : r.student_id))).size < minimum)) continue;
    comparable++;
    const score = (set: Row[]) => rate(sum(set, "score"), sum(set, "maximum"));
    const before = score(old),
      after = score(recent),
      delta = Math.round((after - before) * 10) / 10;
    const r = group[0];
    if (student ? delta > 0 : delta <= -5)
      changes.push({
        label: String(student ? r.student : kind === "batch" ? r.batch : [r.batch, r.subject, r.topic].join(" · ")),
        before,
        after,
        delta,
        oldCount: old.length,
        newCount: recent.length,
      });
  }
  changes.sort((a, b) => (student ? b.delta - a.delta : a.delta - b.delta));
  return { comparable, changes };
}

async function learning(ctx: ToolCtx, today: string, students: boolean): Promise<Section[]> {
  const from = addDays(today, -59),
    split = addDays(today, -29);
  const questions = new Map<string, QuestionCount>();
  const { marks, parts } = await examRows(
    ctx,
    { from: students ? undefined : from, to: today },
    undefined,
    !students,
    true,
    students ? undefined : questions,
  );
  function changes(kind: "student" | "batch" | "topic"): Section {
    const data = (kind === "topic" ? parts : marks).filter((r) => String(r.date) >= from);
    const { comparable, changes } = trends(data, split, kind);
    const label =
      kind === "student"
        ? "Students improving most"
        : kind === "batch"
          ? "Batches down at least 5 points"
          : "Topics down at least 5 points";
    return {
      heading: label + " · " + (comparable ? n(changes.length) : "Not enough data"),
      text:
        from +
        " to " +
        addDays(split, -1) +
        " vs " +
        split +
        " to " +
        today +
        " · " +
        n(data.length) +
        (kind === "topic" ? " topic scores" : " released scores") +
        ". Marks earned divided by possible marks. " +
        (comparable ? n(comparable) + " comparable. " : "Not enough data. ") +
        (students ? "At least two tests" : "At least three learners") +
        " in each period.",
      columns: [
        kind === "topic" ? "Batch, subject and topic" : students ? "Student" : "Batch",
        "Previous",
        "Scores",
        "Recent",
        "Scores",
        "Point change",
      ],
      rows: changes.map((r) => [r.label, r.before + "%", n(r.oldCount), r.after + "%", n(r.newCount), String(r.delta)]),
    };
  }
  if (students) {
    const days = await attendance(ctx, { from: split, to: today });
    const byStudent = Map.groupBy(days, (r) => r.student_id);
    const tests = Map.groupBy(
      marks.filter((r) => Number(r.maximum) > 0).sort((a, b) => String(b.date).localeCompare(String(a.date))),
      (r) => String(r.student_id),
    );
    const calls: string[][] = [];
    let checked = 0,
      attempts = 0;
    for (const id of new Set([...byStudent.keys(), ...tests.keys()])) {
      const a = byStudent.get(id) ?? [],
        m = (tests.get(id) ?? []).slice(0, 3);
      const lessons = sum(a, "classes"),
        present = lessons - sum(a, "absent");
      attempts += m.length;
      if (lessons < 3 && m.length < 2) continue;
      checked++;
      let missed = 0;
      for (const day of [...a].reverse()) {
        if (day.absent !== day.classes) break;
        missed += day.absent;
      }
      const reason =
        missed >= 3
          ? n(missed) + " consecutive absences"
          : lessons >= 3 && rate(present, lessons) < 60
            ? rate(present, lessons) + "% attendance in " + n(lessons) + " lessons"
            : m.length >= 2 && rate(sum(m, "score"), sum(m, "maximum")) < 35
              ? rate(sum(m, "score"), sum(m, "maximum")) + "% across " + m.length + " released tests"
              : "";
      if (reason) calls.push([String((a[0] ?? m[0]).student), reason]);
    }
    return [
      {
        heading: checked ? "Call today · " + n(calls.length) + " students" : "Not enough data for calls today",
        text:
          split +
          " to " +
          today +
          " · " +
          n(sum(days, "classes")) +
          " student lessons. Last three released tests per learner through " +
          today +
          " · " +
          n(attempts) +
          " scores. " +
          (checked ? n(checked) + " students assessed." : "Not enough data.") +
          " Three absences in a row, attendance under 60% or marks below 35% across at least two tests.",
        columns: ["Student", "Reason"],
        rows: calls,
      },
      changes("student"),
    ];
  }
  const eligible = [...questions.values()].filter((q) => q.attempts >= 3);
  const wrong = eligible.filter((q) => q.wrong * 2 > q.attempts).sort((a, b) => b.wrong / b.attempts - a.wrong / a.attempts);
  const lessons = await classAlerts(ctx, today, true);
  const gaps = lessons.flatMap((r) => {
    const scheduled = ["scheduled", "extra"].includes(String(r.status));
    const issue =
      r.date === today
        ? scheduled && !r.teacher_id
          ? "No teacher assigned"
          : r.status === "cancelled" && r.reason === "teacher_leave"
            ? "Cancelled for teacher leave"
            : ""
        : scheduled && r.unmarked
          ? "Attendance not marked"
          : "";
    return issue ? [[String(r.date), String(r.batch), String(r.start), issue]] : [];
  });
  return [
    changes("batch"),
    changes("topic"),
    {
      heading: eligible.length ? n(wrong.length) + " questions answered incorrectly by most students" : "Not enough data on question errors",
      text:
        from +
        " to " +
        today +
        " · " +
        n(questions.size) +
        " questions across " +
        n(marks.length) +
        " released attempts. " +
        (eligible.length
          ? "Check the key and topic coverage. The figures cannot establish a cause."
          : "Not enough data. Each question needs at least three attempts.") +
        " Skips do not count as wrong.",
      chart: comparison(
        ctx.now.toISOString(),
        n(wrong.length) + " questions missed by a majority",
        ["Wrong answers"],
        wrong.map((q) => [q.batch + " · " + q.test + " Q" + q.question, q.wrong]),
      ),
      columns: ["Batch", "Test", "Question", "Wrong", "Attempts", "Wrong share"],
      rows: wrong.map((q) => [q.batch, q.test, n(q.question), n(q.wrong), n(q.attempts), rate(q.wrong, q.attempts) + "%"]),
    },
    {
      heading: lessons.length ? n(gaps.length) + " classes to check" : "Not enough data on classes",
      text:
        addDays(today, -1) +
        " to " +
        today +
        " · " +
        n(lessons.length) +
        " timetable entries. " +
        (lessons.length ? "Check yesterday’s attendance and today’s teacher cover." : "Not enough data."),
      columns: ["Date", "Batch", "Time", "Issue"],
      rows: gaps,
    },
  ];
}

export async function review(ctx: ToolCtx, topic: Review) {
  const perm = { money: "fees.view", growth: "admissions.manage", teaching: "tests.manage", students: "tests.manage" } as const;
  if (!can(ctx.scope.role, perm[topic])) return { kind: "error" as const, message: "This report is not available for your role." };
  const asOf = ctx.now.toISOString(),
    today = todayIST(ctx.now);
  const sections =
    topic === "money"
      ? await money(ctx, today, asOf)
      : topic === "growth"
        ? await growth(ctx, today, asOf)
        : await learning(ctx, today, topic === "students");
  const title = {
    money: "Fees and expected payments",
    teaching: "Teaching review",
    growth: "Enquiries and seats",
    students: "Student follow-up and progress",
  }[topic];
  const card: ReportCard = { type: "report", asOf, title, source: { tool: "insights", args: { topic } }, stats: [], sections };
  return {
    kind: "answer" as const,
    card,
    model: {
      title,
      asOf,
      sections: sections.map(({ heading, text, columns, rows = [], chart }) => ({
        heading,
        text,
        columns,
        count: rows.length,
        examples: rows.slice(0, 5),
        remaining: Math.max(0, rows.length - 5),
        chart,
      })),
    },
  };
}
