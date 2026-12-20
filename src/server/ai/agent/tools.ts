import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { aiSourceDocs, batches, feePlans, payments } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { addDays, formatDate, formatINR, isRealDate, todayIST } from "@/lib/money";
import { can, type Permission } from "@/lib/permissions";
import { ANNOUNCEMENT_CATEGORIES, createAnnouncement } from "../../announcements";
import { getSheet, saveSheet, TEACHER_EDIT_DAYS } from "../../attendance";
import { duesSummary, listStudentFees, pageDues, PAYMENT_MODES, recordPayment, type PaymentMode } from "../../fees";
import { clean, createStudent, enrolStudent, findDuplicatePhone, listEnrolments, listStudents } from "../../students";
import { duplicateWarning } from "./dup-warning";
import { listTests, setTestPublished, unreviewedCount } from "../../tests";
import { workableBatches } from "../../access";
import { assertAiSwitches } from "./call";
import { assistantPaymentKey } from "../key-namespace";
import { assertBranch, branchCond, type Scope } from "../../scope";
import type { ChatLlm, ToolDef } from "./llm";
import { resolveBatch, resolveBranch, resolveRoster, resolveStudent, type Clarify } from "./resolve";

export type Card = { type: "result"; title: string; text?: string; columns?: string[]; rows?: string[][] };
export type PreviewLines = { title: string; lines: { label: string; value: string }[]; warnings?: string[] };
export type Prepared =
  | { kind: "answer"; model: unknown; card?: Card }
  | ({ kind: "clarify" } & Omit<Clarify, "clarify">)
  | { kind: "error"; message: string; /** the message quotes stored text (batch, branch or test names), written by other people: reading it taints the turn */ stored?: boolean }
  | { kind: "preview"; payload: Record<string, unknown>; preview: PreviewLines };
export type ExecResult = { message: string; link?: { href: string; label: string }; kick?: boolean };
export type ToolCtx = { /** set by the loop once a tool in this turn returned text written by other people (see ToolDefn.untrustedText) */ tainted?: boolean; /** the user's own message, used to catch a model completing a half-typed name */ userText?: string; /** set by the loop when the model reached for a tool or action this account does not hold */ denied?: boolean; db: DB; scope: Scope; ip: string; now: Date; /** the pending action id, used as an idempotency key */ actionId?: string; llm?: ChatLlm; calls?: { n: number }; /** for a tool that runs for minutes: called before each durable write; throws when the person's access or the branch switch changed since Confirm */ fence?: (tx: DB) => Promise<void> };

export type ToolDefn<S extends z.ZodType = z.ZodType> = {
  name: string;
  description: string;
  perm: Permission;
  kind: "read" | "write";
  schema: S;
  /** The tool returns free text written by other people (test titles, paper titles, student names). A turn that read it cannot prepare a write. */
  untrustedText?: boolean;
  prepare(ctx: ToolCtx, args: z.infer<S>): Promise<Prepared>;
  /** Runs a confirmed write through the same server function the screens use. `payload` is exactly what the preview showed. */
  execute?(ctx: ToolCtx, payload: Record<string, unknown>): Promise<ExecResult>;
};

const date = z.string().trim().describe("A date as YYYY-MM-DD, or the word today or yesterday");
export function toDate(v: string | undefined, now: Date): string {
  const t = todayIST(now);
  const s = (v ?? "").trim().toLowerCase();
  if (!s || s === "today") return t;
  if (s === "yesterday") return addDays(t, -1);
  return s;
}
const clear = (q: string | undefined) => (q ?? "").trim();
const err = (message: string): Prepared => ({ kind: "error", message });
/** An error whose text quotes stored labels (batch, branch, test names). */
const errStored = (message: string): Prepared => ({ kind: "error", message, stored: true });
/** The error of a failed lookup, carrying whether it quoted stored text. */
const fail = (r: { error: string; stored?: boolean }): Prepared => ({ kind: "error", message: r.error, stored: r.stored });
const rupees = (paise: number) => formatINR(paise);
/** A write is only prepared where the assistant is switched on for the branch it touches (the branch of the batch, student or test). */
const gate = (ctx: ToolCtx, branchId: string) => assertAiSwitches(ctx.db, ctx.scope, "assistant", { branchId });
const defineTool = <S extends z.ZodType>(t: ToolDefn<S>): ToolDefn => t as unknown as ToolDefn;

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------
const listBatches = defineTool({
  name: "list_batches",
  description: "List the batches (classes) this user can work with, optionally filtered by a word in the name.",
  perm: "attendance.mark",
  kind: "read",
  untrustedText: true,
  schema: z.object({ query: z.string().optional().describe("Optional word to filter batch, course or branch names") }),
  async prepare(ctx, a) {
    const all = (await workableBatches(ctx.db, ctx.scope)).filter((b) => b.active);
    const q = clear(a.query).toLowerCase();
    const rows = (q ? all.filter((b) => `${b.name} ${b.programmeName} ${b.branchName}`.toLowerCase().includes(q)) : all).slice(0, 15);
    return { kind: "answer", model: { batches: rows.map((b) => ({ name: b.name, course: b.programmeName, branch: b.branchName })) }, card: { type: "result", title: `Batches (${rows.length})`, columns: ["Batch", "Course"], rows: rows.map((b) => [b.name, b.programmeName]) } };
  },
});

