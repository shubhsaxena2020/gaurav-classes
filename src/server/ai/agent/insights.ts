import { scenario, scenarios } from "./datasets/scenarios";
import { morning } from "./datasets/morning";
import { batchReport } from "./datasets/performance";
import { explain, weekdays, whyTopics } from "./datasets/explain";
import { choice, unused } from "./optional";
import { advice, adviceTopics } from "./advice";
import { review, reviews } from "./analysis";
import { z } from "zod";
import { addDays, formatDate, formatINR, todayIST } from "@/lib/money";
import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { datasetsFor } from "./data";
import { classAlerts } from "./datasets/learning";
import { viewer } from "./datasets/family";
import { examRows } from "./datasets/scores";
import type { Row } from "./datasets/base";
import { defineTool, registerTool } from "./tools";

const topics = ["dues", "attendance", "risk", "topics", "batches", "enquiries", "homework", "classes"] as const;
const schema = z.strictObject({ topic: choice([...topics,...reviews,...adviceTopics,"morning","batch_report",...whyTopics,...scenarios]),
  percent:unused(z.number().positive().max(100).multipleOf(0.01)),students:unused(z.number().int().positive().max(100000)),
  amount:unused(z.number().positive().max(100000000).multipleOf(0.01)),by_date:unused(z.string().trim()),
  split:choice(["batch","person","day","mode","topic"]), weekday:choice(weekdays),
  batches:unused(z.array(z.string()).min(1)), teachers:unused(z.array(z.string()).min(1)), period: choice(["today", "this_month", "month"]) });
const total = (rows: Row[], key: string) => rows.reduce((sum, r) => sum + Number(r[key]), 0);
const by = (rows: Row[], key: string) => Map.groupBy(rows, (r) => String(r[key] ?? "self"));
const percent = (part: number, whole: number) => Math.round((part * 1000) / whole) / 10;
const rate = (rows: Row[]) => percent(total(rows, "classes") - total(rows, "absent"), total(rows, "classes"));
const cash = (value: number) => formatINR(Math.round(value * 100));
const age = (today: string, date: string) => Math.round((Date.parse(today) - Date.parse(date)) / 86400000);

