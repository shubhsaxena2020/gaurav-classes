import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { batches, payments, refunds, serviceRequests } from "@/db/schema";
import { attendancePercent, LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { can } from "@/lib/permissions";
import { listBatches } from "../../academic";
import { branchCond } from "../../scope";
import { datasetsFor } from "./data";
import { column, display, sum, type Range, type Row } from "./datasets/base";
import { viewer } from "./datasets/family";
import { attendance, results } from "./datasets/learning";
import { balances, movements } from "./datasets/records";
import { classHistory, feedback } from "./datasets/teaching";
import { matchRank, rivalsOf } from "./resolve";
import { defineTool, registerTool, type ToolCtx } from "./tools";
import type { ReportCard } from "./events";
import { WorkResults, type CellType } from "./work";

const person = z.strictObject({
  name: z.string().trim().min(1).describe("As typed, without completing partial names. Use the selected option verbatim for a tie."),
  kind: z.enum(["student", "teacher", "staff", "parent", "enquiry"]).optional().describe("Only if explicitly specified"),
});
type Person = { name: string; id: string; kind: string; detail: string; profile: Row };
const order = (a: Row, b: Row) => String(b.date).localeCompare(String(a.date));
const total = (rows: Row[], key: string) => rows.reduce((n, r) => n + Number(r[key]), 0);
const groups = (rows: Row[], key: string) => Map.groupBy(rows, r => String(r[key]));
const option = (p: Person) => [p.name, p.kind, p.detail].filter(Boolean).join(" · ");

export async function personReport(ctx: ToolCtx, args: z.infer<typeof person>) {
  const { db, scope, now } = ctx;
  const today = todayIST(now);
  const family = scope.role === "student" || scope.role === "parent";
  const catalogue = datasetsFor(scope.role);
  const read = async (name: string, range: Range = {}) => {
    const ds = catalogue.find(d => d.name === name);
    if (!ds) throw new AuthzError();
    return ds.load(ctx, range);
  };
  const people: Person[] = [];
  const linked = family ? await viewer(ctx) : null;
  if (linked) {
    people.push({ name: linked.name, id: linked.studentId, detail: "", kind: "student", profile: { student: linked.name } });
  } else {
    const sources = ["students", can(scope.role, "staff.view") ? "staff" : "teachers", "parents", "enquiries"];
    for (const source of sources) {
      if (!catalogue.some(d => d.name === source)) continue;
      for (const row of await read(source)) {
        const kind = source === "students" ? "student" : source === "parents" ? "parent" : source === "enquiries" ? "enquiry" : String(row.role);
        const id = String(row.id ?? row.student_id);
        if (kind === "parent" && people.some(p => p.kind === kind && p.id === id)) continue;
        people.push({ id, name: String(row.name ?? row.student), kind, profile: row,
          detail: [row.batches ?? row.batch ?? row.class ?? (kind === "parent" ? row.student : ""), row.branch].filter(Boolean).join(", ") });
      }
    }
  }
  const specified = !ctx.userText || (args.kind === "staff" ? /staff|reception|desk/i : args.kind === "enquiry" ? /enquir|inquir|applicant/i :
    args.kind && ctx.userText.toLowerCase().includes(args.kind));
  const eligible = people.filter(p => !args.kind || !specified || p.kind === args.kind);
  const exactChoice = eligible.filter(p => option(p) === args.name || option(p) + " · " + p.id.slice(-6) === args.name || p.id === args.name);
  const matches = exactChoice.length ? exactChoice : eligible.filter(p => matchRank(args.name, p.name));
  if (!matches.length) throw new UserError("No matching person in your records.");
  if (matches.length === 1 && !exactChoice.length) {
    const rivals = rivalsOf(ctx.userText, matches[0].name, eligible.map(p => p.name));
    matches.push(...eligible.filter(p => rivals.includes(p.name)));
  }
  if (matches.length > 1) {
    const choices = matches.map(option);
    return { kind: "clarify" as const, question: "Which person do you mean?", options: choices.slice(0, 6).map((label, i) =>
      choices.indexOf(label) === choices.lastIndexOf(label) ? label : label + " · " + matches[i].id.slice(-6)) };
  }
  const { name, kind, id, profile } = matches[0];
  const source = { tool: "person_report", args: { name: id, kind } };
  const card: ReportCard = { type: "report", title: name, subtitle: column(kind).label + " report", asOf: now.toISOString(), source, stats: [], sections: [] };
  const refs: { table: string; ref: string; rows: number; columns: string[] }[] = [];
  const table = (heading: string, rows: Row[], keys: string, note?: string) => {
    const columns = keys.split(" ").map(key => {
      const [k, t] = key.split(":");
      return column(k, (t ?? (k === "date" ? "date" : "text")) as CellType);
    });
    const result = (ctx.results ??= new WorkResults()).add({ title: name + " · " + heading, basis: [name, heading, note].filter(Boolean).join(". "),
      asOf: card.asOf, columns, rows: rows.map(r => Object.fromEntries(columns.map(c => [c.key, r[c.key] || (r[c.key] === 0 ? 0 : null)]))),
      source: { tool: source.tool, args: { ...source.args, table: heading } } });
    refs.push({ table: heading, ref: result.ref, rows: rows.length, columns: columns.map(c => c.key) });
    card.sections.push({ heading, text: rows.length ? note : "Not recorded.", columns: columns.map(c => c.label),
      rows: result.rows.map(r => columns.map(c => display(r[c.key], c.type))) });
  };
  const mine = async (ds: string, key = "student_id") => (await read(ds)).filter(r => linked || r[key] === id);
  const stats = (label: string, n: number | string) => card.stats.push({ label, value: String(n) });
  table("Profile", [profile], kind === "student" ? linked ? "student" : "student class school branch status date"
    : kind === "enquiry" ? "name class school branch batch date status reviewed reason message"
    : kind === "parent" ? "name branch" : "name role branch status subjects classes_per_week:number");
  if (kind === "student") {
    const warnings: string[] = [];
    const memberships = linked ? [] : await mine("enrolments");
    if (!linked) table("Batches", memberships, "batch course date status");
    else table("Batches", await db.select({ batch: batches.name }).from(batches).where(and(eq(batches.branchId, linked.branchId), inArray(batches.id, linked.batchIds))), "batch");
    if (can(scope.role, "fees.view") || linked) {
      const rows = await balances(ctx, id);
      const fees = rows.map(r => r.fee);
      const overdue = sum(fees.map(r => r.overdue), "rupees");
      if (fees.length) stats("Balance", formatINR(Math.round(sum(fees.map(r => r.balance), "rupees") * 100)));
      if (overdue > 0) warnings.push(formatINR(Math.round(overdue * 100)) + " overdue.");
      table("Active fees", fees, "batch total:rupees paid:rupees balance:rupees overdue:rupees next_due:date");
      table("Instalments", rows.flatMap(r => r.instalments), "batch date amount:rupees paid:rupees balance:rupees status");
      table("Receipts and refunds", (await movements(ctx, id)).sort(order), "date batch receipt kind mode net:rupees");
    }
    const days = (await attendance(ctx, {}, linked ?? undefined, false, id)).sort(order);
    const months = Array.from(Map.groupBy(days, r => String(r.date).slice(0, 7)), ([month, rows]) => {
      const present = total(rows, "present"), late = total(rows, "late"), absent = total(rows, "absent"), leave = total(rows, "leave"), medical = total(rows, "medical");
      return { month, present, late, absent, leave, medical, percent: attendancePercent(present, late, absent, leave, medical) };
    });
    if (months[0]?.percent != null) {
      stats("Latest attendance", months[0].percent + "%");
      if (months[0].percent < LOW_ATTENDANCE_PERCENT) warnings.push(months[0].month + " attendance below " + LOW_ATTENDANCE_PERCENT + "%.");
    }
    table("Monthly attendance", months, "month present:number late:number absent:number leave:number medical:number percent:percent", "Only absences lower the percentage.");
    table("Absences, latest first", days.filter(d => d.absent), "date batch absent:number");
    const scores = (await results(ctx, false, linked ?? undefined, id)).sort(order);
    stats(linked ? "Released results" : "Tests submitted", scores.length);
    table(linked ? "Released results" : "Test results", scores, "date batch test score:number maximum:number rank:number participants:number batch_average:number");
    if (!linked) {
      const taken = new Set(scores.map(s => s.test_id));
      const other = (await read("tests")).filter(t => t.status !== "draft" && !taken.has(t.test_id) &&
        memberships.some(e => e.status === "active" && e.batch_id === t.batch_id && String(e.date) <= String(t.date)));
      if (other.length) table("Other batch tests", other.sort(order), "date batch test status", "No submitted result recorded for this student.");
    }
    const areas = Array.from(Map.groupBy(await results(ctx, true, linked ?? undefined, id), r => JSON.stringify([r.subject, r.topic])), ([, rows]) => {
      const max = total(rows, "maximum"), score = total(rows, "score");
      return { subject: rows[0].subject, topic: rows[0].topic, percent: max ? Math.round(score / max * 1000) / 10 : null };
    }).sort((a, b) => Number(a.percent) - Number(b.percent));
    table("Weak and strong topics", areas, "subject topic percent:percent", "Lowest to highest share of available marks, across all recorded tests.");
    if (areas.length) {
      const topic = (r: Row) => [r.subject, r.topic].filter(Boolean).join(" · ");
      stats("Lowest topic", topic(areas[0]));
      stats("Highest topic", topic(areas[areas.length - 1]));
    }
    const tasks = await mine(linked ? "homework" : "submissions");
    const late = tasks.filter(h => h.status === "overdue").length;
    if (late) warnings.push(late + " overdue homework items.");
    table("Homework", tasks.sort(order), "date batch subject homework status submitted:date");
    if (!linked) {
      table("Teacher remarks", (await mine("remarks")).sort(order), "date teacher remark");
      table("Live classes joined", (await mine("live_joins")).sort(order), "date batch title teacher minutes:number");
      table("Last recorded contact", (await mine("contacts")).sort(order).slice(0, 1), "date title staff", "WhatsApp link marked sent. Delivery is not recorded.");
    }
    table("Requests", await mine("requests"), "date kind start:date end:date status reason decision");
    card.sections.unshift({ heading: "Needs attention", text: warnings.join(" ") || "No alerts in the available records." });
  } else if (kind === "teacher") {
    const batches = (await listBatches(db, scope, { includeInactive: true })).filter(b => b.teachers.some(t => t.id === id));
    stats("Batches", batches.length);
    stats("Classes per week", Number(profile.classes_per_week));
    table("Batches", batches.map(b => ({ batch: b.name, course: b.programmeName, students: b.enrolled })), "batch course students:number");
    table("Weekly timetable", await mine("timetable", "teacher_id"), "weekday start end batch subject room");
    const history = (await classHistory(ctx)).filter(r => r.teacher_id === id && r.date <= today).sort(order);
    const completed = history.filter(h => h.status === "completed");
    stats("Classes taken", completed.length);
    stats("Cancelled", history.filter(h => h.status === "cancelled").length);
    stats("Covered", completed.filter(h => h.covered === "yes").length);
    table("Classes and attendance", history, "date batch subject status covered students:number absent:number attendance:percent", "Taken means marked completed. A cover has a different teacher on the weekly timetable.");
    const tests = await mine("tests", "teacher_id");
    const ids = new Set(tests.map(t => t.test_id));
    const scores = (await read("test_results")).filter(r => ids.has(r.test_id));
    table("Tests made", tests, "date batch test status submitted:number");
    table("Results by batch", Array.from(groups(scores, "batch"), ([batch, rows]) => ({
      batch, attempts: rows.length, average: Math.round(total(rows, "score") * 100 / rows.length) / 100,
      percent: total(rows, "maximum") ? Math.round(total(rows, "score") * 1000 / total(rows, "maximum")) / 10 : null,
    })), "batch attempts:number average:number percent:percent", "Average marks per submission. Percentage uses all available marks.");
    table("Homework set and checked", await mine("homework", "teacher_id"), "date batch homework done:number total:number checked:number", "Done is student-reported. Teacher checks are not recorded.");
    table("Student feedback", await feedback(ctx, id), "batch subject responses:number rating:number status", "Anonymous ratings out of five. Small groups are withheld.");
    const rooms = await mine("live_classes", "teacher_id");
    table("Live classes and doubts", rooms, "date batch title status joined:number answered:number", "Doubts marked answered in hosted rooms. Who answered is not recorded.");
    const upcoming = (await read("classes", { from: today, to: addDays(today, 30) })).filter(r => r.teacher_id === id &&
      ["scheduled", "extra"].includes(String(r.status)) && Date.parse(r.date + "T" + r.start + ":00+05:30") > +now);
    table("Upcoming classes", upcoming, "date start end batch subject room", "Next 30 days.");
  } else if (kind === "parent") {
    const children = await mine("parents", "id");
    table("Linked students", children, "student branch");
    const requests = await db.select({ kind: serviceRequests.kind, status: serviceRequests.status, created: serviceRequests.createdAt }).from(serviceRequests)
      .where(and(branchCond(scope, serviceRequests.branchId), eq(serviceRequests.requestedBy, id), inArray(serviceRequests.studentId, children.map(r => String(r.student_id)))));
    table("Requests made", requests.map(({ created, ...r }) => ({ ...r, date: todayIST(created) })), "date kind status");
  } else if (kind === "staff") {
    const receipts = await db.select({ date: payments.receivedOn, amount: payments.amountPaise, mode: payments.mode }).from(payments)
      .where(and(branchCond(scope, payments.branchId), eq(payments.receivedBy, id)));
    const returns = await db.select({ date: refunds.refundedOn, amount: refunds.amountPaise, mode: refunds.mode }).from(refunds)
      .where(and(branchCond(scope, refunds.branchId), eq(refunds.refundedBy, id)));
    table("Collections and refunds handled", [...receipts.map(r => ({ ...r, amount: r.amount / 100 })), ...returns.map(r => ({ ...r, amount: -r.amount / 100 }))].sort(order), "date mode amount:rupees");
    table("Family contacts", await mine("contacts", "staff_id"), "date title");
  }
  return { kind: "answer" as const, card, model: { name, kind, stats: card.stats, tables: refs, not_recorded: refs.filter(r => !r.rows).map(r => r.table),
    attention: card.sections.find(s => s.heading === "Needs attention")?.text } };
}

registerTool(defineTool({
  name: "person_report", kind: "read", perm: "assistant.use", untrustedText: true,
  description: "Full report on one person by name. Search all permitted kinds together. Pass exactly the words typed. Tables return references.",
  schema: person, prepare: personReport,
}));
