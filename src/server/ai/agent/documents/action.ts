"use server";

import { z } from "zod";
import { toActionError } from "@/lib/action";
import { aiScope, assertAiSwitches } from "../call";
import type { CardSource, FileCard } from "../events";
import { assistantContext } from "../request";
import { replay } from "./replay";
import { WorkResults } from "../work";
import { makeFile } from "../make-file";
import "../data";
import { reportDocument } from "./report";
import { createFile } from "./store";
import { selectBank } from "./bank";
import { createQuestion, createTest, type QuestionInput } from "@/server/tests";
import { agentWork, aiQuestionMeta } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { UserError } from "@/lib/errors";

async function context() {
  const ctx = await assistantContext();
  const scope = await aiScope(ctx.db, ctx.scope, "assistant");
  await assertAiSwitches(ctx.db, scope, "assistant");
  return { ...ctx, scope, now: new Date(), results: new WorkResults() };
}

export async function exportReportAction(source: CardSource, format: "pdf" | "xlsx" | "docx" | "pptx"): Promise<{ card: FileCard } | { error: string }> {
  try {
    const kind = z.enum(["pdf", "xlsx", "docx", "pptx"]).parse(format);
    const fresh = await context();
    const doc = await reportDocument(fresh, source, kind === "xlsx");
    const recipe = source.tool === "person_report" ? {
      spec: { format: kind, title: doc.title, blocks: [{ type: "person_report" as const, ref: "R1" }] },
      sources: [{ ref: "R1", source: { tool: source.tool, args: { name: source.args.name, kind: source.args.kind, table: "Profile" } } }],
    } : undefined;
    return { card: await createFile(fresh, doc, kind, recipe) };
  } catch (e) {
    return { error: toActionError(e).error ?? "Could not export this report." };
  }
}

/** A saved plan contains read descriptors only. The browser cannot supply rows or pick an arbitrary tool. */
export async function remakeFileAction(id: string): Promise<{ card: FileCard } | { error: string }> {
  try {
    const ctx = await context();
    const saved = await replay(ctx, z.uuid().parse(id));
    return { card: await makeFile({ ...ctx, results: saved.results }, saved.spec, saved.userNumbers, { edition: saved.edition }) };
  } catch (e) {
    return { error: toActionError(e).error ?? "Could not make this file again." };
  }
}

export async function anotherSetAction(id: string, withKey = false): Promise<{ card: FileCard } | { error: string }> {
  try {
    const ctx = await context();
    const saved = await replay(ctx, z.uuid().parse(id));
    const block = saved.spec.blocks[0];
    if (block.type !== "questions" || !block.bank || !saved.edition) throw new UserError("Choose a bank paper.");
    // The saved paper is the one without answers; ask for its key again when the card it came from had one.
    return { card: await makeFile(ctx, withKey === true ? { ...saved.spec, blocks: [{ ...block, with_answers: true }] } : saved.spec) };
  } catch (e) {
    return { error: toActionError(e).error ?? "Could not make another set." };
  }
}

/** An explicit teacher action creates only a hidden draft. All picks are rechecked on the server. */
export async function onlineDraftAction(id: string, startsAt: string, endsAt: string) {
  try {
    const ctx = await context();
    const saved = await replay(ctx, z.uuid().parse(id));
    const block = saved.spec.blocks[0];
    if (block.type !== "questions" || !block.bank || !saved.edition) throw new UserError("Choose a bank paper.");
    const bank = block.bank;
    const start = z.coerce.date().parse(startsAt), end = z.coerce.date().parse(endsAt);
    const window = start.toISOString() + "/" + end.toISOString();
    const batchId = saved.edition.batchId;
    return await ctx.db.transaction(async tx => {
      const db = tx as unknown as DB;
      const [plan] = await tx.select({ id: agentWork.id, drafts: sql<Record<string, string>>`data->'drafts'` })
        .from(agentWork).where(and(eq(agentWork.kind, "assistant_file"), eq(agentWork.ref, "remake:" + id),
          eq(agentWork.userId, ctx.scope.userId))).for("update");
      if (!plan) throw new UserError("Choose a current paper.");
      if (plan.drafts?.[window]) return { testId: plan.drafts[window] };
      const { test, questions } = await selectBank({ ...ctx, db }, bank, saved);
      const picks = [];
      for (const q of questions) {
        let questionId = q.questionId;
        if (!questionId && q.newInput) {
          const created = await createQuestion(db, ctx.scope, { ...q.newInput, type: q.type, body: q.body, explanation: q.explanation,
            options: q.options as string[], answer: q.answer as QuestionInput["answer"] }, ctx.ip);
          questionId = created.id;
          await db.insert(aiQuestionMeta).values({ questionId: created.id, flagged: true, flagReasons: ["New printed question. Teacher review required."] });
        }
        if (!questionId) throw new UserError("The question is no longer available.");
        picks.push({ questionId, marks: q.marks, negative: q.negative });
      }
      const draft = await createTest(db, ctx.scope, { ...test, batchId, startsAt: start,
        endsAt: end, marks: 100, negative: 0, picks }, ctx.ip);
      const drafts = { ...plan.drafts, [window]: draft.id };
      await tx.update(agentWork).set({ data: sql`jsonb_set(data, '{drafts}', ${JSON.stringify(drafts)}::jsonb)` }).where(eq(agentWork.id, plan.id));
      return { testId: draft.id };
    });
  } catch (e) {
    return { error: toActionError(e).error ?? "Could not make an online draft." };
  }
}