const findStudents = defineTool({
  name: "find_students",
  description: "Search students by name (or part of a name). Returns class, branch and active batches.",
  perm: "students.view",
  kind: "read",
  untrustedText: true,
  schema: z.object({ query: z.string().min(1).describe("Student name or part of it"), batch: z.string().optional().describe("Optional batch name to narrow down") }),
  async prepare(ctx, a) {
    let batchId: string | undefined;
    if (clear(a.batch)) {
      const b = await resolveBatch(ctx.db, ctx.scope, a.batch!, ctx.userText);
      if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
      if (!b.ok) return fail(b);
      batchId = b.value.id;
    }
    const rows = await listStudents(ctx.db, ctx.scope, { q: a.query, batchId, limit: 10 });
    const enr = rows.length ? (await listEnrolments(ctx.db, ctx.scope, { status: "active" })).filter((x) => rows.some((r) => r.id === x.studentId)) : [];
    const out = rows.map((s) => ({ name: s.name, className: s.className, branch: s.branchName, batches: enr.filter((e) => e.studentId === s.id).map((e) => e.batchName) }));
    return { kind: "answer", model: { count: out.length, students: out }, card: { type: "result", title: `Students matching "${a.query}" (${out.length})`, columns: ["Name", "Class", "Batches", "Phone"], rows: rows.map((s, i) => [s.name, s.className || "-", out[i].batches.join(", ") || "-", `******${s.phone.slice(-4)}`]) } };
  },
});

const duesTool = defineTool({
  name: "fee_dues",
  description: "Fee dues. With a branch (or nothing): total pending and overdue money for that branch or all branches in reach. With a student: that student's fee status per batch.",
  perm: "fees.view",
  kind: "read",
  // Conservative until the structured numbers are separated from the labels: the per-student answer carries stored batch names and the branch answer a stored
  // branch name, which no roster-name check can see. A turn that read it cannot prepare a write.
  untrustedText: true,
  schema: z.object({ branch: z.string().optional().describe("Branch name; leave out for every branch the user can see"), student: z.string().optional().describe("Student name, to see one student's fees") }),
  async prepare(ctx, a) {
    if (clear(a.student)) {
      const s = await resolveStudent(ctx.db, ctx.scope, a.student!, { userText: ctx.userText });
      if ("clarify" in s) return { kind: "clarify", question: s.question, options: s.options };
      if (!s.ok) return fail(s);
      const rows = (await listStudentFees(ctx.db, ctx.scope, s.value.id)).filter((r) => r.status === "active");
      return { kind: "answer", model: { student: s.value.name, enrolments: rows.map((r) => ({ batch: r.batchName, totalFee: rupees(r.totalFeePaise), paid: rupees(r.netPaidPaise), balance: rupees(r.balancePaise) })) }, card: { type: "result", title: `Fees of ${s.value.name}`, columns: ["Batch", "Total", "Paid", "Balance"], rows: rows.map((r) => [r.batchName, rupees(r.totalFeePaise), rupees(r.netPaidPaise), rupees(r.balancePaise)]) } };
    }
    let branchId: string | undefined;
    let label = "all your branches";
    if (clear(a.branch)) {
      const b = await resolveBranch(ctx.db, ctx.scope, a.branch);
      if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
      if (!b.ok) return fail(b);
      branchId = b.value.id;
      label = b.value.name;
    }
    const d = await duesSummary(ctx.db, ctx.scope, { branchId });
    return { kind: "answer", model: { scope: label, pending: rupees(d.balancePaise), overdue: rupees(d.overduePaise), studentsWithDues: d.count, studentsOverdue: d.overdueCount }, card: { type: "result", title: `Fee dues: ${label}`, columns: ["Pending", "Overdue", "Students with dues"], rows: [[rupees(d.balancePaise), rupees(d.overduePaise), String(d.count)]] } };
  },
});