export function insightLines(data: Record<string, Row[]>, today: string, start: string, family: boolean) {
  const lines: { topic: string; detail: string; next: string; priority: number }[] = [];
  const gaps: string[] = [];
  function add(topic: string, detail: string, next: string, priority = 0) {
    lines.push({ topic, detail, next, priority });
  }
  const fees =
    data.fees?.filter((r) => Number(r.overdue) > 0 && r.overdue_since).sort((a, b) => String(a.overdue_since).localeCompare(String(b.overdue_since))) ?? [];
  if (data.dues) {
    for (const f of fees)
      add(
        "Dues",
        [f.student, f.batch].filter(Boolean).join(" · ") +
          " has " +
          cash(Number(f.overdue)) +
          " overdue. Oldest unpaid instalment due " +
          formatDate(String(f.overdue_since)) +
          " (" +
          age(today, String(f.overdue_since)) +
          " days ago).",
        family ? "Show my fee statement" : "Show unpaid instalments for " + f.student,
      );
  }
  const days = data.days ?? [];
  const current = days.filter((r) => String(r.date) >= addDays(today, -29));
  if (data.trend) {
    let comparable = 0;
    for (const rows of by(days, "batch_id").values()) {
      const previous = addDays(start, -age(today, start) - 1);
      const recent = rows.filter((r) => String(r.date) >= start),
        earlier = rows.filter((r) => String(r.date) >= previous && String(r.date) < start);
      if ([recent, earlier].some((rs) => new Set(rs.map((r) => r.date)).size < 3 || !total(rs, "classes"))) continue;
      comparable++;
      const now = rate(recent),
        prior = rate(earlier);
      if (Math.round((prior - now) * 10) >= 50)
        add(
          "Attendance",
          rows[0].batch + " fell from " + prior + "% to " + now + "% over the last two " + (age(today, start) + 1) + "-day periods.",
          "Show absences for " + rows[0].batch,
          prior - now,
        );
    }
    if (!comparable) gaps.push("Attendance needs three recorded days in each period.");
  }
  if (data.risk) {
    const index = (rows: Row[]) => (family ? new Map([["self", rows]]) : by(rows, "student_id"));
    const attendance = index(current),
      scores = index((data.marks ?? []).filter((r) => Number(r.maximum) > 0)),
      due = index(fees);
    let comparable = 0;
    for (const id of new Set([...attendance.keys(), ...scores.keys(), ...due.keys()])) {
      const a = (attendance.get(id) ?? []).sort((x, y) => String(y.date).localeCompare(String(x.date)));
      const m = (scores.get(id) ?? []).sort((x, y) => String(y.date).localeCompare(String(x.date))).slice(0, 3);
      const f = due.get(id) ?? [];
      const reasons: string[] = [];
      const hasDays = total(a, "classes") >= 3;
      const hasTests = m.length > 0;
      if (!hasDays && !hasTests) continue;
      let missed = 0;
      for (const day of a) {
        if (!Number(day.absent) || Number(day.absent) !== Number(day.classes)) break;
        missed += Number(day.absent);
      }
      if (missed >= 3) reasons.push(missed + " consecutive absences");
      comparable++;
      if (hasDays && rate(a) < LOW_ATTENDANCE_PERCENT)
        reasons.push(rate(a) + "% attendance below " + LOW_ATTENDANCE_PERCENT + "% in " + total(a, "classes") + " lessons");
      const mark = hasTests ? percent(total(m, "score"), total(m, "maximum")) : 0;
      if (hasTests && mark < 50) reasons.push(mark + "% marks below 50% across " + m.length + " released test" + (m.length === 1 ? "" : "s"));
      if (f.length) reasons.push(cash(total(f, "overdue")) + " overdue since " + formatDate(String(f[0].overdue_since)));
      const name = family ? "Your selected learner" : String((a[0] ?? m[0] ?? f[0]).student);
      const strong = missed >= 3 || (hasDays && rate(a) < 60) || (hasTests && mark < 35);
      if (strong || reasons.length >= 2)
        add(
          "Student follow-up",
          name + " · " + reasons.join(", ") + ".",
          family ? "Show my progress report" : "Prepare a report for " + name,
          (strong ? 1000 : 0) + 100 * reasons.length + missed,
        );
    }
    if (!comparable) gaps.push("Student follow-up needs at least three lessons or one released test.");
  }
  if (data.parts) {
    const groups = Map.groupBy(data.parts, (r) => JSON.stringify([r.test_id, r.subject, r.topic]));
    let enough = 0;
    for (const rows of groups.values()) {
      const max = total(rows, "maximum");
      if (!max || (!family && new Set(rows.map((r) => r.student_id)).size < 3)) continue;
      enough++;
      const result = percent(total(rows, "score"), max),
        r = rows[0];
      if (result < 50)
        add(
          "Topics",
          r.test + " · " + r.subject + " · " + r.topic + " scored " + result + "% against a 50% review threshold.",
          family ? "Show released results for " + r.test : "Show topic scores for " + r.test,
          50 - result,
        );
    }
    if (!enough)
      gaps.push(family ? "No released topic marks for this period." : "Topic review needs marks from at least three students per test topic.");
  }
  for (const lesson of data.classes ?? []) {
    const label = lesson.batch + " · " + lesson.subject + " at " + lesson.start;
    if (lesson.date === today && lesson.status === "cancelled" && lesson.reason === "teacher_leave")
      add(
        "Teacher leave",
        label + " today was cancelled for teacher leave. 0 of 1 classes will run.",
        "Show options for a replacement class for " + lesson.batch,
      );
    if (!["scheduled", "extra"].includes(String(lesson.status))) continue;
    if (lesson.date === today && !lesson.teacher_id)
      add("No teacher", label + " today has 0 teachers assigned. It needs 1.", "Show available teachers for " + lesson.batch);
    if (lesson.date === addDays(today, -1))
      add("Missing attendance", label + " yesterday has 0 of 1 attendance sheets saved.", "Open attendance for " + lesson.batch);
  }
  for (const b of data.batches ?? [])
    if (b.status === "active" && (!Number(b.enrolled) || Number(b.enrolled) >= Number(b.capacity)))
      add(
        "Capacity",
        b.batch + " has " + b.enrolled + " of " + b.capacity + " seats filled.",
        "Show available batches for " + b.course,
        Number(b.enrolled),
      );
  for (const r of data.enquiries ?? [])
    if (r.status === "pending" && !r.reviewed && String(r.date) <= today)
      add(
        "Enquiries",
        r.name + " · no review recorded in " + age(today, String(r.date)) + " days since " + formatDate(String(r.date)) + ".",
        "Open the enquiry for " + r.name,
        age(today, String(r.date)),
      );
  if (data.homework) {
    if (!family) gaps.push("Teacher checks are not recorded. Completion is reported by students.");
    for (const h of data.homework) {
      const missing = family ? Number(h.status === "overdue") : Number(h.total) - Number(h.done);
      if (String(h.date) >= today || !missing) continue;
      add(
        "Homework",
        [h.teacher, h.batch, h.homework].filter(Boolean).join(" · ") +
          " · " +
          missing +
          " of " +
          (family ? 1 : h.total) +
          " still pending " +
          age(today, String(h.date)) +
          " days after the due date.",
        family ? "Show my pending homework" : "Show pending submissions for " + h.homework,
        (missing / (Number(h.total) || 1)) * 100000 + age(today, String(h.date)),
      );
    }
  }
  const labels: Record<string, string> = {
    "Student follow-up": "needing follow-up",
    Attendance: "with a fall of at least 5 percentage points",
    Capacity: "full or empty batches",
    Enquiries: "unreviewed enquiries",
    Homework: "overdue assignments",
    Topics: "topics below 50%",
    "Teacher leave": "cancelled for teacher leave today",
    "No teacher": "without a teacher today",
    "Missing attendance": "classes yesterday without attendance",
  };
  const sections = Array.from(
    Map.groupBy(lines, (l) => l.topic),
    ([heading, items]) => {
      items.sort((a, b) => b.priority - a.priority);
      const count = items.length;
      const n = heading === "Dues" ? by(fees, "student_id").size : 0;
      const text =
        heading === "Dues"
          ? (family ? "Your selected learner has " : n + (n === 1 ? " student has " : " students have ")) +
            cash(total(fees, "overdue")) +
            " overdue across " +
            count +
            (count === 1 ? " account." : " accounts. Oldest first.")
          : count + " " + (labels[heading] ?? "items") + ".";
      return { heading, text, count, items, ...(heading === "Dues" ? {
        students: family ? 1 : n, overdue: fees.reduce((p,r)=>p+Math.round(Number(r.overdue)*100),0)/100,
      } : {}) };
    },
  );
  return { lines, gaps, sections };
}

