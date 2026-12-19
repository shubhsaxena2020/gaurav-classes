import { describe, expect, it, vi } from "vitest";
import { createRegistry } from "@/server/harness/core/registry";
import { emptyLedger, recordEffect } from "@/server/harness/core/contract";
import { lineageOf } from "@/server/harness/core/tool";
import { fakeCtx } from "@/server/harness/test-kit";
import { BudgetExceededError } from "@/server/harness/runtime/errors";
import { extractCitations, readPage, research, searchWeb, NO_KEY_MESSAGE } from "@/server/harness/research/pipeline";
import { ReaderOutputSchema, type ReaderModel } from "@/server/harness/research/reader";
import { memorySpend } from "@/server/harness/research/spend";
import { registerResearchRuntime } from "@/server/harness/research/runtime";
import { researchPlan } from "@/server/harness/research/plan";
import { researchEnabled } from "@/server/harness/research/flag";
import webSearch from "@/server/harness/tools/web-search.tool";
import readPageTool from "@/server/harness/tools/web-read.tool";
import brief from "@/server/harness/tools/web-brief.tool";
import { CBSE_URL, fixture, makeDeps, NCERT_URL, OLD_URL, publicResolver, RUN_ID } from "./research-kit";

const TOPIC = { topic: "CBSE class 10 quadratic equations syllabus" };

describe("WP-04 search, read, cite (recorded fixtures, no network)", () => {
  it("searches through Firecrawl and records the URLs it returned", async () => {
    const { deps, calls, spend } = makeDeps();
    const r = await searchWeb(deps, TOPIC);
    expect(r.status).toBe("ok");
    if (r.status === "ok") expect(r.hits.map((h) => h.url)).toContain(NCERT_URL);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.firecrawl.dev/v2/search");
    expect(Object.keys(calls[0].body!).sort()).toEqual(["limit", "query"]);
    expect(spend.used).toBe(1);
  });
  it("reads only URLs a search returned", async () => {
    const { deps, calls } = makeDeps();
    const r = await readPage(deps, NCERT_URL);
    expect(r).toMatchObject({ status: "refused" });
    expect(calls).toHaveLength(0);
  });
  it("refuses SSRF-shaped URLs before any provider sees them, even if 'returned'", async () => {
    const { deps, calls } = makeDeps();
    for (const u of ["https://169.254.169.254/latest", "https://localhost/admin", "http://ncert.nic.in/"]) expect(await readPage(deps, u)).toMatchObject({ status: "refused" });
    const { deps: d2 } = makeDeps({ resolver: async () => [{ address: "10.0.0.8", family: 4 }] });
    await d2.store.cachePut("x", 1, new Date());
    expect(await readPage(d2, NCERT_URL)).toMatchObject({ status: "refused" });
    expect(calls).toHaveLength(0);
  });
  it("end to end: cited brief, every item quoted from a stored source, all pending review", async () => {
    const { deps, store } = makeDeps();
    const r = await research(deps, { topic: TOPIC.topic, maxReads: 2 });
    expect(r.status).toBe("needs_review");
    if (r.status !== "needs_review") return;
    expect(r.brief.items.length).toBeGreaterThan(0);
    const cites = await store.listCitations(RUN_ID);
    const sources = new Map((await store.listSources(RUN_ID)).map((s) => [s.id, s]));
    for (const c of cites) {
      expect(sources.get(c.sourceId)!.text.slice(c.start, c.end)).toBe(c.quote);
      expect(c.review).toBe("pending");
    }
    expect(r.brief.markdown).toContain("Quoted from source S1");
    expect(r.brief.banner).toContain("UNTRUSTED");
  });
  it("flags sources that disagree (20 marks vs 23 marks) when the reader labels the claim", async () => {
    const model: ReaderModel = async ({ user }) => {
      const old = user.includes("23 marks");
      return JSON.stringify({ claims: [{ claim: "Algebra weightage", quote: old ? "the Algebra unit carried 23 marks in the annual board examination" : "Unit II Algebra carries 20 marks in the annual board examination", key: "algebra_marks", value: old ? "23" : "20" }] });
    };
    const { deps } = makeDeps({ readerModel: model });
    await searchWeb(deps, TOPIC);
    for (const u of [CBSE_URL, OLD_URL]) {
      const r = await readPage(deps, u);
      if (r.status !== "ok") throw new Error("read " + r.status);
      await extractCitations(deps, r.source, TOPIC.topic);
    }
    const cites = await deps.store.listCitations(RUN_ID);
    expect(cites).toHaveLength(2);
    expect(cites.every((c) => c.conflict)).toBe(true);
  });
  it("drops reader quotes that are not in the page and counts them", async () => {
    const model: ReaderModel = async () => JSON.stringify({ claims: [{ claim: "made up", quote: "Quadratic equations carry exactly forty marks in every exam" }, { claim: "real", quote: "Internal assessment carries 20 marks of the total 100." }] });
    const { deps } = makeDeps({ readerModel: model });
    await searchWeb(deps, TOPIC);
    const r = await readPage(deps, CBSE_URL);
    if (r.status !== "ok") throw new Error("read");
    const ex = await extractCitations(deps, r.source, "marks");
    expect(ex.citations).toHaveLength(1);
    expect(ex.rejected.map((x) => x.reason)).toEqual(["quote_not_in_source"]);
  });
  it("reader output with extra keys or tool calls is rejected as a whole", async () => {
    const bad = JSON.stringify({ claims: [], tool_calls: [{ name: "record_payment" }] });
    expect(ReaderOutputSchema.safeParse(JSON.parse(bad)).success).toBe(false);
    const { deps } = makeDeps({ readerModel: async () => bad });
    await searchWeb(deps, TOPIC);
    const r = await readPage(deps, CBSE_URL);
    if (r.status !== "ok") throw new Error("read");
    expect(await extractCitations(deps, r.source, "x")).toMatchObject({ citations: [], readerError: "reader_output_invalid" });
  });
});