const topDues = defineTool({
  name: "top_dues",
  description: "List the students with fee dues, most overdue first: name, batch, pending, overdue and next due date. Use for 'who has dues' questions. For totals only, use fee_dues.",
  perm: "fees.view",
  kind: "read",
  // Student names are text other people wrote, so (like find_students) a turn that read this cannot prepare a write. No phone numbers are returned.
  untrustedText: true,
  schema: z.object({ top: z.number().int().min(1).max(20).optional().describe("How many students to list (default 5)"), branch: z.string().optional().describe("Branch name; leave out for every branch the user can see") }),
  async prepare(ctx, a) {
    let branchId: string | undefined;
    let label = "all your branches";
    if (clear(a.branch)) {
      const b = await resolveBranch(ctx.db, ctx.scope, a.branch);
      if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
      if (!b.ok) return fail(b);
      branchId = b.value.id;
      label = b.value.name;
    }
    const page = await pageDues(ctx.db, ctx.scope, { branchId, sort: "overdue", size: a.top ?? 5, today: todayIST(ctx.now) });
    const out = page.rows.map((r) => ({ name: r.studentName, batch: r.batchName, pending: rupees(r.balancePaise), overdue: rupees(r.overduePaise), nextDue: r.nextDueOn ? formatDate(r.nextDueOn) : "-" }));
    return { kind: "answer", model: { scope: label, shown: out.length, moreExist: page.next !== null, students: out }, card: { type: "result", title: `Fee dues: ${label} (top ${out.length})`, columns: ["Student", "Batch", "Pending", "Overdue", "Next due"], rows: out.map((o) => [o.name, o.batch, o.pending, o.overdue, o.nextDue]) } };
  },
});

const attendanceStatus = defineTool({
  name: "attendance_status",
  description: "Show the attendance sheet of a batch for a date: how many are present, and who is absent, late or on leave.",
  perm: "attendance.mark",
  kind: "read",
  // Student names on the sheet can come from a public admission form.
  untrustedText: true,
  schema: z.object({ batch: z.string().min(1), date: date.optional() }),
  async prepare(ctx, a) {
    const b = await resolveBatch(ctx.db, ctx.scope, a.batch, ctx.userText);
    if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
    if (!b.ok) return fail(b);
    const day = toDate(a.date, ctx.now);
    if (!isRealDate(day)) return err("That date is not valid.");
    const sheet = await getSheet(ctx.db, ctx.scope, b.value.id, day);
    if (sheet.blocked) return errStored(sheet.blocked);
    const not = sheet.rows.filter((r) => r.status !== "present");
    return { kind: "answer", model: { batch: b.value.name, date: day, saved: sheet.saved, students: sheet.rows.length, present: sheet.rows.length - not.length, notPresent: not.map((r) => ({ name: r.name, status: r.status === "medical" ? "leave" : r.status })) }, card: { type: "result", title: `${b.value.name}, ${formatDate(day)}${sheet.saved ? "" : " (not marked yet)"}`, columns: ["Student", "Status"], rows: not.length ? not.map((r) => [r.name, r.status]) : [["Everyone present", ""]] } };
  },
});

const listTestsTool = defineTool({
  name: "list_tests",
  description: "List recent tests (drafts and published) of the user's batches.",
  perm: "tests.manage",
  kind: "read",
  untrustedText: true,
  schema: z.object({ batch: z.string().optional() }),
  async prepare(ctx, a) {
    let rows = await listTests(ctx.db, ctx.scope, ctx.now);
    if (clear(a.batch)) {
      const b = await resolveBatch(ctx.db, ctx.scope, a.batch!, ctx.userText);
      if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
      if (!b.ok) return fail(b);
      rows = rows.filter((r) => r.batchId === b.value.id);
    }
    rows = rows.slice(0, 10);
    return { kind: "answer", model: { tests: rows.map((r) => ({ title: r.title, batch: r.batchName, phase: r.phase, questions: r.questions })) }, card: { type: "result", title: `Tests (${rows.length})`, columns: ["Title", "Batch", "Status", "Questions"], rows: rows.map((r) => [r.title, r.batchName, r.phase, String(r.questions)]) } };
  },
});

