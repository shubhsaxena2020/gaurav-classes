/**
 * paper_blueprint: turn a weekly-test request (batch, sections, topic weightage, difficulty mix, marking) into the exact plan the generator will
 * follow. Model-free and read-only: nothing is generated, saved or spent. The batch is resolved with the caller's own scope.
 */
import { z } from "zod";
import { resolveBatch } from "@/server/ai/agent/resolve";
import { defineHarnessTool } from "../core/tool";
import { Blueprint, BlueprintBase, planBlueprint } from "../studio/blueprint";

const Input = BlueprintBase.omit({ batchId: true }).extend({ batch: z.string().trim().min(1).max(120) });
type In = z.infer<typeof Input>;
const Section = z.object({ name: z.string().max(60), subject: z.string().max(80), count: z.number().int(), difficulty: z.object({ easy: z.number().int(), medium: z.number().int(), hard: z.number().int() }), topics: z.array(z.object({ topic: z.string().max(80), count: z.number().int() })).max(12) });
const Output = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), batchName: z.string().max(120), total: z.number().int(), totalMarks: z.number(), durationMin: z.number().int(), sections: z.array(Section).max(8), warnings: z.array(z.string().max(200)).max(12) }),
  z.object({ ok: z.literal(false), reason: z.string().max(300) }),
]);
type Out = z.infer<typeof Output>;

export const paperBlueprintTool = defineHarnessTool<In, Out>({
  name: "paper_blueprint",
  description: "Plan a weekly MCQ/numeric test: shows the exact question counts per section, difficulty and topic, the total marks and the duration. Generates nothing and costs nothing.",
  version: 1,
  perm: "tests.manage",
  input: Input as z.ZodType<In>,
  output: Output,
  capability: "read_own",
  data: { reads: ["D1"], emits: "D1" },
  taint: { produces: false },
  cost: { estSeconds: 0.2 },
  concurrency: "parallel_safe",
  idempotent: true,
  async run(ctx, input) {
    const b = await resolveBatch(ctx.db, ctx.scope, input.batch, ctx.userText);
    if ("clarify" in b) return { ok: false, reason: b.question.slice(0, 300) };
    if (!b.ok) return { ok: false, reason: b.error.slice(0, 300) };
    const { batch: _name, ...rest } = input;
    void _name;
    const parsed = Blueprint.safeParse({ ...rest, batchId: b.value.id });
    if (!parsed.success) return { ok: false, reason: (parsed.error.issues[0]?.message ?? "The blueprint is not valid.").slice(0, 300) };
    const plan = planBlueprint(parsed.data);
    return { ok: true, batchName: b.value.name.slice(0, 120), total: plan.total, totalMarks: plan.totalMarks, durationMin: plan.durationMin, sections: plan.sections, warnings: plan.warnings.map((w) => w.slice(0, 200)) };
  },
  render(o) {
    if (!o.ok) return [{ type: "result", title: "Paper blueprint", text: `Not available: ${o.reason}` }];
    return [{ type: "result", title: `Paper plan for ${o.batchName}`, columns: ["Section", "Questions", "Easy", "Medium", "Hard"], rows: o.sections.map((s) => [s.name, String(s.count), String(s.difficulty.easy), String(s.difficulty.medium), String(s.difficulty.hard)]), text: `${o.total} questions, ${o.totalMarks} marks, ${o.durationMin} min.` }];
  },
});
export default paperBlueprintTool;
