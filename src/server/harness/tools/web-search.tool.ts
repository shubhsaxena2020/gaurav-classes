import { z } from "zod";
import { defineHarnessTool, labelled } from "../core/tool";
import { researchGuard } from "../research/runtime";
import { searchWeb } from "../research/pipeline";

const Hit = z.object({ url: z.string().max(500), title: labelled(z.string().max(200), "untrusted"), snippet: labelled(z.string().max(500), "untrusted") });

export default defineHarnessTool({
  name: "web_search",
  description: "Search the public web for syllabus or exam information. Only public topic wording is sent; results are untrusted quotations.",
  version: 1,
  perm: "assistant.use",
  input: z.object({ topic: z.string().min(2).max(160), terms: z.array(z.string().min(1).max(40)).max(6).optional(), limit: z.number().int().min(1).max(6).optional() }),
  output: z.object({ status: z.enum(["ok", "disabled", "refused", "unavailable"]), reason: z.string().max(400).optional(), provider: z.string().max(32).optional(), cached: z.boolean(), webCalls: z.number().int().min(0), hits: z.array(Hit).max(6) }),
  capability: "read_untrusted",
  data: { reads: ["D0"], emits: "D0" },
  taint: { produces: true },
  cost: { webCalls: 1, estSeconds: 15 },
  concurrency: "serial",
  idempotent: false,
  async run(ctx, input) {
    const g = await researchGuard(ctx);
    if (!g.ok) return { status: g.status, reason: g.reason, cached: false, webCalls: 0, hits: [] };
    const r = await searchWeb(g.deps, { topic: input.topic, terms: input.terms }, input.limit);
    if (r.status !== "ok") return { status: r.status, reason: r.reason.slice(0, 400), cached: false, webCalls: r.webCalls, hits: [] };
    return { status: "ok" as const, provider: r.provider, cached: r.cached, webCalls: r.webCalls, hits: r.hits.map((h) => ({ url: h.url, title: h.title, snippet: h.snippet })) };
  },
});
