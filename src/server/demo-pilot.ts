import { and, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { attempts } from "@/db/schema";
import { branchId, demoPhone, enrolmentId, groups, owner, pilotAccounts, studentId } from "@/db/exam-config";
import { DEMO_PASSWORD, hasPilotAccess, pilotEnabled } from "./demo-access";
import { AuthzError, UserError } from "@/lib/errors";
import { enforceLimit } from "@/lib/rate-limit";
import { todayIST } from "@/lib/money";
import { attemptLogin, type AuthedUser } from "./auth-core";
import { makeScope } from "./scope";
import { recordPayment } from "./fees";
import { saveSheet } from "./attendance";
import { submitRegistration } from "./admissions";
import { studentContextById } from "./access";
import { attemptPaper, startAttempt, submitAttempt } from "./tests";
import { sampleBill, sampleOrder } from "@/db/exam-store";
import { currentPractice, shiftSampleDay } from "@/db/exam-live";
import { fillSampleDays } from "@/db/exam-days";

export { pilotEnabled };

function matches(user: AuthedUser | null, account: typeof owner) {
  return user?.id === account.id && user.role === account.role && user.phone === account.phone && user.email === account.email;
}

export const pilotOwner = (user: AuthedUser | null) => pilotEnabled() && matches(user, owner);

export async function pilotLogin(db: DB, role: string, ip: string, token?: string) {
  if (!await hasPilotAccess(token)) throw new AuthzError();
  enforceLimit("pilot-login:" + ip, 20, 60000, "demo sign-ins");
  const account = pilotAccounts.find(a => a.role === role);
  if (!account) throw new AuthzError();
  const result = await attemptLogin(db, { identifier: account.email, password: DEMO_PASSWORD, ip }, token);
  if (!result.ok || !matches(result.user, account)) throw new AuthzError("This sample account is unavailable. Check the exam dataset.");
  return result.user;
}

export async function pilotStep(db: DB, user: AuthedUser | null, step: number, run: string, ip: string, token?: string) {
  if (!user || !pilotOwner(user) || !await hasPilotAccess(token)) throw new AuthzError();
  enforceLimit("pilot-step:" + user.id, 8, 60000, "demo actions");
  const scope = makeScope(user);
  switch (step) {
    case -1:
      await shiftSampleDay(db, new Date());
      await fillSampleDays(db);
      return "Sample centre brought up to today";
    case 0: {
      await shiftSampleDay(db, new Date());
      const payment = await recordPayment(db, scope, { enrolmentId: enrolmentId(0), amountPaise: 50000, mode: "cash", note: "Sample · guided demo", idempotencyKey: "pilot-" + run }, ip);
      return "Receipt " + payment.issuedLabel + " issued";
    }
    case 1: {
      // A patch keeps any other marks a presenter made in this batch.
      const result = await saveSheet(db, scope, groups[1].id, todayIST(), { absentIds: [], lateIds: [], patch: [{ studentId: studentId(11), to: "late" }] }, ip);
      return `Bank PO · ${result.present} present, ${result.late} late`;
    }
    case 2: {
      const n = parseInt(run.slice(0, 6), 16);
      const name = ["Vaishali Singh", "Atul Gupta", "Richa Verma", "Rohit Mishra"][n % 4];
      await submitRegistration(db, { branchId, batchId: groups[8].id, name, phone: demoPhone(80000 + n % 10000), guardianName: "", guardianPhone: "", school: "", className: "SSC", message: "Can I join the evening batch? (Sample)" }, ip);
      return name + " requested admission";
    }
    case 3: {
      const order = await sampleOrder(db, run, ip);
      return "Order " + order.number + " placed";
    }
    case 4: {
      const bill = await sampleBill(db, scope, run, ip);
      return "Bill " + bill!.number + " paid";
    }
    case 5: {
      const testId = (await currentPractice(db)).id;
      const used = await db.select({ id: attempts.studentId }).from(attempts).where(and(eq(attempts.testId, testId), eq(attempts.branchId, branchId)));
      // Keep the featured student's practice set untouched for the walkthrough.
      const id = Array.from({ length: 17 }, (_, i) => studentId(10 * (i + 1))).find(id => !used.some(u => u.id === id));
      const ctx = id && await studentContextById(db, id);
      if (!ctx || ctx.branchId !== branchId) throw new UserError("No more sample attempts available.");
      const attempt = await startAttempt(db, ctx, testId);
      const paper = await attemptPaper(db, ctx, testId);
      if (!paper) throw new UserError("The practice set is closed.");
      const answers = Object.fromEntries(paper.questions.map((q, i) => [q.id, { options: [[3, 1, 0, 2, 2, 0, 3, 0][i]] }]));
      await submitAttempt(db, ctx, attempt.id, answers);
      return ctx.name + " submitted the SSC set";
    }
    default: throw new AuthzError();
  }
}
