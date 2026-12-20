"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getDb } from "@/db";
import { clientIp, requirePerm, scopeOf } from "@/lib/auth";
import { toActionError, type ActionState } from "@/lib/action";
import { parseRupees, todayIST, isRealDate } from "@/lib/money";
import { REOPEN_REASONS, type ReopenReason } from "@/lib/cash-reasons";
import { clientPaymentKey, closeCashDay, reopenCashDay, recordPayment, refundPayment, saveFeePlan, setEnrolmentFee, setFeePlanActive } from "@/server/fees";

const uuid = z.string().uuid();
const MODE = z.enum(["cash", "upi", "bank", "cheque"]);
const DATE = { test: isRealDate };

/** Records a payment, then opens its receipt (the front desk prints or shares it right away). */
export async function recordPaymentAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let dest = "";
  try {
    const u = await requirePerm("fees.collect");
    const amountPaise = parseRupees(String(fd.get("amount") ?? ""));
    if (amountPaise === null || amountPaise <= 0) return { error: "Enter the amount in rupees, for example 2500.", fieldErrors: { amount: "Enter a valid amount" } };
    const enrolmentId = uuid.parse(fd.get("enrolmentId"));
    const mode = MODE.safeParse(fd.get("mode"));
    if (!mode.success) return { error: "Pick how the money was received.", fieldErrors: { mode: "Pick one" } };
    const receivedOn = String(fd.get("receivedOn") ?? "") || todayIST();
    if (!DATE.test(receivedOn)) return { error: "Pick a valid date.", fieldErrors: { receivedOn: "Pick a date" } };
    const row = await recordPayment(await getDb(), scopeOf(u), { enrolmentId, amountPaise, mode: mode.data, reference: String(fd.get("reference") ?? ""), receivedOn, note: String(fd.get("note") ?? ""), idempotencyKey: clientPaymentKey(String(fd.get("formToken") ?? "")) }, await clientIp());
    revalidatePath("/fees", "layout");
    revalidatePath("/students", "layout");
    // A repeat of a form that already went through opens the original receipt; nothing new was recorded.
    dest = `/receipts/${row.id}?new=1${row.replayed ? "&again=1" : ""}`;
  } catch (e) {
    return toActionError(e);
  }
  redirect(dest);
}

export async function refundAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("fees.refund");
    const amountPaise = parseRupees(String(fd.get("amount") ?? ""));
    if (amountPaise === null || amountPaise <= 0) return { error: "Enter the refund amount in rupees.", fieldErrors: { amount: "Enter a valid amount" } };
    const mode = MODE.safeParse(fd.get("mode"));
    await refundPayment(
      await getDb(),
      scopeOf(u),
      { paymentId: uuid.parse(fd.get("paymentId")), amountPaise, reason: String(fd.get("reason") ?? ""), mode: mode.success ? mode.data : undefined, dropEnrolment: fd.get("dropEnrolment") === "1", idempotencyKey: String(fd.get("formToken") ?? "") },
      await clientIp(),
    );
    revalidatePath("/fees", "layout");
    revalidatePath("/receipts", "layout");
    revalidatePath("/students", "layout");
    return { ok: true, message: "Refund recorded." };
  } catch (e) {
    return toActionError(e);
  }
}

const PlanSchema = z.object({
  branchId: uuid,
  name: z.string().trim().min(2, "Enter the plan name").max(80),
  instalments: z.coerce.number().int("Whole number").min(1, "1 to 12").max(12, "1 to 12"),
  firstDueDays: z.coerce.number().int("Whole number").min(0, "0 or more").max(365),
  gapDays: z.coerce.number().int("Whole number").min(1, "1 or more").max(365),
  gstPercent: z.coerce.number().int("Whole number").min(0).max(28, "0 to 28"),
});

export async function savePlanAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("fees.manage");
    const p = PlanSchema.parse(Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$ACTION"))));
    const totalPaise = parseRupees(String(fd.get("total") ?? ""));
    if (totalPaise === null || totalPaise <= 0) return { error: "Please fix the highlighted fields.", fieldErrors: { total: "Enter the total fee in rupees" } };
    const id = String(fd.get("id") ?? "");
    await saveFeePlan(await getDb(), scopeOf(u), { id: id || undefined, ...p, totalPaise }, await clientIp());
    revalidatePath("/fees", "layout");
  } catch (e) {
    return toActionError(e);
  }
  redirect("/fees/plans");
}

export async function togglePlanAction(fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("fees.manage");
    await setFeePlanActive(await getDb(), scopeOf(u), String(fd.get("id")), fd.get("active") === "1", await clientIp());
    revalidatePath("/fees/plans");
    return { ok: true };
  } catch (e) {
    return toActionError(e);
  }
}

export async function assignFeeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("fees.manage");
    const raw = String(fd.get("discount") ?? "").trim();
    const discountPaise = raw ? parseRupees(raw) : 0;
    if (discountPaise === null) return { error: "Enter the discount in rupees.", fieldErrors: { discount: "Enter a number" } };
    await setEnrolmentFee(await getDb(), scopeOf(u), uuid.parse(fd.get("enrolmentId")), { feePlanId: uuid.parse(fd.get("feePlanId")), discountPaise, discountReason: String(fd.get("discountReason") ?? "") });
    revalidatePath("/students", "layout");
    revalidatePath("/fees", "layout");
    return { ok: true, message: "Fee saved." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function closeCashAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("cash.close");
    const counted = parseRupees(String(fd.get("counted") ?? ""));
    if (counted === null) return { error: "Enter the cash you counted, in rupees (0 if none).", fieldErrors: { counted: "Enter an amount" } };
    const date = String(fd.get("date") ?? "");
    if (!DATE.test(date)) return { error: "Pick a valid date." };
    await closeCashDay(await getDb(), scopeOf(u), { branchId: uuid.parse(fd.get("branchId")), date, countedPaise: counted, note: String(fd.get("note") ?? "") }, await clientIp());
    revalidatePath("/fees/close");
    return { ok: true, message: "Day closed." };
  } catch (e) {
    return toActionError(e);
  }
}

export async function reopenCashAction(_: ActionState, fd: FormData): Promise<ActionState> {
  try {
    const u = await requirePerm("cash.close");
    const date = String(fd.get("date") ?? "");
    if (!DATE.test(date)) return { error: "Pick a valid date." };
    const reason = String(fd.get("reason") ?? "");
    if (!(reason in REOPEN_REASONS)) return { error: "Pick a reason for reopening." };
    await reopenCashDay(await getDb(), scopeOf(u), { branchId: uuid.parse(fd.get("branchId")), date, reason: reason as ReopenReason }, await clientIp());
    revalidatePath("/fees/close");
    return { ok: true, message: "Day reopened. Payments can be dated on it again; close it again when it is counted." };
  } catch (e) {
    return toActionError(e);
  }
}