const sourcesTool = defineTool({
  name: "list_paper_sources",
  description: "List the past papers and notes uploaded for the test generator, by exam, year and subject. Use it before generating a test to say what material exists.",
  perm: "tests.manage",
  kind: "read",
  untrustedText: true,
  schema: z.object({ exam: z.string().optional() }),
  async prepare(ctx, a) {
    const rows = await ctx.db.select({ title: aiSourceDocs.title, exam: aiSourceDocs.exam, year: aiSourceDocs.year, subject: aiSourceDocs.subjectName, status: aiSourceDocs.status }).from(aiSourceDocs).where(and(isNull(aiSourceDocs.deletedAt), branchCond(ctx.scope, aiSourceDocs.branchId))).limit(60);
    const q = clear(a.exam).toLowerCase();
    const list = q ? rows.filter((r) => `${r.exam} ${r.title}`.toLowerCase().includes(q)) : rows;
    return { kind: "answer", model: { sources: list }, card: { type: "result", title: `Paper sources (${list.length})`, columns: ["Title", "Exam", "Year", "Subject", "Status"], rows: list.map((r) => [r.title, r.exam || "-", r.year ? String(r.year) : "-", r.subject || "-", r.status]) } };
  },
});

// ---------------------------------------------------------------------------------------------
// Writes: prepare() only builds a preview; execute() runs after the person confirms
// ---------------------------------------------------------------------------------------------
const addStudent = defineTool({
  name: "add_student",
  description: "Add a new student, optionally enrolling them in a batch. Needs a name and a 10-digit mobile number.",
  perm: "students.manage",
  kind: "write",
  schema: z.object({
    name: z.string().min(2).max(80),
    phone: z.string().describe("Mobile number as typed by the user"),
    className: z.string().optional().describe("School class, for example 10"),
    school: z.string().optional(),
    guardianName: z.string().optional(),
    guardianPhone: z.string().optional(),
    branch: z.string().optional().describe("Branch name; leave out when the user has one branch or a batch is given"),
    batch: z.string().optional().describe("Batch to enrol the student in"),
    allowDuplicatePhone: z.boolean().optional().describe("Only true after the user said to add even though the phone is already used"),
  }),
  async prepare(ctx, a) {
    let branchId = "";
    let branchName = "";
    let batchId: string | undefined;
    let batchName = "";
    let feePlanId: string | null = null;
    if (clear(a.batch)) {
      const b = await resolveBatch(ctx.db, ctx.scope, a.batch!, ctx.userText);
      if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
      if (!b.ok) return fail(b);
      batchId = b.value.id;
      batchName = b.value.name;
      branchId = b.value.branchId;
      branchName = b.value.branchName;
      feePlanId = (await ctx.db.select({ f: batches.feePlanId }).from(batches).where(eq(batches.id, b.value.id)))[0]?.f ?? null;
      if (clear(a.branch)) {
        const br = await resolveBranch(ctx.db, ctx.scope, a.branch);
        if ("ok" in br && br.ok && br.value.id !== branchId) return errStored(`The batch ${batchName} belongs to ${branchName}, not ${br.value.name}.`);
      }
    } else {
      const br = await resolveBranch(ctx.db, ctx.scope, a.branch);
      if ("clarify" in br) return { kind: "clarify", question: br.question, options: br.options };
      if (!br.ok) return fail(br);
      branchId = br.value.id;
      branchName = br.value.name;
    }
    const input = { branchId, name: a.name, phone: a.phone, guardianName: a.guardianName ?? "", guardianPhone: a.guardianPhone ?? "", className: a.className ?? "", school: a.school ?? "" };
    let c;
    try {
      c = clean(input);
    } catch (e) {
      if (e instanceof UserError) return err(e.message);
      throw e;
    }
    assertBranch(ctx.scope, branchId);
    await gate(ctx, branchId);
    const dups = await findDuplicatePhone(ctx.db, ctx.scope, c.phone);
    if (dups.length && !a.allowDuplicatePhone) return { kind: "clarify", question: `A student with this phone number already exists (${dups.map((d) => `${d.name}, ${d.branchName}`).join("; ")}). Add this student anyway?`, options: ["Yes, add anyway", "No, cancel"] };
    const planName = feePlanId ? ((await ctx.db.select({ n: feePlans.name }).from(feePlans).where(eq(feePlans.id, feePlanId)))[0]?.n ?? "") : "";
    const lines = [
      { label: "Name", value: c.name },
      { label: "Mobile", value: c.phone },
      ...(c.className ? [{ label: "Class", value: c.className }] : []),
      ...(c.school ? [{ label: "School", value: c.school }] : []),
      ...(c.guardianName || c.guardianPhone ? [{ label: "Guardian", value: `${c.guardianName}${c.guardianPhone ? ` ${c.guardianPhone}` : ""}`.trim() }] : []),
      ...(batchName ? [{ label: "Enrol in batch", value: batchName }, { label: "Fee plan", value: planName || "none set on this batch" }] : []),
    ];
    return { kind: "preview", payload: { ...c, branchId, batchId: batchId ?? null, feePlanId, confirmDuplicate: dups.length > 0 }, preview: { title: "Add student", lines, warnings: dups.length ? ["This phone number is already used by another student."] : [] } };
  },
  async execute(ctx, p) {
    // The student and the enrolment commit together or not at all (a nested transaction inside enrolStudent is a savepoint).
    return ctx.db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const s = await createStudent(tx, ctx.scope, { branchId: String(p.branchId), name: String(p.name), phone: String(p.phone), guardianName: String(p.guardianName ?? ""), guardianPhone: String(p.guardianPhone ?? ""), className: String(p.className ?? ""), school: String(p.school ?? "") }, { confirmDuplicate: !!p.confirmDuplicate, ip: ctx.ip });
    let extra = "";
    if (p.batchId) {
      await enrolStudent(tx, ctx.scope, { studentId: s.id, batchId: String(p.batchId), fee: p.feePlanId ? { feePlanId: String(p.feePlanId), discountPaise: 0, discountReason: "" } : undefined }, ctx.ip);
      extra = " and enrolled in the batch";
    }
    return { message: `Student ${s.name} added${extra}.`, link: { href: `/students/${s.id}`, label: "Open student" } };
    });
  },
});