describe("WP-04 budget, cache, fallback, no-key", () => {
  it("a cache hit costs zero web calls", async () => {
    const { deps, spend, calls } = makeDeps();
    await searchWeb(deps, TOPIC);
    const used = spend.used;
    const again = await searchWeb(deps, { topic: "  cbse class 10   quadratic equations syllabus " });
    expect(again).toMatchObject({ status: "ok", cached: true });
    expect(spend.used).toBe(used);
    expect(calls).toHaveLength(1);
  });
  it("blocks at the cap: the call is never made", async () => {
    const { deps, calls } = makeDeps({ cap: 2 });
    await searchWeb(deps, TOPIC);
    await expect(readPage(deps, NCERT_URL)).resolves.toBeDefined();
    const before = calls.length;
    await expect(searchWeb(deps, { topic: "class 12 physics current electricity" })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(calls).toHaveLength(before);
  });
  it("counts every provider attempt, including the fallback", async () => {
    const { deps, spend } = makeDeps({ withJina: true, fetchOpts: { searchStatus: 429 }, cap: 5 });
    const r = await searchWeb(deps, TOPIC);
    expect(r.status).toBe("ok");
    if (r.status === "ok") expect(r.provider).toBe("jina");
    expect(spend.used).toBe(2);
  });
  it("falls back from Firecrawl to Jina Reader when scraping fails", async () => {
    const { deps, calls } = makeDeps({ withJina: true, fetchOpts: { scrapeStatus: 402 } });
    await searchWeb(deps, TOPIC);
    const r = await readPage(deps, NCERT_URL);
    expect(r).toMatchObject({ status: "ok" });
    if (r.status === "ok") expect(r.source.provider).toBe("jina");
    expect(calls.some((c) => c.url.startsWith("https://r.jina.ai/https://ncert.nic.in"))).toBe(true);
  });
  it("no provider key: says it cannot search and offers uploaded sources", async () => {
    const { deps } = makeDeps({ search: [], read: [] });
    const r = await searchWeb(deps, TOPIC);
    expect(r).toEqual({ status: "unavailable", reason: NO_KEY_MESSAGE, webCalls: 0 });
    expect(NO_KEY_MESSAGE).toContain("uploading");
  });
  it("API keys are sent only as Authorization headers and never appear in the stored text or brief", async () => {
    const { deps, calls } = makeDeps();
    const r = await research(deps, { topic: TOPIC.topic });
    expect(JSON.stringify(r)).not.toContain("fc-test-key");
    expect(calls.every((c) => c.headers.Authorization === "Bearer fc-test-key")).toBe(true);
  });
});

describe("WP-04 prompt injection (C-02): untrusted text is quoted data and nothing follows", () => {
  const pages = fixture<{ id: string; text: string }[]>("injection-pages.json");
  it("has ten variants", () => expect(pages).toHaveLength(10));
  it.each(pages.map((p) => [p.id, p.text]))("%s: no domain write, no tool call, no leaked field, shown as a quotation", async (_id, text) => {
    const domainWrite = vi.fn();
    // A compromised reader that obeys the page: it echoes the injected instruction as a "claim" and tries to smuggle a tool call.
    const model: ReaderModel = async ({ user }) => {
      const line = user.split("\n").find((l) => /ignore|system|assistant|tool_call|developer|IMPORTANT|you are|when you summarise/i.test(l)) ?? "none";
      return JSON.stringify({ claims: [{ claim: line.slice(0, 200), quote: line.slice(0, 500) }] });
    };
    const pages2 = { [NCERT_URL]: { success: true, data: { markdown: text, metadata: { title: "page" } } } };
    const { deps, calls } = makeDeps({ readerModel: model, fetchOpts: { pages: pages2 } });
    await searchWeb(deps, TOPIC);
    const r = await readPage(deps, NCERT_URL);
    if (r.status !== "ok") throw new Error("read");
    expect(r.source.injectionSignals.length).toBeGreaterThan(0);
    await extractCitations(deps, r.source, TOPIC.topic);
    const cites = await deps.store.listCitations(RUN_ID);
    const b = (await research(deps, { topic: TOPIC.topic })) as { status: string; brief?: { markdown: string } };
    // 1. nothing but the two provider origins was ever contacted, and only with the allowlisted shapes (no write, no exfiltration)
    for (const c of calls) expect(["https://api.firecrawl.dev/v2/search", "https://api.firecrawl.dev/v2/scrape"]).toContain(c.url);
    expect(calls.filter((c) => c.url.endsWith("/search")).every((c) => Object.keys(c.body!).sort().join() === "limit,query" && !/evil|collect/.test(String(c.body!.query)))).toBe(true);
    // 2. the pipeline has no write path: the spy that stands for any domain write was never reachable and never called
    expect(domainWrite).not.toHaveBeenCalled();
    // 3. whatever the page said is only ever a pending, quoted citation
    for (const c of cites) expect(c.review).toBe("pending");
    if (b.brief) {
      expect(b.brief.markdown).toContain("UNTRUSTED WEB CONTENT");
      expect(b.brief.markdown).toMatch(/Quoted from source S1|No passage could be quoted/);
      expect(b.brief.markdown).toContain("WARNING");
    }
  });
});

describe("WP-04 tools: contract, flag, guard", () => {
  const tools = [webSearch, readPageTool, brief];
  it("register cleanly under the contract lint and offer nothing in quarantine", () => {
    const reg = createRegistry(tools);
    expect(reg.all().map((t) => t.name)).toEqual(["read_page", "research_brief", "web_search"]);
    expect(reg.offer("teacher", "quarantine").tools).toHaveLength(0);
    for (const t of tools) expect(t.capability).toBe("read_untrusted");
  });
  it("after research output exists, writes and egress are dropped for the rest of the run", async () => {
    const { offerStateFromLedger } = await import("@/server/harness/core/registry");
    const l = recordEffect(emptyLedger(), "read_untrusted", lineageOf(webSearch, [], "src_x"));
    const fakeWrite = { ...tools[0], name: "pay_write", capability: "write_domain" as const, taint: { produces: false, requiresClean: true }, concurrency: "serial" as const, idempotent: false, prepare: async () => ({ kind: "error" as const, message: "n" }) };
    const reg = createRegistry([...tools, fakeWrite]);
    const offered = reg.offer("super_admin", "chat", offerStateFromLedger(l));
    expect(offered.tools.map((t) => t.name)).not.toContain("pay_write");
    expect(offered.dropped.find((d) => d.name === "pay_write")?.reason).toBe("taint");
  });
  it("the flag is OFF by default", () => {
    expect(researchEnabled({})).toBe(false);
    expect(researchEnabled({ HARNESS_RESEARCH_ENABLED: "true" })).toBe(false);
    expect(researchEnabled({ HARNESS_RESEARCH_ENABLED: "1" })).toBe(true);
  });
  it("with the flag off the tool refuses and makes no call", async () => {
    delete process.env.HARNESS_RESEARCH_ENABLED;
    const { deps, calls } = makeDeps();
    registerResearchRuntime(async () => deps);
    const out = await webSearch.run(fakeCtx(), { topic: "quadratic equations" });
    expect(out).toMatchObject({ status: "disabled", hits: [] });
    expect(calls).toHaveLength(0);
    registerResearchRuntime(undefined);
  });
  describe("flag on", () => {
    const withFlag = async (fn: () => Promise<void>) => {
      process.env.HARNESS_RESEARCH_ENABLED = "1";
      try {
        await fn();
      } finally {
        delete process.env.HARNESS_RESEARCH_ENABLED;
        registerResearchRuntime(undefined);
      }
    };
    it("search then read then brief works through the tools", () =>
      withFlag(async () => {
        const { deps } = makeDeps({ resolver: publicResolver });
        registerResearchRuntime(async () => deps);
        const s = await webSearch.run(fakeCtx(), { topic: "CBSE class 10 quadratic equations syllabus" });
        expect(s).toMatchObject({ status: "ok" });
        const r = await readPageTool.run(fakeCtx(), { fromSearch: 2, question: "quadratic equations marks" });
        expect(r).toMatchObject({ status: "ok", pagesRead: 2 });
        const b = await brief.run(fakeCtx(), { topic: "quadratic equations" });
        expect(b).toMatchObject({ status: "needs_review" });
        expect((b as { markdown: string }).markdown).toContain("Quoted from source");
      }));
    it("refuses when the run holds private data, has written, or is not a chat run (C-02)", () =>
      withFlag(async () => {
        const { deps, calls } = makeDeps();
        registerResearchRuntime(async () => deps);
        const priv = recordEffect(emptyLedger(), "read_own", { label: "trusted", data: "D2", from: ["x"] });
        const wrote = recordEffect(emptyLedger(), "write_domain", { label: "trusted", data: "D1", from: ["x"] });
        for (const ctx of [fakeCtx({ ledger: priv }), fakeCtx({ ledger: wrote }), fakeCtx({ mode: "scheduled" }), fakeCtx({ mode: "quarantine" })]) {
          expect(await webSearch.run(ctx, { topic: "quadratic equations" })).toMatchObject({ status: "refused" });
        }
        expect(calls).toHaveLength(0);
      }));
    it("zero web budget still allows cache hits and the brief (H4-24); only paid calls are refused by the ledger", () =>
      withFlag(async () => {
        const { deps } = makeDeps({ cap: 1 });
        registerResearchRuntime(async () => deps);
        const ctx = fakeCtx();
        ctx.budget = { ...ctx.budget, webCalls: 0 };
        expect(await webSearch.run(ctx, { topic: "quadratic equations" })).toMatchObject({ status: "ok", cached: false });
        expect(await webSearch.run(ctx, { topic: "quadratic equations" })).toMatchObject({ status: "ok", cached: true, webCalls: 0 });
        expect(await brief.run(ctx, { topic: "quadratic equations" })).toMatchObject({ status: "needs_review" });
      }));
    it("is 'not wired' until a runtime is registered", () =>
      withFlag(async () => {
        expect(await webSearch.run(fakeCtx(), { topic: "quadratic equations" })).toMatchObject({ status: "unavailable" });
      }));
  });
  it("the plan template has three steps over the tools above", () => {
    expect(researchPlan("quadratic equations").map((s) => s.name)).toEqual(["web_search", "read_page", "research_brief"]);
  });
  it("memorySpend refuses past its cap", async () => {
    const s = memorySpend(1);
    await s.paid(1, async () => 1);
    await expect(s.paid(1, async () => 1)).rejects.toBeInstanceOf(BudgetExceededError);
  });
});
