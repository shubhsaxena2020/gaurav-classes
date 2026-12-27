import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, enrolments, feePlans, payments, refunds, testQuestions, tests, timetableOccurrences } from "@/db/schema";
import { formatINR } from "@/lib/money";
import type { PreviewLines } from "./tools";

/**
 * What a preview was showing, as a fingerprint of the live rows behind it. It is computed when the card is prepared and again at Confirm,
 * inside the transaction that does the write and after taking the same row lock the business function takes, so nothing can change between
 * the check and the write. A different fingerprint means the card is stale: it is refreshed and the person confirms again.
 * Tools with no entry here (add student, generate test) show nothing that can drift.
 */
export type Bound = { key: string; /** the preview lines that depend on the live state, rebuilt from it */ refresh?: (p: PreviewLines) => PreviewLines; gone?: string };

const h = (...p: unknown[]) => createHash("sha256").update(p.map(String).join("|")).digest("hex").slice(0, 24);

export async function bindingFor(db: DB, tool: string, payload: Record<string, unknown>, opts: { lock: boolean }): Promise<Bound> {
  if (tool === "change_class") {
    const query = db.select().from(timetableOccurrences).where(eq(timetableOccurrences.id, String(payload.occurrenceId)));
    const [row] = await (opts.lock ? query.for("update") : query);
    if (!row || row.version !== payload.version || row.branchId !== payload.branchId) return { key: "gone", gone: "The class changed. Ask for a fresh timetable." };
    return { key: h(row.id, row.version) };
  }
  if (tool === "add_student" && payload.feePlanId) {
    const query = db.select().from(feePlans).where(eq(feePlans.id, String(payload.feePlanId)));
    const [plan] = await (opts.lock ? query.for("update") : query);
    if (!plan || plan.deletedAt || !plan.active || plan.branchId !== payload.branchId || plan.updatedAt.toISOString() !== payload.planVersion)
      return { key: "gone", gone: "This fee plan changed. Request a new admission preview." };
    return { key: h(plan.id, plan.updatedAt) };
  }
  if (tool === "record_fee") {
    const q = db.select().from(enrolments).where(eq(enrolments.id, String(payload.enrolmentId)));
    const [enr] = await (opts.lock ? q.for("update") : q);
    if (!enr) return { key: "gone", gone: "This enrolment no longer exists." };
    const [{ paid }] = await db.select({ paid: sql<number>`coalesce(sum(${payments.amountPaise}), 0)::int` }).from(payments).where(eq(payments.enrolmentId, enr.id));
    const [{ refunded }] = await db.select({ refunded: sql<number>`coalesce(sum(${refunds.amountPaise}), 0)::int` }).from(refunds).where(eq(refunds.enrolmentId, enr.id));
    const balance = enr.totalFeePaise - (paid - refunded);
    return {
      key: h(enr.status, enr.totalFeePaise, paid, refunded),
      refresh: (p) => ({ ...p, lines: p.lines.map((l) => (l.label === "Balance after" ? { ...l, value: formatINR(balance - Number(payload.amountPaise)) } : l)), warnings: [...(p.warnings ?? []).filter((w) => !w.startsWith("The balance changed")), `The balance changed since you first saw this: it is now ${formatINR(balance)} before this payment.`] }),
    };
  }
  if (tool === "publish_test") {
    const q = db.select().from(tests).where(eq(tests.id, String(payload.testId)));
    const [t] = await (opts.lock ? q.for("update") : q);
    if (!t || t.deletedAt) return { key: "gone", gone: "This test no longer exists." };
    const qs = await db.select({ id: testQuestions.id }).from(testQuestions).where(eq(testQuestions.testId, t.id)).orderBy(testQuestions.ord);
    const [b] = await db.select({ name: batches.name, branchId: batches.branchId }).from(batches).where(eq(batches.id, t.batchId));
    const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
    return {
      key: h(t.status, t.batchId, t.branchId, t.title, t.startsAt.toISOString(), t.endsAt.toISOString(), t.updatedAt.toISOString(), qs.map((x) => x.id).join(",")),
      refresh: (p) => ({
        ...p,
        lines: p.lines.map((l) => (l.label === "Batch" ? { ...l, value: b?.name ?? l.value } : l.label === "Window" ? { ...l, value: `${when(t.startsAt)} to ${when(t.endsAt)}` } : l.label === "Questions" ? { ...l, value: String(qs.length) } : l.label === "Test" ? { ...l, value: t.title } : l)),
        warnings: [...(p.warnings ?? []).filter((w) => !w.startsWith("This test changed")), "This test changed since you first saw it. Check the batch, window and questions."],
      }),
    };
  }
  if (["post_notice", "create_homework", "start_live_class", "write_notes", "publish_material"].includes(tool) && payload.batchId) {
    const [b] = await db.select({ active: batches.active, branchId: batches.branchId, name: batches.name }).from(batches).where(and(eq(batches.id, String(payload.batchId))));
    if (!b || !b.active) return { key: "gone", gone: "That batch is no longer active." };
    return { key: h(b.branchId, b.name), refresh: (p) => ({ ...p, warnings: [...(p.warnings ?? []), "The batch changed since you first saw this."] }) };
  }
  return { key: "" };
}