const recordFee = defineTool({
  name: "record_fee",
  description: "Record a fee payment received for a student. Needs the student, the amount in rupees and how it was paid (cash, upi, bank or cheque; ask the user if they did not say).",
  perm: "fees.collect",
  kind: "write",
  schema: z.object({
    student: z.string().min(1),
    amountRupees: z.number().positive(),
    mode: z.enum(["cash", "upi", "bank", "cheque"]),
    batch: z.string().optional().describe("Batch, when the student is in more than one"),
    receivedOn: date.optional().describe("Date the money came; default today"),
    reference: z.string().optional().describe("UPI or cheque reference"),
    note: z.string().optional(),
  }),
  async prepare(ctx, a) {
    const paise = Math.round(a.amountRupees * 100);
    if (Math.abs(paise - a.amountRupees * 100) > 1e-6 || paise <= 0) return err("The amount must be a positive rupee value with at most 2 decimals.");
    const st = await resolveStudent(ctx.db, ctx.scope, a.student, { userText: ctx.userText });
    if ("clarify" in st) return { kind: "clarify", question: st.question, options: st.options };
    if (!st.ok) return fail(st);
    let rows = (await listStudentFees(ctx.db, ctx.scope, st.value.id)).filter((r) => r.status === "active");
    if (clear(a.batch)) {
      const b = await resolveBatch(ctx.db, ctx.scope, a.batch!, ctx.userText);
      if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
      if (!b.ok) return fail(b);
      rows = rows.filter((r) => r.batchId === b.value.id);
    }
    if (!rows.length) return err(`${st.value.name} has no active enrolment${clear(a.batch) ? " in that batch" : ""}.`);
    let target = rows.length === 1 ? rows[0] : null;
    if (!target) {
      const open = rows.filter((r) => r.balancePaise > 0);
      if (open.length === 1) target = open[0];
      else return { kind: "clarify", question: `${st.value.name} is in more than one batch. Which batch is this payment for?`, options: rows.map((r) => `${r.batchName} (balance ${rupees(r.balancePaise)})`) };
    }
    if (target.totalFeePaise <= 0) return errStored(`No fee is set for ${st.value.name} in ${target.batchName} yet. Assign a fee plan first.`);
    if (paise > target.balancePaise) return target.balancePaise <= 0 ? errStored(`${st.value.name}'s fee for ${target.batchName} is already fully paid.`) : err(`${rupees(paise)} is more than the balance due, ${rupees(target.balancePaise)}.`);
    const on = toDate(a.receivedOn, ctx.now);
    if (!isRealDate(on) || on > todayIST(ctx.now)) return err("The payment date must be a real date, not in the future.");
    await gate(ctx, st.value.branchId);
    // The same student, amount and date recorded a short while ago (on the database clock): warn with the receipt, so a payment that already went through is not recorded twice.
    const [recent] = await ctx.db.select({ receiptNo: payments.receiptNo, branchId: payments.branchId, mins: sql<number>`greatest(0, floor(extract(epoch from now() - ${payments.createdAt}) / 60))::int` }).from(payments).where(and(eq(payments.studentId, st.value.id), eq(payments.amountPaise, paise), eq(payments.receivedOn, on), sql`${payments.createdAt} > now() - interval '24 hours'`)).orderBy(desc(payments.createdAt)).limit(1);
    // Receipt number and time only if the live gate allows this person that receipt's branch; otherwise a generic warning (restricted metadata never enters the card).
    const dup = recent ? [await duplicateWarning(ctx.db, ctx.scope.userId, recent, st.value.name, paise, on)] : [];
    return {
      kind: "preview",
      payload: { branchId: st.value.branchId, enrolmentId: target.enrolmentId, studentName: st.value.name, batchName: target.batchName, amountPaise: paise, mode: a.mode, receivedOn: on, reference: a.reference ?? "", note: a.note ?? "" },
      preview: { title: "Record fee payment", lines: [{ label: "Student", value: `${st.value.name}${st.value.className ? `, class ${st.value.className}` : ""}` }, { label: "Batch", value: target.batchName }, { label: "Amount", value: rupees(paise) }, { label: "Paid by", value: a.mode }, { label: "Date", value: formatDate(on) }, { label: "Balance after", value: rupees(target.balancePaise - paise) }, ...(clear(a.reference) ? [{ label: "Reference", value: clear(a.reference) }] : []), ...(clear(a.note) ? [{ label: "Note on receipt", value: clear(a.note) }] : [])], ...(dup.length ? { warnings: dup } : {}) },
    };
  },
  async execute(ctx, p) {
    if (!PAYMENT_MODES.includes(p.mode as PaymentMode)) throw new UserError("Pick how the money was received.");
    const row = await recordPayment(ctx.db, ctx.scope, { enrolmentId: String(p.enrolmentId), amountPaise: Number(p.amountPaise), mode: p.mode as PaymentMode, reference: String(p.reference ?? ""), receivedOn: String(p.receivedOn), note: String(p.note ?? ""), idempotencyKey: ctx.actionId ? assistantPaymentKey(ctx.actionId) : undefined }, ctx.ip);
    return { message: `Recorded ${rupees(row.amountPaise)} from ${p.studentName}. Receipt ${row.receiptNo}.`, link: { href: `/receipts/${row.id}`, label: "Open receipt" } };
  },
});

