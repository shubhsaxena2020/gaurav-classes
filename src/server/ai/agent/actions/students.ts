import { eq, and } from "drizzle-orm";
import { enrolments, feeInstalments } from "@/db/schema";
import { branchCond } from "../../../scope";
import { restoreFeeTx, type FeeSnapshot } from "../../../fees";
import type { Undo } from "./base";
import { z } from "zod";
import { addDays, formatINR, todayIST } from "@/lib/money";
import { clean, enrolStudent, moveEnrolment, getStudent, listEnrolments, setEnrolmentStatus, setStudentActive, updateStudent } from "../../../students";
import { computeFee, enrolmentFees, listFeePlans, listPayments, refundPayment, setEnrolmentFee } from "../../../fees";
import { toolByName, type ToolCtx } from "../tools";
import { action, Ask, batch, change, day, describe, money, need, pick, student, text } from "./base";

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
// The original snapshot is server-only. It is never accepted as a do_action argument.
function reverse(action: string, before: Record<string, unknown>) {
  return (result: unknown) => {
    const { id, updatedAt } = result as { id: string; updatedAt: Date };
    return { undo: { action, values: { id, version: updatedAt.toISOString(), before } } };
  };
}
export async function restoreStudent(c: ToolCtx, item: Undo) {
  const { id, version, before } = item.values as { id:string; version:string; before: {
    fields?: Record<string,string>; active:boolean; batchId:string; batchName:string; joinedOn:string;
    status:"active"|"completed"|"dropped"; fee:FeeSnapshot; schedule:(typeof feeInstalments.$inferSelect)[];
  }};
  const stale = "This record changed after your action. Check it before making another change.";
  if (item.action === "edit_student" || item.action === "student_active") {
    const s = need(await getStudent(c.db,c.scope,id), stale);
    if (s.updatedAt.toISOString() !== version) throw new Ask(stale);
    if (!before.fields) return change(s.name, s.active ? "Active" : "Inactive", before.active ? "Active" : "Inactive", s,
      db => setStudentActive(db,c.scope,id,before.active,c.ip));
    const current = Object.fromEntries(Object.keys(before.fields).map(k => [k,s[k as keyof typeof s]]));
    return change(s.name, describe(current), describe(before.fields), s,
      db => updateStudent(db,c.scope,id,{...s,...before.fields},{ip:c.ip}));
  }
  const [e] = await c.db.select().from(enrolments).where(and(eq(enrolments.id,id),branchCond(c.scope,enrolments.branchId)));
  if (!e || e.updatedAt.toISOString() !== version) throw new Ask(stale);
  const [f] = await enrolmentFees(c.db,c.scope,[id]);
  const label = f.studentName + " · " + f.batchName;
  if (item.action === "move_batch") return change(label, f.batchName, before.batchName + " from " + before.joinedOn +
    ". Carry the same account with " + formatINR(f.balancePaise) + " unpaid.", [e,f],
    db => moveEnrolment(db,c.scope,{id,from:e.batchId,to:before.batchId,restoreJoinedOn:before.joinedOn},c.ip));
  if (item.action === "assign_fee_plan") {
    if (f.paidPaise) throw new Ask("A payment was recorded. The plan cannot be undone.");
    return change(label,formatINR(e.totalFeePaise),formatINR(before.fee.totalFeePaise) + ", " + before.schedule.length + " original instalments",e,
      db => restoreFeeTx(db,c.scope,id,before.fee,before.schedule));
  }
  if (item.action === "enrol_student" && (f.paidPaise || f.balancePaise)) throw new Ask("Review the fees before ending this enrolment.");
  return change(label,e.status,before.status + " from " + before.joinedOn + ", " + formatINR(f.balancePaise) + " unpaid", [e,f],
    db => setEnrolmentStatus(db,c.scope,id,before.status,c.ip,before.joinedOn));
}

