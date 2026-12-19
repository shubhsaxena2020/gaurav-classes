/**
 * OPT-IN live smoke test: HARNESS_RESEARCH_LIVE=1. Public topic only, at most 3 web calls (hard cap enforced by the spend counter).
 * Keys come from the environment (FIRECRAWL_API_KEY, optionally JINA_API_KEY) and are never printed. No key: the test skips with a message.
 */
import { describe, expect, it } from "vitest";
import { research } from "@/server/harness/research/pipeline";
import { providersFromEnv } from "@/server/harness/research/providers";
import { memorySpend } from "@/server/harness/research/spend";
import { memoryStore } from "@/server/harness/research/store";
import { RUN_ID } from "./research-kit";

const wanted = process.env.HARNESS_RESEARCH_LIVE === "1";
const hasKey = !!process.env.FIRECRAWL_API_KEY || !!process.env.JINA_API_KEY;
if (wanted && !hasKey) console.warn("[research-live] SKIPPED: set FIRECRAWL_API_KEY (or JINA_API_KEY) to run the live smoke test.");

describe.skipIf(!wanted || !hasKey)("WP-04 live smoke (max 3 web calls)", () => {
  it("researches a public topic and returns verified quotations from fetched text", async () => {
    const p = providersFromEnv();
    const spend = memorySpend(3);
    const store = memoryStore();
    const r = await research({ runId: RUN_ID, search: p.search, read: p.read, store, spend }, { topic: "CBSE class 10 quadratic equations syllabus", maxReads: 1, limit: 3 });
    expect(spend.used).toBeLessThanOrEqual(3);
    expect(r.status).toBe("needs_review");
    if (r.status === "needs_review") {
      const sources = new Map((await store.listSources(RUN_ID)).map((s) => [s.id, s]));
      const cites = await store.listCitations(RUN_ID);
      expect(cites.length).toBeGreaterThan(0);
      for (const c of cites) expect(sources.get(c.sourceId)!.text.slice(c.start, c.end)).toBe(c.quote);
      expect(r.brief.markdown).toContain("UNTRUSTED WEB CONTENT");
    }
  }, 120_000);
});
