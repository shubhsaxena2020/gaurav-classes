import { and, desc, eq, inArray, like } from "drizzle-orm";
import { agentWork, aiChatMessages } from "@/db/schema";
import { UserError } from "@/lib/errors";
import { viewerContext } from "@/server/access";
import { authRevision } from "../lifecycle";
import { WorkResults } from "../work";
import { toolsFor, type ToolCtx } from "../tools";
import { kind } from "./download";
import { fileSpec, readableMonths } from "./spec";
import type { Recipe } from "./store";

type Plan = { name?: string; recipe: Recipe; revision: string; student?: string };

export async function savedPlan(ctx: ToolCtx, id?: string, target?: string) {
  if (target && /^(?:the )?(?:last|latest|previous|current)(?: file| download)?$/i.test(target.trim())) target = undefined;
  const { db, scope } = ctx;
  // Only assistant cards in this conversation qualify for edits. A button supplies its own exact ID.
  let refs: string[] | undefined;
  if (!id && "fileIds" in ctx && Array.isArray(ctx.fileIds)) {
    refs = ctx.fileIds.map(value => "remake:" + value);
  } else if (!id && "message" in ctx) {
    const messages = await db.select({ cards: aiChatMessages.cards }).from(aiChatMessages)
      .where(and(eq(aiChatMessages.userId, scope.userId), eq(aiChatMessages.role, "assistant")))
      .orderBy(desc(aiChatMessages.createdAt)).limit(40);
    refs = messages.flatMap(m => Array.isArray(m.cards) ? m.cards.flatMap(c => c?.type === "file" && typeof c.href === "string"
      ? ["remake:" + c.href.split("/").pop()] : []) : []);
  }
  const rows = await db.select({ ref: agentWork.ref, data: agentWork.data }).from(agentWork).where(and(eq(agentWork.kind, kind),
    id ? eq(agentWork.ref, "remake:" + id) : refs ? inArray(agentWork.ref, refs) : like(agentWork.ref, "remake:%"),
    eq(agentWork.userId, scope.userId))).orderBy(desc(agentWork.createdAt)).limit(id ? 1 : 100);
  const revision = await authRevision(db, scope.userId);
  const child = scope.role === "student" || scope.role === "parent" ?
    (await viewerContext(db, { id: scope.userId, role: scope.role }, ctx.child))?.studentId : undefined;
  const matches = rows.map(r => ({ id: r.ref.slice(7), plan: r.data as Plan })).filter(({ plan }) =>
    plan.revision === revision && plan.student === child).filter(({ id, plan }) => {
    if (!target || id === target) return true;
    const { spec, sources } = plan.recipe;
    const words = [plan.name, spec.title, spec.format, spec.layout, ...spec.blocks.flatMap(b => b.type === "table" ? [b.type, ...b.columns ?? []] : [b.type]), ...sources.map(s => s.source.args.dataset)]
      .join(" ").replace(/[^\p{L}\p{N}]+/gu, " ").toLowerCase();
    return target.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(k => k && !["the", "file", "sheet", "report", "with"].includes(k)).every(k => words.includes(k));
  });
  const exact = target && matches.filter(m => m.plan.name?.toLowerCase() === target?.toLowerCase());
  if (exact && exact.length === 1) return exact[0];
  if (target && matches.length > 1) throw new UserError("Which file? " + matches.slice(0, 5).map(m =>
    m.plan.recipe.spec.title + " (" + m.plan.recipe.spec.format + ", " + m.id + ")").join(" or "));
  // The last card can point to an earlier version after an undo.
  const last = refs?.length && !target ? matches.find(m => "remake:" + m.id === refs[0]) : undefined;
  const match = last ?? matches[0];
  if (!match) throw new UserError("The original records are unavailable. Ask for a fresh report in chat.");
  return match;
}

export async function replay(ctx: ToolCtx, id?: string, target?: string, month?: string) {
  const { plan, id: fileId } = await savedPlan(ctx, id, target);
  const restored = new WorkResults();
  const { scope } = ctx;
  const missing = new UserError("The original records are unavailable. Ask for a fresh report in chat.");
  const reads = toolsFor(scope.role);
  const spec = fileSpec.parse(plan.recipe.spec);
  const register = spec.blocks.find(b => b.type === "table" && b.register_month);
  if (month) {
    if (spec.blocks.length !== 1 || plan.recipe.sources.length !== 1 || plan.recipe.sources[0].source.tool !== "query_data")
      throw new UserError("Choose a single dated records table to change the month.");
    if (register?.type === "table") register.register_month = month;
    spec.subtitle = undefined;
  }
  for (const { ref, source } of plan.recipe.sources) {
    const tool = reads.find(t => t.kind === "read" && t.name === source.tool);
    if (!tool || !["person_report", "query_data"].includes(source.tool)) throw missing;
    const { table, ...args } = source.args;
    if (month && !register) {
      if (!args.from && !args.to && !["payments", "attendance", "teacher_work", "classes", "test_results"].includes(String(args.dataset)))
        throw new UserError("These records have no date range. Choose a dated register.");
      const [year, m] = month.split("-").map(Number);
      args.from = month + "-01";
      args.to = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
      if (Array.isArray(args.filters)) args.filters = args.filters.filter(f => f.column !== "date");
    }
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
    if (month) {
      spec.title = (register ? "Attendance register" : fresh.title) + " · " + readableMonths(month);
      for (const block of spec.blocks) if (block.type === "table") delete block.caption;
    }
    restored.restore({ ...fresh, ref });
  }
  return { fileId, spec, results: restored, userNumbers: plan.recipe.userNumbers, edition: plan.recipe.edition };
}