export const students = [
  action(
    "add_student",
    "Admit a student with an optional batch",
    "students.manage",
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
    z.strictObject({ student: text, changes: z.strictObject(fields).partial() }),
    async (c, { student: key, changes }) => {
      const s = need(c.editRows?.get(key) ?? await getStudent(c.db, c.scope, (await student(c, key)).id), "Which student?");
      if (!s.active) throw new Ask("Activate this student before editing.");
      const values = clean({ ...s, ...changes });
      const keys = Object.keys(changes) as (keyof typeof changes)[];
      if (!keys.length) throw new Ask("What should change?");
      const show = (r: typeof values) => describe(Object.fromEntries(keys.map((k) => [k, r[k]])));
      return change(s.name, show(s), show(values), s, (db) => updateStudent(db, c.scope, s.id, { ...values, branchId: s.branchId }, { ip: c.ip }),
        reverse("edit_student", { fields: Object.fromEntries(keys.map(k => [k,s[k]])) }));
    },
  ),
  action(
    "student_active",
    "Activate or deactivate a student",
    "students.manage",
    z.strictObject({ student: text, active: z.boolean() }),
    async (c, v) => {
      const s = need(c.editRows?.get(v.student) ?? await getStudent(c.db, c.scope, (await student(c, v.student, undefined, true)).id), "Which student?");
      return change(s.name, s.active ? "Active" : "Inactive", v.active ? "Active" : "Inactive", s, (db) =>
        setStudentActive(db, c.scope, s.id, v.active, c.ip), reverse("student_active", {active:s.active}),
      );
    },
  ),
  action(
    "enrol_student",
    "Enrol a student in a batch",
    "students.manage",
    z.strictObject({ ...member, joined: day.optional() }),
    async (c, v) => {
      const b = await batch(c, v.batch),
        s = await student(c, v.student);
      if (b.branchId !== s.branchId) throw new Ask("Choose a batch in the student's branch.");
      const prior = (await listEnrolments(c.db, c.scope, { studentId: s.id, batchId: b.id }))[0];
      const joinedOn = v.joined ?? todayIST(c.now);
      return change(s.name, prior?.status ?? "Not enrolled", b.name + " from " + joinedOn + ", no new fee", [s, b, prior], (db) =>
        enrolStudent(db, c.scope, { studentId: s.id, batchId: b.id, joinedOn }, c.ip), reverse("enrol_student",{status:prior?.status ?? "dropped",joinedOn:prior?.joinedOn ?? joinedOn}),
      );
    },
  ),
  action(
    "leave_batch",
    "Drop or complete an enrolment",
    "students.manage",
    z.strictObject({ ...member, status: z.enum(["dropped", "completed"]) }),
    async (c, v) => {
      const e = await enrolment(c, v);
      const [fee] = await enrolmentFees(c.db, c.scope, [e.id]);
      return change(e.studentName, e.batchName + " active, " + formatINR(fee.netPaidPaise) + " paid",
        v.status + ". " + formatINR(fee.balancePaise) + " unpaid leaves Dues and reminders. Collection stops. No message sent.", [e, fee], (db) => setEnrolmentStatus(db, c.scope, e.id, v.status, c.ip),
        reverse("leave_batch",{status:e.status,joinedOn:e.joinedOn}));
    },
  ),
  action(
    "move_batch",
    "Move a student or an entire active roster",
    "students.manage",
    z.strictObject({ student: text.describe("Name or exactly ALL if explicitly requested"), from: text, to: text, fees: z.enum(["carry","keep"]).optional().describe("Ask first unless explicitly told to preserve fees. Keep cancels the move.") }),
    async (c, v) => {
      const from = await batch(c, v.from),
        to = await batch(c, v.to);
      if (from.id === to.id || from.branchId !== to.branchId) throw new Ask("Choose two different batches of the same branch.");
      if (v.student === "ALL" && !c.actionId && !/\b(all|every|entire|whole)\b/i.test([...(c.recentUserText ?? []), c.userText].join(" "))) throw new Ask("Which students should move?");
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
          db => moveEnrolment(db, c.scope, { id: e.id, from: from.id, to: to.id }, c.ip),
          reverse("move_batch",{batchId:from.id,batchName:from.name,joinedOn:e.joinedOn}));
      });
    },
  ),
  action(
    "assign_fee_plan",
    "Assign a fee plan before a payment",
    "fees.manage",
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
      const schedule = await c.db.select().from(feeInstalments).where(eq(feeInstalments.enrolmentId,e.id)).orderBy(feeInstalments.seq);
      const fee = { feePlanId:e.feePlanId, baseFeePaise:e.baseFeePaise,discountPaise:e.discountPaise,discountReason:e.discountReason,
        gstPercent:e.gstPercent,gstPaise:e.gstPaise,totalFeePaise:e.totalFeePaise };
      return change(
        e.studentName + " · " + e.batchName,
        formatINR(e.totalFeePaise),
        [plan.name, formatINR(total), total ? plan.instalments + " instalments from " + addDays(e.joinedOn, plan.firstDueDays) +
          (plan.instalments > 1 ? " every " + plan.gapDays + " days" : "") : "No instalments", "discount " + formatINR(discountPaise), v.reason].filter(Boolean).join(", "),
        [e, plan, schedule],
        async db => {
          await setEnrolmentFee(db, c.scope, e.id, { feePlanId: plan.id, discountPaise, discountReason: v.reason ?? "" });
          return (await db.select().from(enrolments).where(eq(enrolments.id,e.id)))[0];
        }, reverse("assign_fee_plan",{fee,schedule}),
      );
    },
  ),
  action(
    "refund",
    "Refund a receipt",
    "fees.refund",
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
