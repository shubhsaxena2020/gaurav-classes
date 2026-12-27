import { z } from "zod";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { clean, enrolStudent, moveEnrolment, getStudent, listEnrolments, setEnrolmentStatus, setStudentActive, updateStudent } from "../../../students";
import { computeFee, enrolmentFees, listFeePlans, listPayments, refundPayment, setEnrolmentFee } from "../../../fees";
import { toolByName, type ToolCtx } from "../tools";
import { action, Ask, batch, change, day, describe, edit, money, need, pick, student, text } from "./base";

const fields = {
  name: text,
  phone: text.describe("Mobile number as provided"),
  className: text.optional(),
  school: text.optional(),
  guardianName: text.optional(),
  guardianPhone: text.optional(),
};
const member = { student: text, batch: text };
async function enrolment(c: ToolCtx, v: { student: string; batch: string }) {
  const b = await batch(c, v.batch),
    s = await student(c, v.student, b.id);
  return need((await listEnrolments(c.db, c.scope, { studentId: s.id, batchId: b.id, status: "active" }))[0], "Which active enrolment?");
}
export const students = [
  action(
    "add_student",
    "Admit a student with an optional batch",
    "students.manage",
    /\b(add|admit|register|enroll?)\b/i,
    z.strictObject({ ...fields, branch: text.optional(), batch: text.optional(), allowDuplicatePhone: z.boolean().optional() }),
    async (c, v) => {
      const old = toolByName("add_student")!;
      const p = await old.prepare(c, v);
      if (p.kind === "clarify") throw new Ask(p.question, p.options);
      if (p.kind !== "preview") throw new Ask(p.kind === "error" ? p.message : "Check the admission details.");
      return change(
        v.name,
        "New student",
        [...p.preview.lines.map((l) => l.label + " " + l.value), ...(p.preview.warnings ?? [])].join(", "),
        p.payload,
        (db) => old.execute!({ ...c, db }, p.payload),
      );
    },
  ),
  action(
    "edit_student",
    "Edit student or guardian details",
    "students.manage",
    edit,
    z.strictObject({ student: text, changes: z.strictObject(fields).partial() }),
    async (c, { student: key, changes }) => {
      const s = need(await getStudent(c.db, c.scope, (await student(c, key)).id), "Which student?");
      const values = clean({ ...s, ...changes });
      const keys = Object.keys(changes) as (keyof typeof changes)[];
      if (!keys.length) throw new Ask("What should change?");
      const show = (r: typeof values) => describe(Object.fromEntries(keys.map((k) => [k, r[k]])));
      return change(s.name, show(s), show(values), s, (db) => updateStudent(db, c.scope, s.id, { ...values, branchId: s.branchId }, { ip: c.ip }));
    },
  ),
  action(
    "student_active",
    "Activate or deactivate a student",
    "students.manage",
    /\b(deactivate|activate|reactivate|disable|enable|inactive|active)\b/i,
    z.strictObject({ student: text, active: z.boolean() }),
    async (c, v) => {
      const s = need(await getStudent(c.db, c.scope, (await student(c, v.student, undefined, true)).id), "Which student?");
      return change(s.name, s.active ? "Active" : "Inactive", v.active ? "Active" : "Inactive", s, (db) =>
        setStudentActive(db, c.scope, s.id, v.active, c.ip),
      );
    },
  ),
  action(
    "enrol_student",
    "Enrol a student in a batch",
    "students.manage",
    /\b(enroll?|join|add|assign)\b/i,
    z.strictObject({ ...member, joined: day.optional() }),
    async (c, v) => {
      const b = await batch(c, v.batch),
        s = await student(c, v.student);
      if (b.branchId !== s.branchId) throw new Ask("Choose a batch in the student's branch.");
      const prior = (await listEnrolments(c.db, c.scope, { studentId: s.id, batchId: b.id }))[0];
      const joinedOn = v.joined ?? todayIST(c.now);
      return change(s.name, prior?.status ?? "Not enrolled", b.name + " from " + joinedOn + ", no new fee", [s, b, prior], (db) =>
        enrolStudent(db, c.scope, { studentId: s.id, batchId: b.id, joinedOn }, c.ip),
      );
    },
  ),
  action(
    "leave_batch",
    "Drop or complete an enrolment",
    "students.manage",
    /\b(drop|leave|remove|withdraw|complete)\b/i,
    z.strictObject({ ...member, status: z.enum(["dropped", "completed"]) }),
    async (c, v) => {
      const e = await enrolment(c, v);
      const [fee] = await enrolmentFees(c.db, c.scope, [e.id]);
      return change(e.studentName, e.batchName + " active, " + formatINR(fee.netPaidPaise) + " paid",
        v.status + ". " + formatINR(fee.balancePaise) + " unpaid leaves Dues and reminders. Collection stops. No message sent.", [e, fee], (db) => setEnrolmentStatus(db, c.scope, e.id, v.status, c.ip));
    },
  ),
  action(
    "move_batch",
    "Move a student or an entire active roster",
    "students.manage",
    /\b(move|transfer|shift|switch)\b/i,
    z.strictObject({ student: text.describe("Name or exactly ALL if explicitly requested"), from: text, to: text, fees: z.enum(["carry","keep"]).optional().describe("Ask first unless explicitly told to preserve fees. Keep cancels the move.") }),
    async (c, v) => {
      const from = await batch(c, v.from),
        to = await batch(c, v.to);
      if (from.id === to.id || from.branchId !== to.branchId) throw new Ask("Choose two different batches of the same branch.");
      if (v.student === "ALL" && !c.actionId && !/\b(all|every|entire|whole)\b/i.test(c.userText ?? "")) throw new Ask("Which students should move?");
      const rows =
        v.student === "ALL"
          ? await listEnrolments(c.db, c.scope, { batchId: from.id, status: "active" })
          : [await enrolment(c, { student: v.student, batch: v.from })];
      const existing = await listEnrolments(c.db, c.scope, { batchId: to.id });
      const fees = await enrolmentFees(c.db, c.scope, rows.map(e => e.id));
      const money = (f: typeof fees[number]) => formatINR(f.balancePaise) + " unpaid, " + formatINR(f.netPaidPaise) + " paid on " + from.name;
      const affected = fees.filter(f => f.balancePaise || f.paidPaise);
      if (v.fees === "keep") throw new Ask("The original enrolments and fees stay unchanged. No move.");
      if (affected.length && !c.actionId && !v.fees && !/without changing (?:her |his |their |the )?fees|carry (?:the )?fee accounts?/i.test(c.userText ?? ""))
        throw new Ask(affected.map(f => f.studentName + ": " + money(f)).join("\n") +
          "\nCarry the fee accounts to " + to.name + " or leave the enrolments unchanged?", ["Carry fee accounts", "Keep unchanged"]);
      const byId = new Map(fees.map(f => [f.enrolmentId, f]));
      return rows.map(e => {
        const fee = byId.get(e.id)!;
        return change(e.studentName, money(fee), to.name + " from " + todayIST(c.now) +
          ". Same account, payments and instalments. Earlier attendance stays with " + from.name + ".",
          [e, fee, to, existing.find(r => r.studentId === e.studentId)],
          db => moveEnrolment(db, c.scope, { id: e.id, from: from.id, to: to.id }, c.ip));
      });
    },
  ),
  action(
    "assign_fee_plan",
    "Assign a fee plan before a payment",
    "fees.manage",
    /\b(assign|apply|change|set)\b/i,
    z.strictObject({ ...member, plan: text, discount: money.optional(), reason: text.optional() }),
    async (c, v) => {
      const e = await enrolment(c, v);
      const plan = pick(
        (await listFeePlans(c.db, c.scope, { branchId: e.branchId })).filter((p) => p.active),
        v.plan,
        (p) => p.name,
        "fee plan",
      );
      const discountPaise = Math.round((v.discount ?? 0) * 100);
      if (discountPaise > plan.totalPaise) throw new Ask("The discount exceeds the fee. What amount should be discounted?");
      if (discountPaise && (v.reason?.length ?? 0) < 3) throw new Ask("What is the reason for this discount?");
      const total = computeFee(plan.totalPaise, discountPaise, plan.gstPercent).totalPaise;
      const paid = await listPayments(c.db, c.scope, { enrolmentId: e.id, limit: 1 });
      if (paid.length) throw new Ask("This account has payments. Review it on Fees.");
      return change(
        e.studentName + " · " + e.batchName,
        formatINR(e.totalFeePaise),
        [plan.name, formatINR(total), total ? plan.instalments + " instalments from " + addDays(e.joinedOn, plan.firstDueDays) +
          (plan.instalments > 1 ? " every " + plan.gapDays + " days" : "") : "No instalments", "discount " + formatINR(discountPaise), v.reason].filter(Boolean).join(", "),
        [e, plan],
        (db) => setEnrolmentFee(db, c.scope, e.id, { feePlanId: plan.id, discountPaise, discountReason: v.reason ?? "" }),
      );
    },
  ),
  action(
    "refund",
    "Refund a receipt",
    "fees.refund",
    /\b(refund|return money)\b/i,
    z.strictObject({
      receipt: text,
      amount: money,
      reason: text.min(3),
      mode: z.enum(["cash", "upi", "bank", "cheque"]).optional(),
      date: day.optional(),
    }),
    async (c, v) => {
      const rows = await listPayments(c.db, c.scope, { receipt: v.receipt });
      if (rows.length !== 1)
        throw new Ask(
          "Which printed receipt?",
          rows.map((r) => r.receiptLabel),
        );
      const p = rows[0],
        left = p.amountPaise - p.refundedPaise,
        amountPaise = Math.round(v.amount * 100);
      if (!amountPaise || amountPaise > left) throw new Ask("Enter an amount up to " + formatINR(left) + ".");
      const mode = v.mode ?? p.mode,
        refundedOn = v.date ?? todayIST(c.now);
      return change(
        p.studentName + " · " + p.receiptLabel,
        formatINR(left),
        formatINR(left - amountPaise) + " after refund of " + formatINR(amountPaise) + " by " + mode + " on " + refundedOn + " (" + v.reason + ")",
        p,
        (db) =>
          refundPayment(db, c.scope, { paymentId: p.id, reason: v.reason, amountPaise, mode, refundedOn, idempotencyKey: "ai-" + c.actionId }, c.ip),
      );
    },
  ),
];
