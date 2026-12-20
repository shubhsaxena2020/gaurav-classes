import { z } from "zod";
import { defineHarnessTool, labelled } from "../core/tool";
import { buildBrief } from "../research/citations";
import { researchGuard } from "../research/runtime";

export default defineHarnessTool({
  name: "research_brief",
  description: "Assemble the quoted notes for this run's sources. Every line is shown as a quotation and must be reviewed by staff before use.",
  version: 1,
  perm: "assistant.use",
  input: z.object({ topic: z.string().max(160).optional() }),
  output: z.object({ status: z.enum(["needs_review", "disabled", "refused", "unavailable"]), reason: z.string().max(400).optional(), banner: z.string().max(400), markdown: labelled(z.string().max(20000), "untrusted"), citations: z.number().int().min(0), conflicts: z.number().int().min(0) }),
  capability: "read_untrusted",
  data: { reads: ["D0"], emits: "D0" },
  taint: { produces: true },
  cost: { estSeconds: 2 },
  concurrency: "serial",
  idempotent: true,
  async run(ctx, input) {
    const g = await researchGuard(ctx);
    if (!g.ok) return { status: g.status, reason: g.reason, banner: "", markdown: "", citations: 0, conflicts: 0 };
    const sources = await g.deps.store.listSources(g.deps.runId);
    const cites = await g.deps.store.listCitations(g.deps.runId);
    const b = buildBrief(input.topic ?? "research", sources, cites, [...new Set(cites.filter((c) => c.conflict && c.key).map((c) => c.key!))], 0);
    return { status: "needs_review" as const, banner: b.banner.slice(0, 400), markdown: b.markdown.slice(0, 20000), citations: cites.length, conflicts: b.conflicts.length };
  },
});
