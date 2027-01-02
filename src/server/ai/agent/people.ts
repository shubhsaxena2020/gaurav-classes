import { performance as teachingPerformance } from "./datasets/performance";
import { choice } from "./optional";
import { z } from "zod";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { payments, refunds, serviceRequests, students } from "@/db/schema";
import { attendancePercent, LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { AuthzError, UserError } from "@/lib/errors";
import { addDays, formatDate, formatINR, todayIST } from "@/lib/money";
import { can } from "@/lib/permissions";
import { listSlots, WEEKDAYS } from "../../timetable";
import { occurrencesForBatches } from "../../occurrences";
import { calendarPreview } from "./calendar";
import { workableBatches } from "../../access";
import { listBatches } from "../../academic";
import { branchCond } from "../../scope";
import { datasetsFor } from "./data";
import { column, display, sum, type Range, type Row } from "./datasets/base";
import { viewer } from "./datasets/family";
import { attendance } from "./datasets/learning";
import { examRows, teacherScores } from "./datasets/scores";
import { balances, movements } from "./datasets/records";
import { classHistory, feedback } from "./datasets/teaching";
import { matchRank, rivalsOf } from "./resolve";
import { defineTool, registerTool, toolByName, type ToolCtx } from "./tools";
import type { ReportCard } from "./events";
import { WorkResults, type CellType } from "./work";

const clock = (minutes: number) => (Math.floor(minutes / 60) % 12 || 12) + ":" +
  String(minutes % 60).padStart(2,"0") + (minutes < 720 ? " am" : " pm");
const time = (s: {startMin:number;endMin:number}) => clock(s.startMin) + " – " + clock(s.endMin);

const person = z.strictObject({
  name: z.string().trim().min(1).describe("As typed, without completing partial names. Use the selected option verbatim for a tie."),
  delivery: choice(["screen", "pdf", "docx", "pdf_and_docx"]).describe("Only for a complete standalone report. Choose pdf_and_docx for both PDF and Word. Omit for a specific question, comparison, or follow-up calculation."),
  by: choice(["guardian","phone_suffix","nickname"]).describe("Use the guardian name, last four phone digits or a shortened name to find a student."),
  kind: choice(["student", "teacher", "staff", "parent", "enquiry"]).describe("Only if explicitly specified"),
});
type Person = { name: string; id: string; kind: string; detail: string; profile: Row };
const order = (a: Row, b: Row) => String(b.date).localeCompare(String(a.date));
const total = (rows: Row[], key: string) => rows.reduce((n, r) => n + Number(r[key]), 0);
const groups = (rows: Row[], key: string) => Map.groupBy(rows, r => String(r[key]));
const option = (p: Person) => [p.name, p.kind, p.detail].filter(Boolean).join(" · ");

// Offer a correction for one missing, extra or substituted letter. Never open it automatically.
function nearName(input:string, name:string) {
  let a=input.trim().toLowerCase(), b=name.toLowerCase();
  if(a.length>b.length) [a,b]=[b,a];
  if(a.length<3 || b.length-a.length>1) return false;
  let i=0;
  while(i<a.length && a[i]===b[i]) i++;
  return a.slice(i+Number(a.length===b.length))===b.slice(i+1);
}

export async function personReport(ctx: ToolCtx, args: z.infer<typeof person>) {
  const { db, scope, now } = ctx;
  const today = todayIST(now);
  const family = scope.role === "student" || scope.role === "parent";
  const catalogue = datasetsFor(scope.role);
  const unavailable = new Set<string>();
  const read = async (name: string, range: Range = {}): Promise<Row[]> => {
    const ds = catalogue.find(d => d.name === name);
    if (!ds) { unavailable.add(name); return []; }
    return ds.load(ctx, range);
  };
  const people: Person[] = [];
  const linked = family ? await viewer(ctx) : null;
  if (linked) {
    people.push({ name: linked.name, id: linked.studentId, detail: "", kind: "student", profile: { student: linked.name } });
  } else {
    const sources = ["students", can(scope.role, "staff.view") ? "staff" : "teachers", "parents", "enquiries"];
    const visible = sources.filter(source => catalogue.some(d => d.name === source));
    const results = await Promise.all(visible.map(source => read(source)));
    for (const [index, source] of visible.entries()) {
      for (const row of results[index]) {
        const kind = source === "students" ? "student" : source === "parents" ? "parent" : source === "enquiries" ? "enquiry" : String(row.role);
        const id = String(row.id ?? row.student_id);
        if (kind === "parent" && people.some(p => p.kind === kind && p.id === id)) continue;
        people.push({ id, name: String(row.name ?? row.student), kind, profile: row,
          detail: [row.batches ?? row.batch ?? row.class ?? (kind === "parent" ? row.student : ""), row.branch].filter(Boolean).join(", ") });
      }
    }
  }
  const sameName = people.filter(p=>matchRank(args.name,p.name)===3);
  const ambiguous = new Set(sameName.map(p=>p.kind)).size>1;
  const eligible = people.filter(p => ambiguous || !args.kind || p.kind === args.kind);
  const exactChoice = eligible.filter(p => option(p) === args.name || option(p) + " · " + p.id.slice(-6) === args.name || p.id === args.name);
  // A fragment inside a different first name is not evidence of identity.
  const self = linked && /^(?:(?:my|the|our|linked|selected)\s+)*(?:me|myself|child|daughter|son|learner|student|she|he|her|him)$/i.test(args.name.trim());
  const by=args.by ?? (/^\d{4}$/.test(args.name) ? "phone_suffix" : undefined);
  const exactName=sameName.filter(p=>ambiguous || !args.kind || p.kind===args.kind);
  let matches = self ? people : exactChoice.length ? exactChoice : exactName.length ? exactName : eligible.filter(p => matchRank(args.name, p.name) &&
    args.name.toLowerCase().trim().split(/\s+/).every(word => p.name.toLowerCase().split(/\s+/).some(part => part.startsWith(word))));
  if(!exactChoice.length && (by==="guardian" || by==="phone_suffix")) {
    if(!can(scope.role,"students.view")) throw new AuthzError();
    if(by==="phone_suffix" && !/^\d{4}$/.test(args.name)) throw new UserError("Give just the last four digits.");
    const found=await db.select({id:students.id}).from(students).where(and(
      branchCond(scope,students.branchId),isNull(students.deletedAt),
      by==="guardian" ? sql`lower(trim(${students.guardianName}))=lower(${args.name})` :
        sql`(right(${students.phone},4)=${args.name} or right(${students.guardianPhone},4)=${args.name})`));
    const allowed=new Set(found.map(p=>p.id));
    matches=people.filter(p=>p.kind==="student" && allowed.has(p.id));
  }
  if (linked && !matches.length) {
    // A shared first name is not permission to search outside the linked account.
    if (!by && args.name.trim().split(/\s+/).some(part => matchRank(part, linked.name) === 2))
      return { kind: "clarify" as const, question: "No exact match in your linked records. Did you mean this student?", options: [option(people[0])] };
    throw new AuthzError();
  }
  const suggestion=!matches.length && !by;
  if(suggestion) matches=eligible.filter(p=>nearName(args.name,p.name) || p.name.split(" ").some(part=>nearName(args.name,part)));
  if (suggestion && !matches.length) {
    const parts = args.name.trim().toLowerCase().split(/\s+/).filter(w => w.length >= 3);
    if (parts.length > 1) {
      // Interleave matches by name part and role so one common first name cannot fill the menu.
      const groups = parts.flatMap(part => {
        const hits = people.filter(p => p.name.toLowerCase().split(/\s+/).includes(part));
        return [...Map.groupBy(hits, p => p.kind).values()].map(group => group.sort((a,b) => a.id.localeCompare(b.id)));
      });
      matches = [...new Set(Array.from({ length: 6 }, (_, i) => groups.flatMap(g => g[i] ? [g[i]] : [])).flat())];
    }
  }
  if (!matches.length) throw new UserError("No matching person in your records. I cannot identify someone by appearance. Please give their registered name.");
  if (!linked && matches.length === 1 && !exactChoice.length && !by && !suggestion) {
    const rivals = rivalsOf(ctx.userText, matches[0].name, eligible.map(p => p.name));
    matches.push(...eligible.filter(p => rivals.includes(p.name)));
  }
  if (matches.length > 1 || suggestion) {
    const choices = matches.map(option);
    return { kind: "clarify" as const, question: suggestion ? "No exact match in your records. Did you mean one of these people?" : "Which person do you mean?", options: choices.slice(0, 6).map((label, i) =>
      choices.indexOf(label) === choices.lastIndexOf(label) ? label : label + " · " + matches[i].id.slice(-6)) };
  }
  const { name, kind, id, profile } = matches[0];
  const source = { tool: "person_report", args: { name: id, kind } };
  const card: ReportCard = { type: "report", title: name, subtitle: column(kind).label + " report", asOf: now.toISOString(), source, stats: [], sections: [] };
  const refs: { table: string; ref: string; rows: number; columns: string[] }[] = [];
  const highlights: Record<string, unknown> = {};
  const table = (heading: string, rows: Row[], keys: string, note?: string) => {
    const columns = keys.split(" ").map(key => {
      const [k, t] = key.split(":");
      return column(k, (t ?? (k === "date" ? "date" : "text")) as CellType);
    });
    const result = (ctx.results ??= new WorkResults()).add({ title: name + " · " + heading, basis: [name, heading, note].filter(Boolean).join(". "),
      asOf: card.asOf, columns, rows: rows.map(r => Object.fromEntries(columns.map(c => [c.key, r[c.key] || (r[c.key] === 0 ? 0 : null)]))),
      source: { tool: source.tool, args: { ...source.args, table: heading } } });
    if (["Profile", "Batches", "Teacher remarks", "Homework", "Requests", "Active fees"].includes(heading))
      highlights[heading] = result.rows.slice(0, heading === "Batches" ? 30 : 4);
    refs.push({ table: heading, ref: result.ref, rows: rows.length, columns: columns.map(c => c.key) });
    card.sections.push({ heading, text: rows.length ? note : "Not recorded.", columns: columns.map(c => c.label),
      rows: result.rows.map(r => columns.map(c => display(r[c.key], c.type))) });
  };
  const mine = async (ds: string, key = "student_id") => (await read(ds, key === "student_id" ? { studentIds: [id] } : key === "teacher_id" ? { teacherId: id } : {})).filter(r => linked || r[key] === id);
  const stats = (label: string, n: number | string) => card.stats.push({ label, value: String(n) });
  if (kind !== "student") table("Profile", [profile], kind === "enquiry" ? "name class school branch batch date status reviewed reason message"
    : kind === "parent" ? "name branch" : "name role branch status subjects classes_per_week:number");
  if (kind === "student") {
    const warnings: string[] = [];
    const finance = can(scope.role, "fees.view") || (!!linked && can(scope.role, "statement.view"));
    const [memberships, days, exams, transactions] = await Promise.all([
      mine("enrolments"), attendance(ctx, {}, linked ?? undefined, false, id),
      examRows(ctx, { studentIds: [id] }, linked ?? undefined), finance ? movements(ctx, id, {}, !!linked) : [],
    ]);
    const joined = memberships.map(m=>String(m.date)).sort()[0] ?? null;
    table("Profile", [{...profile,joined}],linked ? "student" : "student class school branch status joined:date");
    days.sort(order);
    const [assignments, rows, requests, papers] = await Promise.all([
      mine(linked ? "homework" : "submissions"), finance ? balances(ctx, id, transactions) : [], mine("requests"), linked ? [] : read("tests"),
    ]);
    if (!linked) table("Batches", memberships.map(e => ({...e,since:e.date})), "batch course since:date status");
    else table("Batches", memberships.map(e=>({...e,since:e.date})), "batch since:date");
    if (finance) {
      const open = rows.flatMap(r => r.instalments).filter(i => i.balance > 0).sort((a, b) => a.date.localeCompare(b.date));
      const next = open.find(i=>i.status!=="overdue");
      highlights.next_due = next ? { date: next.date, amount_rupees: next.balance } : null;
      const fees = rows.map(r => r.fee);
      const overdue = sum(fees.map(r => r.overdue), "rupees");
      const latest=transactions.find(r=>r.kind==="payment");
      highlights.latest_receipt=latest ? {receipt:latest.receipt,date:latest.date,amount_rupees:latest.received,mode:latest.mode} : null;
      highlights.discount_rupees=fees.length ? sum(fees.map(r=>r.discount),"rupees") : null;
      if(fees.length) highlights.discount_applied=fees.some(r=>r.discount>0);
      highlights.original_schedule=rows.flatMap(r=>r.instalments.map(({batch,date,amount})=>({batch,date,amount})));
      highlights.total_overdue_rupees = overdue;
      highlights.overdue = { amount_rupees: overdue, since: open.find(i=>i.status==="overdue")?.date ?? null };
      if (fees.length) stats("Balance", formatINR(Math.round(sum(fees.map(r => r.balance), "rupees") * 100)));
      if (overdue > 0) warnings.push(formatINR(Math.round(overdue * 100)) + " overdue" + (open[0] ? " since " + formatDate(open[0].date) : "") + ". Review the unpaid instalments.");
      table("Active fees", fees, "batch discount:rupees total:rupees paid:rupees balance:rupees overdue:rupees overdue_since:date next_due:date");
      table("Instalments", rows.flatMap(r => r.instalments), "batch date amount:rupees paid:rupees balance:rupees status");
      table("Receipts and refunds", transactions.sort(order), "date batch receipt kind mode net:rupees");
    }
    const months = Array.from(Map.groupBy(days, r => String(r.date).slice(0, 7)), ([month, rows]) => {
      const present = total(rows, "present"), late = total(rows, "late"), absent = total(rows, "absent"), leave = total(rows, "leave"), medical = total(rows, "medical");
      return { month, present, late, absent, leave, medical, counted_lessons: rows.reduce((n,r) => n + r.classes, 0), attended_lessons: present + late + leave + medical, percent: attendancePercent(present, late, absent, leave, medical) };
    });
    if (months[0]?.percent != null) {
      stats("Latest attendance", months[0].percent + "%");
      if (months[0].percent < LOW_ATTENDANCE_PERCENT) warnings.push(months[0].month + " attendance below " + LOW_ATTENDANCE_PERCENT + "%.");
    }
    table("Monthly attendance", months, "month present:number late:number absent:number leave:number medical:number percent:percent", "Only absences lower the percentage.");
    table("Absences, latest first", days.filter(d => d.absent), "date batch");
    const scores = exams.marks.sort(order);
    highlights.latest_absence=days.find(d=>d.absent)?.date ?? null;
    if (scope.role === "teacher") highlights.latest_absence_marked_by_you = days.find(d => d.marked_absent_by_me)?.date ?? null;
    highlights.attendance = months.slice(0, 12);
    highlights.tests = scores.slice(0, 3).map(({ date, test, duration_minutes, questions, score, maximum, correct, wrong, skipped, rank, participants }) => ({ date, test, duration_minutes, questions, score, maximum, correct, wrong, skipped, rank, participants }));
    stats(linked ? "Released tests" : "Tests taken", scores.length);
    table(linked ? "Released results" : "Test results", scores, "date batch test score:number maximum:number rank:number participants:number batch_average:number correct:number wrong:number skipped:number");
    if (!linked) {
      const taken = new Set(scores.map(s => s.test_id));
      const other = papers.filter(t => t.status !== "draft" && !taken.has(t.test_id) &&
        memberships.some(e => e.status === "active" && e.batch_id === t.batch_id && String(e.date) <= String(t.date)));
      if (other.length) {
        // File templates need the original phase and end date. In chat use one unambiguous schedule column.
        highlights.tests_without_submission = other.map(({ batch, test, status, date }) => ({ batch, test, status, end_date: date }));
        table("Other batch tests", other.sort(order), "date batch test status", "No submitted result recorded for this student.");
        const section = card.sections.at(-1)!;
        section.columns = ["Batch","Test","Schedule"];
        section.rows = other.map(t=>[String(t.batch),String(t.test), t.status === "upcoming" ? "Starts " + formatDate(String(t.starts)) :
          (t.status === "open" ? "Open until " : "Ended ") + formatDate(String(t.date))]);
      }
    }
    const areas = Array.from(Map.groupBy(exams.parts, r => JSON.stringify([r.subject, r.topic])), ([, rows]) => {
      const max = total(rows, "maximum"), score = total(rows, "score");
      return { subject: rows[0].subject, topic: rows[0].topic, percent: max ? Math.round(score / max * 1000) / 10 : null };
    }).sort((a, b) => Number(a.percent) - Number(b.percent));
    table("Weak and strong topics", areas, "subject topic percent:percent", "Lowest to highest share of available marks, across all recorded tests.");
    if (areas.length >= 2) {
      const topic = (r: Row) => [r.subject, r.topic].filter(Boolean).join(" · ");
      stats("Lowest topic", topic(areas[0]));
      stats("Highest topic", topic(areas[areas.length - 1]));
    }
    if (areas.some(a=>Number(a.percent)<0)) {
      highlights.scoring = "A negative score means marks were lost for wrong answers.";
      warnings.push(highlights.scoring as string);
    }
    highlights.weakest = areas.length >= 2 ? areas.slice(0, 3) : [];
    highlights.strongest = areas.length >= 2 ? areas.slice(-3).reverse() : [];
    const tasks: Row[] = linked ? assignments.map(r => ({ ...r, homework: r.title, date: r.due_date })) : assignments;
    const late = tasks.filter(h => h.status === "overdue").length;
    if (late) warnings.push(late + " overdue homework items.");
    highlights.untrusted_homework = tasks.sort(order).slice(0,3).map(({homework,status,date,instructions})=>({homework,status,date,instructions}));
    highlights.untrusted_requests = requests.sort(order).slice(0,3).map(({kind,status,reason})=>({kind,status,reason}));
    table("Homework", tasks.sort(order), linked ? "due_date:date batch subject title instructions assigned_at_ist status submitted:date" : "date batch subject homework status submitted:date");
    if (scope.role === "parent") table("Teacher feedback", await read("teacher_feedback"), "date teacher comment");
    if (!linked) {
      const [remarks, live, contacts] = await Promise.all([mine("remarks"), mine("live_joins"), mine("contacts")]);
      highlights.untrusted_remarks = remarks.sort(order).slice(0,3).map(({date,remark})=>({date,remark}));
      table("Teacher remarks", remarks.sort(order), "date teacher remark");
      table("Live classes joined", live.sort(order), "date batch title teacher minutes:number");
      table("Last recorded contact", contacts.sort(order).slice(0, 1), "date title staff", "WhatsApp link marked sent. Delivery is not recorded.");
    }
    table("Requests", requests, "date kind start:date end:date status reason decision");
    card.sections.unshift({ heading: "Needs attention", text: warnings.join(" ") || "No alerts in the available records." });
  } else if (kind === "teacher") {
    const batches = (await listBatches(db, scope, { includeInactive: true })).filter(b => b.teachers.some(t => t.id === id));
    stats("Batches", batches.length);
    stats("Classes per week", Number(profile.classes_per_week));
    table("Batches", batches.map(b => ({ batch: b.name, course: b.programmeName, students: b.enrolled })), "batch course students:number");
    const weekly = can(scope.role,"timetable.view") ? (await listSlots(db,scope)).filter(s => s.teacherId === id) : [];
    const days = WEEKDAYS.map(day => day.slice(0,3).toLowerCase());
    const grid = new Map<string, Row>();
    for (const slot of weekly.sort((a,b) => a.startMin-b.startMin || a.endMin-b.endMin)) {
      const key = time(slot).replaceAll(":00","").replace(/ (am|pm) – (.*) \1$/,"–$2 $1"), day = days[slot.weekday-1];
      const row: Row = grid.get(key) ?? { time:key, ...Object.fromEntries(days.map(d => [d,"–"])) };
      row[day] = [slot.batchName,slot.subject,slot.room].filter(Boolean).join(" · ");
      grid.set(key,row);
    }
    table("Weekly timetable", [...grid.values()], "time " + days.join(" "));
    const [lessons, tests, assignments] = await Promise.all([classHistory(ctx, id), mine("tests", "teacher_id"), mine("homework", "teacher_id")]);
    const history = lessons.filter(r => r.date <= today && (r.status === "completed" || r.status === "cancelled" || r.students != null)).sort(order);
    const review=await teachingPerformance(ctx,name,{teacherId:id,history,tests});
    highlights.monthly={rows:review.rows,change:review.change,next:review.next,basis:review.note};
    table("Monthly comparison",review.rows,"period attendance:percent absent:number counted:number marks:percent attempts:number",review.note);
    const comparison=card.sections.pop()!;
    comparison.chart=review.chart;
    if(history.length) card.sections.unshift({heading:"Needs attention",text:review.change+" "+review.next},comparison);
    else {
      comparison.text=review.note+" "+review.change+" "+review.next;
      card.sections.unshift(comparison);
    }
    const completed = history.filter(h => h.status === "completed");
    const recorded = completed.length || history.some(h => h.students != null);
    stats("Classes taken", recorded ? completed.length : "Not recorded");
    stats("Cancelled", history.length ? history.filter(h => h.status === "cancelled").length : "Not recorded");
    stats("Covered for others", recorded ? completed.filter(h => h.covered === "yes").length : "Not recorded");
    table("Classes and attendance", history, "date batch subject status covered students:number absent:number attendance:percent", "Taken means marked completed. A cover has a different teacher on the weekly timetable.");
    table("Tests made", tests.sort(order).map(t => ({...t,last_day:t.date})), "last_day:date batch test status submitted:number");
    if (can(scope.role, "tests.manage")) table("Results by batch", (await teacherScores(ctx, tests)).map(r => ({
      ...r,average:r.maximum ? r.average+" of "+r.maximum : null })),
      "batch attempts:number average percent:percent", "Average marks per submission. Percentage uses all available marks.");
    table("Homework set and checked", assignments, "date batch homework done:number total:number checked:number", "Done is student-reported. Teacher checks are not recorded.");
    table("Student feedback", await feedback(ctx, id), "batch subject responses:number rating:number status", "Anonymous ratings out of five. Small groups are withheld.");
    const rooms = await mine("live_classes", "teacher_id");
    table("Live classes and doubts", rooms, "date batch title status joined:number answered:number", "Doubts marked answered in hosted rooms. Who answered is not recorded.");
    if (can(scope.role,"timetable.view")) {
      const regular = new Set(weekly.map(s => s.id));
      const ids = (await workableBatches(db,scope)).map(b => b.id);
      const upcoming = await calendarPreview(db, tx => occurrencesForBatches(tx, ids, today, addDays(today, 13)));
      const changes = upcoming.flatMap(s => {
        if (s.teacherId !== id && !(s.slotId && regular.has(s.slotId))) return [];
        if (Date.parse(s.date+"T00:00:00+05:30") + s.startMin*60000 <= +now) return [];
        const exceptions = s.badges.filter(b => b.kind !== "room").map(b => {
          if (b.kind === "substitute") return s.teacherId === id ? "Covering for another teacher" : "Covered by " + (s.teacherName || "another teacher");
          return b.text.replace(/(\d\d):(\d\d)-(\d\d):(\d\d)/g,(_,a,m,b,n)=>clock(+a*60 + +m)+" – "+clock(+b*60 + +n));
        });
        return exceptions.length ? [{date:s.date,time:time(s),batch:s.batchName,subject:s.subject,change:exceptions.join(". ")}] : [];
      });
      if (changes.length) table("Changes in the next 14 days",changes,"date time batch subject change");
      else {
        table("Next 14 days", [{schedule:"Next 14 days follow the weekly timetable."}], "schedule");
      }
      highlights.upcoming_changes = changes;
    } else unavailable.add("classes");
  } else if (kind === "parent") {
    const children = await mine("parents", "id");
    table("Linked students", children, "student branch");
    const requests = await db.select({ kind: serviceRequests.kind, status: serviceRequests.status, created: serviceRequests.createdAt }).from(serviceRequests)
      .where(and(branchCond(scope, serviceRequests.branchId), eq(serviceRequests.requestedBy, id), inArray(serviceRequests.studentId, children.map(r => String(r.student_id)))));
    table("Requests made", requests.map(({ created, ...r }) => ({ ...r, date: todayIST(created) })), "date kind status");
  } else if (kind === "staff" && can(scope.role, "fees.view")) {
    const receipts = await db.select({ date: payments.receivedOn, amount: payments.amountPaise, mode: payments.mode }).from(payments)
      .where(and(branchCond(scope, payments.branchId), eq(payments.receivedBy, id)));
    const returns = await db.select({ date: refunds.refundedOn, amount: refunds.amountPaise, mode: refunds.mode }).from(refunds)
      .where(and(branchCond(scope, refunds.branchId), eq(refunds.refundedBy, id)));
    table("Collections and refunds handled", [...receipts.map(r => ({ ...r, amount: r.amount / 100 })), ...returns.map(r => ({ ...r, amount: -r.amount / 100 }))].sort(order), "date mode amount:rupees");
    table("Family contacts", await mine("contacts", "staff_id"), "date title");
  }
  if (unavailable.size) card.sections.push({ heading: "Not available for your role", text: [...unavailable].map(k => column(k).label).join(", ") });
  return { kind: "answer" as const, card, model: { name, kind, highlights, stats: card.stats, tables: refs, not_recorded: refs.filter(r => !r.rows).map(r => r.table),
    attention: card.sections.find(s => s.heading === "Needs attention")?.text } };
}

registerTool(defineTool({
  name: "person_report", kind: "read", perm: "assistant.use", untrustedText: true,
  description: "Full report on one person by name or, for office staff, guardian or phone ending. Search all permitted kinds together. Pass exactly the words typed. Tables return references.",
  schema: person,
  async prepare(ctx, args) {
    const result = await personReport(ctx, args);
    if (result.kind !== "answer" || !args.delivery) return result;
    if (args.delivery === "screen") {
      const summary = result.card.stats.map(s => s.label + " " + s.value).join(" · ");
      return { ...result, summary: result.card.title + (summary ? " — " + summary : "") };
    }
    if (args.delivery === "pdf_and_docx") {
      return toolByName("make_file")!.prepare(ctx, { formats: ["pdf", "docx"], title: result.card.title,
        blocks: [{ type: "person_report", ref: result.model.tables[0].ref }], complete: true });
    }
    const { makeFile } = await import("./make-file");
    const card = await makeFile(ctx, { format: args.delivery, title: result.card.title,
      blocks: [{ type: "person_report", ref: result.model.tables[0].ref }] });
    return { kind: "answer", card, model: { ready: true, format: card.format }, summary: "The full report is ready." };
  },
}));
