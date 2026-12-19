import { z } from "zod";
import { defineHarnessTool, labelled } from "../core/tool";
import { researchGuard } from "../research/runtime";
import { allowedUrlList, extractCitations, readPage, type ResearchDeps } from "../research/pipeline";

const Cite = z.object({ citationId: z.string().max(60), sourceId: z.string().max(60), claim: labelled(z.string().max(300), "untrusted"), quote: labelled(z.string().max(600), "untrusted"), conflict: z.boolean() });

export default defineHarnessTool({
  name: "read_page",
  description: "Read pages that a web_search in this run returned, and extract verbatim quotations through the tool-less reader. Never opens other URLs.",
  version: 1,
  perm: "assistant.use",
  input: z.object({ question: z.string().min(2).max(160).optional(), urls: z.array(z.string().max(500)).max(3).optional(), fromSearch: z.number().int().min(1).max(3).optional() }).refine((v) => !!v.urls?.length || !!v.fromSearch, "give urls or fromSearch"),
  output: z.object({ status: z.enum(["ok", "disabled", "refused", "unavailable"]), reason: z.string().max(600).optional(), pagesRead: z.number().int().min(0), webCalls: z.number().int().min(0), citations: z.array(Cite).max(24), dropped: z.number().int().min(0) }),
  capability: "read_untrusted",
  data: { reads: ["D0"], emits: "D0" },
  taint: { produces: true },
  cost: { webCalls: 2, estSeconds: 40 },
  concurrency: "serial",
  idempotent: false, // retries are safe (deterministic row ids) but each attempt can spend; rely on the ledger, not tool retries
  async run(ctx, input) {
    const empty = { pagesRead: 0, webCalls: 0, citations: [], dropped: 0 };
    const g = await researchGuard(ctx);
    if (!g.ok) return { status: g.status, reason: g.reason, ...empty };
    const urls = input.urls?.length ? input.urls : await firstReturned(g.deps, input.fromSearch ?? 2);
    const question = input.question ?? "syllabus"; // public wording only: the reader re-classifies it and refuses anything else
    let pagesRead = 0;
    let webCalls = 0;
    let dropped = 0;
    let readerError: string | undefined;
    const reasons: string[] = [];
    const citations: z.infer<typeof Cite>[] = [];
    for (const u of urls) {
      const r = await readPage(g.deps, u);
      webCalls += r.webCalls;
      if (r.status !== "ok") {
        reasons.push(r.reason);
        continue;
      }
      pagesRead += 1;
      const ex = await extractCitations(g.deps, r.source, question);
      dropped += ex.rejected.length;
      readerError ??= ex.readerError;
      for (const c of ex.citations) citations.push({ citationId: c.id, sourceId: c.sourceId, claim: c.claim, quote: c.quote, conflict: c.conflict });
    }
    return { status: pagesRead ? ("ok" as const) : ("refused" as const), reason: [...reasons, ...(readerError ? [`reader:${readerError}`] : [])].join("; ").slice(0, 600) || undefined, pagesRead, webCalls, citations: citations.slice(0, 24), dropped };
  },
});

async function firstReturned(d: ResearchDeps, n: number): Promise<string[]> {
  return (await allowedUrlList(d)).slice(0, n);
}
