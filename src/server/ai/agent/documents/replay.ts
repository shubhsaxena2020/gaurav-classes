import { and, desc, eq, like } from "drizzle-orm";
import { agentWork } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { viewerContext } from "@/server/access";
import { authRevision } from "../lifecycle";
import { WorkResults } from "../work";
import { toolsFor, type ToolCtx } from "../tools";
import { kind } from "./download";
import { fileSpec } from "./spec";
import type { Recipe } from "./store";

export async function replay(ctx: ToolCtx, id?: string) {
  const restored = new WorkResults();
  const { db, scope } = ctx;
  const [row] = await db.select({ data: agentWork.data }).from(agentWork).where(and(eq(agentWork.kind, kind),
    id ? eq(agentWork.ref, "remake:" + id) : like(agentWork.ref, "remake:%"), eq(agentWork.userId, scope.userId)))
    .orderBy(desc(agentWork.createdAt)).limit(1);
  const plan = row?.data as { recipe: Recipe; revision: string; student?: string } | undefined;
  const missing = new UserError("The original records are unavailable. Ask for a fresh report in chat.");
  if (!plan || plan.revision !== await authRevision(db, scope.userId)) throw missing;
  if (plan.student && (await viewerContext(db, { id: scope.userId, role: scope.role }, ctx.child))?.studentId !== plan.student) throw missing;
  const reads = toolsFor(scope.role);
  const spec = fileSpec.parse(plan.recipe.spec);
  for (const { ref, source } of plan.recipe.sources) {
    const tool = reads.find(t => t.kind === "read" && t.name === source.tool);
    if (!tool || !["person_report", "query_data"].includes(source.tool)) throw missing;
    const { table, ...args } = source.args;
    // Re-read the same scoped rows with the keys needed for joins, filters and edits.
    // Keep the original visible projection on all tables sharing this reference.
    if (source.tool === "query_data" && Array.isArray(args.columns) && !args.measures && !args.group_by) {
      for (const b of spec.blocks) if (b.type === "table" && b.ref.toUpperCase() === ref)
        b.columns ??= args.columns.map(String);
      delete args.columns;
    }
    const results = new WorkResults();
    const response = await tool.prepare({ ...ctx, results }, tool.schema.parse(args));
    const fresh = results.all().find(r => r.source.args.table === table);
    if (response.kind !== "answer" || !fresh) throw missing;
    restored.restore({ ...fresh, ref });
  }
  return { spec, results: restored, userNumbers: plan.recipe.userNumbers };
}
