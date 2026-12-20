/**
 * paper_status: how many questions of a generated test are flagged or unreviewed and whether it can be released. Counts and short reasons only:
 * never question text, options or the key. Releasing stays a person's action in the existing review screen.
 */
import { z } from "zod";
import { defineHarnessTool } from "../core/tool";
import { paperReleaseStatus } from "../studio/release";

const Input = z.object({ testId: z.string().uuid() }).strict();
type In = z.infer<typeof Input>;
const Output = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), questions: z.number().int(), flagged: z.number().int(), unreviewed: z.number().int(), status: z.string().max(20), releasable: z.boolean(), reasons: z.array(z.string().max(200)).max(5), reviewPath: z.string().max(80) }),
  z.object({ ok: z.literal(false), reason: z.string().max(200) }),
]);
type Out = z.infer<typeof Output>;

export const paperStatusTool = defineHarnessTool<In, Out>({
  name: "paper_status",
  description: "Review status of a generated test: question count, how many are flagged, how many still need a person, and whether it can be released. Never shows questions or answers.",
  version: 1,
  perm: "tests.manage",
  input: Input as z.ZodType<In>,
  output: Output,
  capability: "read_own",
  data: { reads: ["D1"], emits: "D1" },
  taint: { produces: false },
  cost: { estSeconds: 0.3 },
  concurrency: "parallel_safe",
  idempotent: true,
  async run(ctx, input) {
    try {
      const r = await paperReleaseStatus(ctx.db, ctx.scope, input.testId);
      return { ok: true, questions: r.questions, flagged: r.flagged, unreviewed: r.unreviewed, status: r.status.slice(0, 20), releasable: r.releasable, reasons: r.reasons.map((x) => x.slice(0, 200)), reviewPath: `/tests/generator/${r.testId}` };
    } catch {
      return { ok: false, reason: "Test not found or not yours to manage." };
    }
  },
  render(o) {
    return [{ type: "result", title: "Paper status", text: o.ok ? `${o.questions} questions, ${o.flagged} flagged, ${o.unreviewed} unreviewed. ${o.releasable ? "Ready to release." : o.reasons.join(" ")}` : `Not available: ${o.reason}` }];
  },
});
export default paperStatusTool;