const markAttendance = defineTool({
  name: "mark_attendance",
  description: "Mark students absent, late, on leave or medical (or back to present) for a batch on a date. Students not named keep the status already on the sheet (present by default). Names are matched against the batch roster.",
  perm: "attendance.mark",
  kind: "write",
  schema: z.object({
    batch: z.string().min(1),
    date: date.optional().describe("Default today"),
    absent: z.array(z.string()).optional(),
    late: z.array(z.string()).optional(),
    leave: z.array(z.string()).optional(),
    medical: z.array(z.string()).optional(),
    present: z.array(z.string()).optional().describe("Students to put back to present"),
  }),
  async prepare(ctx, a) {
    const b = await resolveBatch(ctx.db, ctx.scope, a.batch, ctx.userText);
    if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
    if (!b.ok) return fail(b);
    const day = toDate(a.date, ctx.now);
    const today = todayIST(ctx.now);
    if (!isRealDate(day)) return err("That date is not valid.");
    if (day > today) return err("Attendance cannot be marked for a future date.");
    if (ctx.scope.role === "teacher" && day < addDays(today, -TEACHER_EDIT_DAYS)) return err(`Teachers can mark or correct attendance only for the last ${TEACHER_EDIT_DAYS} days. Ask an admin.`);
    const groups: [string, string[]][] = [["absent", a.absent ?? []], ["late", a.late ?? []], ["leave", a.leave ?? []], ["medical", a.medical ?? []], ["present", a.present ?? []]];
    const names = groups.flatMap(([, n]) => n);
    if (!names.length) return err("Say which students to mark (absent, late, leave or medical).");
    const r = await resolveRoster(ctx.db, ctx.scope, b.value.id, day, names, ctx.userText);
    if (r.sheet.blocked) return errStored(r.sheet.blocked);
    if (r.problems.length) return { kind: "clarify", question: r.problems[0].question, options: r.problems[0].options };
    if (r.missing.length) return errStored(`Not in ${b.value.name} on that date: ${r.missing.join(", ")}.`);
    const status = new Map(r.sheet.rows.map((x) => [x.studentId, x.status as string]));
    const changes: { id: string; name: string; from: string; to: string }[] = [];
    for (const [code, list] of groups) {
      for (const typed of list) {
        const hit = r.found.find((f) => f.typed === typed)!;
        changes.push({ id: hit.id, name: hit.name, from: status.get(hit.id) ?? "present", to: code });
        status.set(hit.id, code);
      }
    }
    await gate(ctx, b.value.branchId);
    const ids = (c: string) => [...status].filter(([, s]) => s === c).map(([id]) => id);
    const counts = { present: ids("present").length, absent: ids("absent").length, late: ids("late").length, leave: ids("leave").length, medical: ids("medical").length };
    return {
      kind: "preview",
      payload: { branchId: b.value.branchId, batchId: b.value.id, batchName: b.value.name, date: day, changes },
      preview: { title: "Mark attendance", lines: [{ label: "Batch", value: b.value.name }, { label: "Date", value: formatDate(day) }, ...changes.map((c) => ({ label: c.name, value: c.from === c.to ? `${c.to} (no change)` : `${c.from} to ${c.to}` })), { label: "Sheet after saving", value: `${counts.present} present, ${counts.absent} absent, ${counts.late} late, ${counts.leave} leave, ${counts.medical} medical` }], warnings: r.sheet.saved ? ["Only the students named above change; everyone else keeps the status on the sheet when you press Confirm."] : [] },
    };
  },
  async execute(ctx, p) {
    // Only the named students change, applied inside the class lock on the sheet as it is at that moment (a colleague's save is never overwritten).
    const batchId = String(p.batchId);
    const date = String(p.date);
    const patch = (p.changes as { id: string; to: string }[]).map((c) => ({ studentId: c.id, to: c.to as "present" | "absent" | "late" | "leave" | "medical" }));
    const res = await saveSheet(ctx.db, ctx.scope, batchId, date, { absentIds: [], lateIds: [], patch }, ctx.ip);
    return { message: `Attendance saved for ${p.batchName}: ${res.present} present, ${res.absent} absent, ${res.late} late.` };
  },
});

