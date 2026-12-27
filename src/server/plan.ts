import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { DB } from "@/db";
import { branches, planAnswers, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { can } from "@/lib/permissions";
import { questions, type SavedAnswer } from "@/lib/plan";
import { assertBranch, branchCond, type Scope } from "./scope";

const answerSchema = z.object({
  question: z.enum(questions.map(q => q.id)),
  answer: z.string().max(1200),
  note: z.string().max(600),
  later: z.boolean(),
  confirmed: z.boolean(),
}).strict().refine(a => !a.confirmed || (!a.later && a.answer.trim().length > 0));

function check(scope: Scope, branchId: string) {
  if (!can(scope.role, "plan.manage")) throw new AuthzError();
  assertBranch(scope, branchId);
}

export async function loadPlan(db: DB, scope: Scope, branchId: string): Promise<SavedAnswer[]> {
  check(scope, branchId);
  const rows = await db.select({ row: planAnswers, by: users.name }).from(planAnswers)
    .innerJoin(users, eq(users.id, planAnswers.savedBy))
    .where(and(eq(planAnswers.branchId, branchId), branchCond(scope, planAnswers.branchId)));
  return rows.map(({ row: { question, answer, note, later, confirmed, savedAt }, by }) =>
    ({ question, answer, note, later, confirmed, by, when: formatDateTime(savedAt) }));
}

export async function savePlanAnswer(db: DB, scope: Scope, branchId: string, input: unknown) {
  check(scope, branchId);
  const data = answerSchema.parse(input);
  return db.transaction(async tx => {
    const [active] = await tx.select({ id: branches.id }).from(branches)
      .where(and(eq(branches.id, branchId), branchCond(scope, branches.id), eq(branches.active, true), isNull(branches.deletedAt)))
      .for("share");
    if (!active) throw new AuthzError();
    const values = { ...data, savedBy: scope.userId, savedAt: new Date() };
    const [saved] = await tx.insert(planAnswers).values({ ...values, branchId })
      .onConflictDoUpdate({ target: [planAnswers.branchId, planAnswers.question], set: values })
      .returning({ at: planAnswers.savedAt });
    await audit(tx as DB, { userId: scope.userId, userName: scope.userName, branchId,
      action: "plan.save", entity: "plan_answer", entityId: data.question });
    return { by: scope.userName, when: formatDateTime(saved.at) };
  });
}