registerTool(
  defineTool({
    name: "insights",
    kind: "read",
    perm: "assistant.use",
    untrustedText: true,
    schema,
    description: "For a morning summary use morning. For read-only what-if estimates use discount with percent, new_joiners for extra admissions (batches, students and optional per-student amount, includes capacity and fee impact), or settle with by_date YYYY-MM-DD (default next 5th). Never make a change for a hypothetical. Use batch_report with one batch for how it is doing. For why questions use why_collections (split by batch, mode, day or person), why_attendance (weekday and split by batch or person) or why_marks (which topic costs a batch the most marks, split by topic). For weak or strong topics, or a study plan built on them, use query_data topic_accuracy instead: score changes and why_marks do not say what is weak now. Only on request, show what needs attention today or this month. Never run on a greeting. For owners use retention for possible departures, exam_support for revision, collections for month-to-date changes, staffing for a second teacher, viability for keeping batches, batch_comparison or teacher_comparison for fair turnout. Supply exact batches or teachers when named. Use money for monthly and batch dues vs collected, repeated late payments and next 30 days, teaching for trends across batches, common mistakes and missing cover or registers, students for calls and improvement, growth for enquiry sources, joins and seats.",
    async prepare(ctx, q) {
      if(q.topic==="morning") return morning(ctx);
      const whatIf=scenarios.find(t=>t===q.topic);
      if(whatIf) return scenario(ctx,whatIf,q);
      if(q.topic==="batch_report") return batchReport(ctx,q.batches);
      if(q.topic==="teaching" && q.split==="topic") return explain(ctx,"why_marks",q);
      const why=whyTopics.find(t=>t===q.topic);
      if(why) return explain(ctx,why,q);
      const decision = adviceTopics.find(t => t === q.topic);
      if (decision) return advice(ctx,decision,q.batches,q.teachers);
      const reviewTopic = reviews.find(t => t === q.topic);
      if (reviewTopic) return review(ctx,reviewTopic);
      const { role } = ctx.scope,
        family = role === "student" || role === "parent";
      const catalogue = new Map(datasetsFor(role).map((d) => [d.name, d]));
      const today = todayIST(ctx.now);
      const start =
        q.period && q.period !== "today" ? (Number(today.slice(-2)) <= 3 ? addDays(today, -29) : today.slice(0, 8) + "01") : addDays(today, -6);
      const previous = addDays(start, -age(today, start) - 1);
      const wants = (topic: (typeof topics)[number]) => !q.topic || q.topic === topic;
      const data: Record<string, Row[]> = {};
      const load = async (name: string, key = name, from?: string) => {
        const ds = catalogue.get(name);
        if (ds) data[key] = await ds.load(ctx, { from, to: today });
      };
      const risk = wants("risk"),
        trend = wants("attendance");
      await Promise.all([
        (wants("dues") || risk) && load("fees"),
        (risk || trend) && load("attendance", "days", risk && (!trend || previous > addDays(today, -29)) ? addDays(today, -29) : previous),
        wants("batches") && load("batches"),
        wants("enquiries") && load("enquiries"),
        wants("homework") && load("homework"),
      ]);
      if (!family && wants("classes") && catalogue.has("classes")) data.classes = await classAlerts(ctx, today);
      if (data.fees && wants("dues")) data.dues = [];
      if (data.days && trend) data.trend = [];
      if (risk && data.days) data.risk = [];
      if ((wants("topics") || risk) && catalogue.has(family ? "results" : "test_results")) {
        const topics = wants("topics") && catalogue.has("topics");
        const exam = await examRows(ctx, { from: risk ? undefined : start, to: today }, family ? await viewer(ctx) : undefined, topics, true);
        data.marks = exam.marks;
        if (topics) data.parts = exam.parts.filter((r) => String(r.date) >= start);
      }
      if (!Object.keys(data).length) return { kind: "error", message: "This topic is not available for your role." };
      const { lines, gaps, sections } = insightLines(data, today, start, family);
      const basis =
        "Open items as of " +
        formatDate(today) +
        ". Trends and topics from " +
        formatDate(start) +
        ". Follow-up uses 30 days and up to three released tests.";
      const message = lines.length ? basis : "No matching alerts in the available records. " + basis;
      return {
        kind: "answer",
        model: { basis: message, topics: sections.map(({ items, ...s }) => ({ ...s, examples: items.slice(0, 5), remaining: Math.max(0, items.length - 5) })), gaps },
        card: {
          type: "report",
          title: "Needs attention",
          subtitle: message,
          asOf: ctx.now.toISOString(),
          source: { tool: "insights", args: q },
          stats: [],
          sections: [
            ...sections.map(({ heading, items, text }) => ({
              heading,
              text,
              columns: ["Finding", "Next step"],
              rows: items.map((l) => [l.detail, l.next]),
            })),
            ...(gaps.length ? [{ heading: "Data limits", text: gaps.join(" ") }] : []),
          ],
        },
      };
    },
  }),
);