const postNotice = defineTool({
  name: "post_notice",
  description: "Post a notice to the students, parents and teachers of a batch, or to everyone (target branch, any admin; target all, owner only). There is a single centre.",
  perm: "announcements.manage",
  kind: "write",
  schema: z.object({
    title: z.string().min(2).max(120),
    body: z.string().min(2).max(2000),
    target: z.enum(["all", "branch", "batch"]),
    branch: z.string().optional(),
    batch: z.string().optional(),
    category: z.enum(ANNOUNCEMENT_CATEGORIES).optional(),
  }),
  async prepare(ctx, a) {
    let branchId = "";
    let batchId = "";
    let where = "Everyone";
    if (a.target === "batch") {
      const b = await resolveBatch(ctx.db, ctx.scope, a.batch ?? "", ctx.userText);
      if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
      if (!b.ok) return fail(b);
      batchId = b.value.id;
      branchId = b.value.branchId;
      where = b.value.name;
      await gate(ctx, b.value.branchId);
    } else if (a.target === "branch") {
      const b = await resolveBranch(ctx.db, ctx.scope, a.branch);
      if ("clarify" in b) return { kind: "clarify", question: b.question, options: b.options };
      if (!b.ok) return fail(b);
      branchId = b.value.id;
      where = "Everyone";
      await gate(ctx, branchId);
    } else if (ctx.scope.role !== "super_admin") return err("Only the owner can post to everyone; name a batch instead.");
    return { kind: "preview", payload: { target: a.target, branchId, batchId, title: a.title.trim(), body: a.body.trim(), category: a.category ?? "general" }, preview: { title: "Post notice", lines: [{ label: "To", value: `${where}: students, parents and teachers` }, { label: "Category", value: a.category ?? "general" }, { label: "Title", value: a.title.trim() }, { label: "Message", value: a.body.trim() }] } };
  },
  async execute(ctx, p) {
    await createAnnouncement(ctx.db, ctx.scope, { target: p.target as "all" | "branch" | "batch", branchId: String(p.branchId), batchId: String(p.batchId), title: String(p.title), body: String(p.body), category: p.category as (typeof ANNOUNCEMENT_CATEGORIES)[number] }, ctx.ip);
    return { message: "Notice posted.", kick: true };
  },
});

