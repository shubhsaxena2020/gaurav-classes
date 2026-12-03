import type { DB } from "@/db";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { fmtDate } from "@/lib/i18n";
import { formatINR, todayIST } from "@/lib/money";
import { waLink } from "@/lib/whatsapp";
import { isUuid } from "../access";
import { duesPage } from "../fees";
import { assertBranch, type Scope } from "../scope";
import { Pseudonymiser } from "./pseudonym";
import type { AiProvider } from "./provider";
import { markCallUnusable, runAi } from "./service";

export const MAX_REMINDERS = 50;

/** The standard wording, used when the AI answer is missing a required detail. Same placeholders the AI is asked to keep. */
export const STANDARD_TEMPLATE = "Namaste. This is a gentle reminder from Gaurav Classes that the fee of {amount} for {student} ({batch}) is pending. Please pay at the centre or by UPI whenever convenient. Thank you.";

const SYSTEM = "You write short, polite fee-reminder messages for a coaching centre in India. You never invent amounts, dates or names. Reply with the message only.";

export type ReminderDraft = { enrolmentId: string; studentName: string; batchName: string; amountPaise: number; overdue: boolean; daysOverdue: number; message: string; link: string | null };
export type ReminderResult = { template: string; usedStandard: boolean; provider: string; drafts: ReminderDraft[] };

const fill = (tpl: string, v: { student: string; amount: string; batch: string }) => tpl.replaceAll("{student}", v.student).replaceAll("{amount}", v.amount).replaceAll("{batch}", v.batch);

/**
 * One AI request writes the wording; the names, amounts and dates are filled in here, on this server, from the dues data.
 * So the model never receives a name or a phone number: the one example row it sees carries a token for the student.
 */
export async function draftFeeReminders(db: DB, scope: Scope, opts: { branchId: string; onlyOverdue?: boolean; provider?: AiProvider; today?: string; ip?: string }): Promise<ReminderResult> {
  if (!isUuid(opts.branchId)) throw new UserError("Pick a branch.");
  assertBranch(scope, opts.branchId);
  const today = opts.today ?? todayIST();
  // One bounded page, most overdue first: the drafts cover the MAX_REMINDERS students who most need a reminder, and nothing else is read.
  const dues = (await duesPage(db, scope, { branchId: opts.branchId, onlyOverdue: !!opts.onlyOverdue, today, sort: "overdue" }, MAX_REMINDERS)).rows;
  if (!dues.length) throw new UserError("Nobody has a balance in this view, so there is nothing to remind.");
  const sample = dues[0];
  const pseudo = new Pseudonymiser(dues.map((d) => d.studentName));
  const prompt = pseudo.scrub(
    [
      `Write one fee-reminder message in English for a parent of a coaching-centre student.`,
      "Tone: polite and warm, never threatening. At most 60 words.",
      "Use exactly these placeholders where the details belong: {student}, {amount}, {batch}. Do not write real names, amounts or dates.",
      `Situation, for tone only: ${sample.studentName} owes an amount for batch "${sample.batchName}"; ${sample.daysOverdue > 0 ? `${sample.daysOverdue} days overdue` : "not yet overdue"}.`,
      "Reply with the message only.",
    ].join("\n"),
  );
  const run = await runAi(db, scope, { branchId: opts.branchId, feature: "fee_reminder", system: SYSTEM, prompt, provider: opts.provider });
  const text = run.text.trim();
  const ok = text.includes("{student}") && text.includes("{amount}") && text.length <= 600;
  if (!ok) await markCallUnusable(db, run.callId, "answer missed required placeholders");
  const template = ok ? text : STANDARD_TEMPLATE;
  const drafts = dues.map((d): ReminderDraft => {
    const amountPaise = d.overduePaise || d.balancePaise;
    const due = d.nextDueOn ? ` Due date: ${fmtDate(d.nextDueOn, "en")}.` : "";
    const message = fill(template, { student: d.studentName, amount: formatINR(amountPaise), batch: d.batchName }) + due;
    return { enrolmentId: d.enrolmentId, studentName: d.studentName, batchName: d.batchName, amountPaise, overdue: d.overduePaise > 0, daysOverdue: d.daysOverdue, message, link: waLink(d.guardianPhone || d.studentPhone, message) };
  });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: opts.branchId, action: "ai.fee_reminders", entity: "ai_call", entityId: run.callId, details: { count: drafts.length, usedStandard: !ok }, ip: opts.ip });
  return { template, usedStandard: !ok, provider: run.provider, drafts };
}
