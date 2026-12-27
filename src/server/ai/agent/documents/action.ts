"use server";

import { z } from "zod";
import { toActionError } from "@/lib/action";
import { aiScope, assertAiSwitches } from "../call";
import type { CardSource, FileCard } from "../events";
import { assistantContext } from "../request";
import { and, eq, gt } from "drizzle-orm";
import { agentWork } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { viewerContext } from "@/server/access";
import { authRevision } from "../lifecycle";
import { WorkResults } from "../work";
import { toolsFor } from "../tools";
import { makeFile } from "../make-file";
import "../data";
import { kind, expiry } from "./download";
import { fileSpec } from "./spec";
import { reportDocument } from "./report";
import { createFile, type Recipe } from "./store";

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
    return { card: await createFile(fresh, await reportDocument(fresh, source), kind) };
  } catch (e) {
    return { error: toActionError(e).error ?? "Could not export this report." };
  }
}

/** A saved plan contains read descriptors only. The browser cannot supply rows or pick an arbitrary tool. */
export async function remakeFileAction(id: string): Promise<{ card: FileCard } | { error: string }> {
  try {
    const ctx = await context();
    const { db, scope } = ctx;
    const [row] = await db.select({ data: agentWork.data }).from(agentWork).where(and(eq(agentWork.kind, kind),
      eq(agentWork.ref, "remake:" + z.uuid().parse(id)), eq(agentWork.userId, scope.userId), gt(agentWork.createdAt, expiry())));
    const plan = row?.data as { recipe: Recipe; revision: string; student?: string } | undefined;
    const missing = new UserError("The original records are unavailable. Ask for a fresh report in chat.");
    if (!plan || plan.revision !== await authRevision(db, scope.userId)) throw missing;
    if (plan.student && (await viewerContext(db, { id: scope.userId, role: scope.role }, ctx.child))?.studentId !== plan.student) throw missing;
    const reads = toolsFor(scope.role);
    for (const { ref, source } of plan.recipe.sources) {
      const tool = reads.find(t => t.kind === "read" && t.name === source.tool);
      if (!tool || !["person_report", "query_data"].includes(source.tool)) throw missing;
      const { table, ...args } = source.args;
      const results = new WorkResults();
      const response = await tool.prepare({ ...ctx, results }, tool.schema.parse(args));
      const fresh = results.all().find(r => r.source.args.table === table);
      if (response.kind !== "answer" || !fresh) throw missing;
      ctx.results.restore({ ...fresh, ref });
    }
    return { card: await makeFile(ctx, fileSpec.parse(plan.recipe.spec)) };
  } catch (e) {
    return { error: toActionError(e).error ?? "Could not make this file again." };
  }
}