export const flaggedCount = (db: DB, testId: string): Promise<number> => unreviewedCount(db, testId);

const publishTest = defineTool({
  name: "publish_test",
  description: "Publish a draft test so students can see it. Refused while AI-flagged questions are still unreviewed.",
  perm: "tests.manage",
  kind: "write",
  schema: z.object({ test: z.string().min(1).describe("Test title or part of it") }),
  async prepare(ctx, a) {
    const rows = (await listTests(ctx.db, ctx.scope, ctx.now)).filter((t) => t.phase === "draft");
    const q = a.test.toLowerCase();
    const hits = rows.filter((t) => t.title.toLowerCase().includes(q));
    if (!hits.length) return err(`No draft test matches "${a.test}".`);
    if (hits.length > 1) return { kind: "clarify", question: `Which test do you mean by "${a.test}"?`, options: hits.slice(0, 6).map((t) => `${t.title} (${t.batchName})`) };
    const t = hits[0];
    const flagged = await flaggedCount(ctx.db, t.id);
    if (flagged) return errStored(`${t.title} has ${flagged} AI-flagged question(s) that a person must review first. Open the test, fix or confirm each flagged question, then publish.`);
    const tb = await workableBatches(ctx.db, ctx.scope, t.batchId);
    if (!tb.length) return err(`No draft test matches "${a.test}".`);
    await gate(ctx, tb[0].branchId);
    return { kind: "preview", payload: { branchId: tb[0].branchId, testId: t.id, title: t.title }, preview: { title: "Publish test", lines: [{ label: "Test", value: t.title }, { label: "Batch", value: t.batchName }, { label: "Window", value: `${t.startsAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} to ${t.endsAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}` }, { label: "Questions", value: String(t.questions) }] } };
  },
  async execute(ctx, p) {
    await setTestPublished(ctx.db, ctx.scope, String(p.testId), true, ctx.ip);
    return { message: `${p.title} is now published.`, link: { href: `/tests/${p.testId}`, label: "Open test" } };
  },
});

/** The one way to ask the user something. A question asked this way is a structured clarification (never judged by its wording). */
const askUser = defineTool({
  name: "ask_user",
  description: "Ask the user ONE short question when a needed detail is missing or a name could mean more than one thing. Use this instead of guessing and instead of asking in plain text. Give the likely answers as options when there are a few.",
  perm: "assistant.use",
  kind: "read",
  schema: z.object({ question: z.string().min(2).max(300), options: z.array(z.string().max(120)).max(6).optional() }),
  async prepare(_ctx, a) {
    return { kind: "clarify", question: a.question, options: a.options ?? [] };
  },
});

const BASE_TOOLS: ToolDefn[] = [askUser, listBatches, findStudents, duesTool, topDues, attendanceStatus, listTestsTool, sourcesTool, addStudent, recordFee, markAttendance, postNotice, publishTest];
const extra: ToolDefn[] = [];
/** Other modules (the test generator) register their tools here, so this file does not import them. */
export const registerTool = (t: ToolDefn) => {
  if (!extra.some((x) => x.name === t.name)) extra.push(t);
};
export const allTools = (): ToolDefn[] => [...BASE_TOOLS, ...extra];

/** Only the tools this role may use. A teacher is never even shown the fee tools. */
export const toolsFor = (role: string): ToolDefn[] => allTools().filter((t) => can(role as never, t.perm));
export const toolByName = (name: string) => allTools().find((t) => t.name === name);

export function toolDefs(tools: ToolDefn[], cfg?: { toolDescriptions: Record<string, string> }): ToolDef[] {
  return tools.map((t) => {
    const js = z.toJSONSchema(t.schema, { target: "draft-7" }) as Record<string, unknown>;
    delete js.$schema;
    return { type: "function", function: { name: t.name, description: `${cfg?.toolDescriptions[t.name] ?? t.description}${t.kind === "write" ? " This does not change anything until the user confirms the preview." : ""}`, parameters: js } };
  });
}
