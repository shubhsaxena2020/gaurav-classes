/** Regression tests for the Codex r9 findings H4-01 .. H4-27 (WP-04). Test names carry the finding id. */
import http from "node:http";
import { describe, expect, it, vi } from "vitest";
import { OutboundDenied, authorizeEffect, type Authority, type OutboundSerializer } from "@/server/harness/core/contract";
import { BudgetExceededError, StopSignal } from "@/server/harness/runtime/errors";
import { buildBrief, boundAnnotations, findQuoteSpan, mdEscape, sha256Hex, verifyCitation, type StoredSource } from "@/server/harness/research/citations";
import { allowedUrlList, cacheKey, extractCitations, readPage, research, searchWeb } from "@/server/harness/research/pipeline";
import { firecrawl, jina, ProviderError } from "@/server/harness/research/providers";
import { assertEgress, checkReadTarget, classifyPublicText, EgressDenied } from "@/server/harness/research/query";
import { quarantinedRead, type ReaderModel } from "@/server/harness/research/reader";
import { reviewCitation } from "@/server/harness/research/review";
import { RESEARCH_TOOLS, researchGuard, validateResearchPlan, registerResearchRuntime } from "@/server/harness/research/runtime";
import { nodeTransport, raceAbort, SsrfError } from "@/server/harness/research/ssrf";
import { memorySpend } from "@/server/harness/research/spend";
import { CACHE_MAX_BYTES, MAX_RUN_URLS, memoryStore } from "@/server/harness/research/store";
import { fakeCtx } from "@/server/harness/test-kit";
import { researchPlan, researchStartInput } from "@/server/harness/research/plan";
import { CBSE_URL, fixture, makeDeps, NCERT_URL, OLD_URL, publicResolver, RUN_ID } from "./research-kit";

const TOPIC = { topic: "CBSE class 10 quadratic equations syllabus" };
const CANARIES = ["zorblat", "quenby", "9876501234", "12000", "gc20240123"];
const bodiesOf = (calls: { url: string; body: Record<string, unknown> | null }[]) => JSON.stringify(calls.map((c) => [c.url, c.body]));
const withFlag = async (fn: () => Promise<void>) => {
  process.env.HARNESS_RESEARCH_ENABLED = "1";
  try {
    await fn();
  } finally {
    delete process.env.HARNESS_RESEARCH_ENABLED;
    registerResearchRuntime(undefined);
  }
};

describe("H4-01 allowlist query design", () => {
  it.each([
    ["lower-case name", "zorblat quenby quadratic equations"],
    ["single lower-case name", "maths class 10 quenby"],
    ["transliteration variant", "rahul sharma class 10 maths"],
    ["fee amount", "quadratic equations fees 12000"],
    ["marks annotation", "quadratic equations marks 40"],
    ["balance words with amount", "class 10 maths balance 5000"],
    ["short roll number", "class 10 maths roll 34"],
    ["unknown word", "quadratic equations dues"],
  ])("refuses %s", (_n, q) => expect(classifyPublicText(q).data).toBe("D3"));
  it("accepts closed-vocabulary queries and numbers in public positions", () => {
    for (const q of ["CBSE class 10 quadratic equations syllabus 2025-26", "NCERT class 12 physics chapter 3 current electricity", "JEE main previous year questions on Newton laws of motion"]) expect(classifyPublicText(q).data).toBe("D0");
  });
  it("a server-approved topic token widens the vocabulary, nothing else does", () => {
    expect(classifyPublicText("class 10 maths vedic").data).toBe("D3");
    expect(classifyPublicText("class 10 maths vedic", { approvedTokens: ["vedic"] }).data).toBe("D0");
  });
  it("no canary reaches ANY provider body, for either provider (captured HTTP bodies)", async () => {
    const { deps, calls } = makeDeps({ withJina: true });
    for (const topic of ["zorblat quenby quadratic equations", "quadratic equations fees 12000", "class 10 maths gc20240123", "call 9876501234 maths"]) await searchWeb(deps, { topic });
    expect(calls).toHaveLength(0);
    await searchWeb(deps, TOPIC);
    const wire = bodiesOf(calls).toLowerCase();
    for (const c of CANARIES) expect(wire).not.toContain(c);
  });
  it("the sink repeats the allowlist on the exact payload", () => {
    expect(() => assertEgress({ endpoint: "firecrawl.search", url: "https://api.firecrawl.dev/v2/search", method: "POST", body: { query: "quenby maths", limit: 3 } })).toThrow(EgressDenied);
  });
});

describe("H4-02 / H4-10 reader boundary", () => {
  const src = (text: string): StoredSource => ({ id: "src_1", runId: RUN_ID, provider: "firecrawl", url: NCERT_URL, host: "ncert.nic.in", title: "t", text, textSha256: sha256Hex(text), bytes: text.length, fetchedAt: "2026-12-20T06:30:00.000Z", injectionSignals: [] });
  const page = "A quadratic equation in the variable x is an equation of the form ax2 + bx + c = 0.";
  it("a free-text question with a name or amount never reaches the model", async () => {
    const model = vi.fn<ReaderModel>(async () => '{"claims":[]}');
    const spend = memorySpend(5);
    for (const q of ["marks of quenby", "dues 12000 of class 10", "https://x.example.net"]) expect(await quarantinedRead(model, src(page), q, { modelSpend: spend })).toMatchObject({ ok: false, reason: "reader_question_not_public" });
    expect(model).not.toHaveBeenCalled();
    expect(spend.used).toBe(0);
  });
  it("a page carrying a private term stays on the local extractive path", async () => {
    const model = vi.fn<ReaderModel>(async () => '{"claims":[]}');
    expect(await quarantinedRead(model, src(`${page} Contact Quenby Zorblat.`), "quadratic equations", { modelSpend: memorySpend(5), privateTerms: ["Zorblat Quenby", "quenby"] })).toMatchObject({ ok: false });
    expect(model).not.toHaveBeenCalled();
  });
  it("no model spend means no model call; with it, every attempt is reserved and the cap is enforced", async () => {
    const model = vi.fn<ReaderModel>(async () => '{"claims":[]}');
    expect(await quarantinedRead(model, src(page), "quadratic equations", {})).toMatchObject({ reason: "reader_budget" });
    expect(model).not.toHaveBeenCalled();
    const spend = memorySpend(1);
    await quarantinedRead(model, src(page), "quadratic equations", { modelSpend: spend });
    await expect(quarantinedRead(model, src(page), "quadratic equations", { modelSpend: spend })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(model).toHaveBeenCalledTimes(1);
  });
  it("an oversized or hanging reply is bounded", async () => {
    expect(await quarantinedRead(async () => "x".repeat(30_000), src(page), "quadratic equations", { modelSpend: memorySpend(5) })).toMatchObject({ reason: "reader_output_invalid" });
    const ac = new AbortController();
    const slow = quarantinedRead(() => new Promise<string>(() => undefined), src(page), "quadratic equations", { modelSpend: memorySpend(5), signal: ac.signal });
    ac.abort();
    expect(await slow).toMatchObject({ reason: "reader_failed" });
  });
});

describe("H4-03 research-run isolation inputs", () => {
  it("a research plan must contain only research steps", () => {
    expect(validateResearchPlan(researchPlan("quadratic equations"))).toEqual([]);
    expect(validateResearchPlan([{ name: "web_search" }, { name: "record_payment" }])).toEqual(["record_payment"]);
    expect(RESEARCH_TOOLS).toEqual(["web_search", "read_page", "research_brief"]);
  });
  it("the start input carries an explicit web budget (the engine default is zero)", () => {
    expect(researchStartInput("quadratic equations").budget?.webCalls).toBeGreaterThan(0);
  });
  it("the guard refuses a run that has already read centre data", () =>
    withFlag(async () => {
      const { deps } = makeDeps();
      registerResearchRuntime(async () => deps);
      const ctx = fakeCtx();
      ctx.ledger = { ...ctx.ledger, counts: { ...ctx.ledger.counts, read_own: 1 } };
      expect(await researchGuard(ctx)).toMatchObject({ ok: false, status: "refused" });
    }));
});

describe("H4-04 / H4-05 read admission", () => {
  it("a host outside the server-owned catalogue is refused with zero DNS and zero provider calls", async () => {
    const resolver = vi.fn(publicResolver);
    const { deps, calls } = makeDeps({ resolver, fetchOpts: { searchBody: { success: true, data: { web: [{ url: "https://some-coaching.example.com/notes", title: "x", description: "y" }] } } } });
    await searchWeb(deps, TOPIC);
    expect(await readPage(deps, "https://some-coaching.example.com/notes")).toMatchObject({ status: "refused" });
    expect(resolver).not.toHaveBeenCalled();
    expect(calls.filter((c) => c.url.includes("scrape"))).toHaveLength(0);
  });
  it("an unadmitted URL triggers NO DNS lookup; an admitted one triggers exactly one", async () => {
    const resolver = vi.fn(publicResolver);
    const { deps } = makeDeps({ resolver });
    expect(await readPage(deps, NCERT_URL)).toMatchObject({ status: "refused" });
    expect(resolver).toHaveBeenCalledTimes(0);
    await searchWeb(deps, TOPIC);
    expect(await readPage(deps, NCERT_URL)).toMatchObject({ status: "ok" });
    expect(resolver).toHaveBeenCalledTimes(1);
  });
  it("a private-DNS answer for an ADMITTED url is refused and nothing is sent", async () => {
    const { deps, calls } = makeDeps({ resolver: async () => [{ address: "10.0.0.8", family: 4 }] });
    await searchWeb(deps, TOPIC);
    const before = calls.length;
    expect(await readPage(deps, NCERT_URL)).toMatchObject({ status: "refused" });
    expect(calls).toHaveLength(before);
  });
  it("a slow resolver is cut off by the run deadline", async () => {
    const ac = new AbortController();
    const { deps } = makeDeps({ resolver: () => new Promise(() => undefined), signal: ac.signal });
    await searchWeb(deps, TOPIC);
    const p = readPage(deps, NCERT_URL);
    setTimeout(() => ac.abort(), 20);
    expect(await p).toMatchObject({ status: "refused" });
    await expect(raceAbort(new Promise(() => undefined), AbortSignal.abort())).rejects.toBeInstanceOf(SsrfError);
  });
});

describe("H4-06 the wire request is the authorised one", () => {
  it("each provider is authorised separately: a serializer that denies the fallback blocks it and its request is never made", async () => {
    const serializer: OutboundSerializer = {
      serialize(req) {
        if (req.provider === "jina") throw new OutboundDenied("jina not approved", 0);
        return { provider: req.provider, purpose: req.purpose, parts: req.parts.map((p) => ({ kind: p.kind, text: p.text })) };
      },
    };
    const { deps, calls } = makeDeps({ withJina: true, serializer, fetchOpts: { searchStatus: 429 } });
    const r = await searchWeb(deps, TOPIC);
    expect(r.status).toBe("refused");
    expect(calls.every((c) => !c.url.includes("jina"))).toBe(true);
  });
  it("the text the serializer returns is exactly what is sent", async () => {
    const serializer: OutboundSerializer = { serialize: (req) => ({ provider: req.provider, purpose: req.purpose, parts: req.parts.map((p) => ({ kind: p.kind, text: p.text.toUpperCase() })) }) };
    const sent: Record<string, unknown>[] = [];
    const { deps } = makeDeps({ serializer, search: [], read: [] });
    deps.search = [
      firecrawl("k", async (_u, i) => {
        sent.push(JSON.parse(String(i?.body)));
        return new Response(JSON.stringify({ success: true, data: { web: [] } }));
      }),
    ];
    await searchWeb(deps, { topic: "quadratic equations" });
    // egress then sees an upper-case query: still public vocabulary, and it is what went out
    expect(sent[0]?.query).toBe("QUADRATIC EQUATIONS");
  });
  it.each([
    ["token in path", "https://ncert.nic.in/a/0123456789abcdef0123456789abcdef/x"],
    ["query secret key", "https://ncert.nic.in/a?token=abc"],
    ["student-id value", "https://ncert.nic.in/a?id=123456789012"],
    ["many params", "https://ncert.nic.in/a?a=1&b=2&c=3&d=4"],
    ["duplicate params", "https://ncert.nic.in/a?p=1&p=2"],
    ["odd path chars", "https://ncert.nic.in/a/b%20c%00"],
    ["credentials", "https://u:p@ncert.nic.in/a"],
    ["nine-digit run", "https://ncert.nic.in/results/987650123"],
  ])("a read target with %s is not admitted", (_n, url) => {
    expect(checkReadTarget(url)).not.toBeNull();
    expect(() => assertEgress({ endpoint: "firecrawl.scrape", url: "https://api.firecrawl.dev/v2/scrape", method: "POST", body: { url, formats: ["markdown"], onlyMainContent: true } })).toThrow(EgressDenied);
  });
  it("a clean public URL is admitted", () => expect(checkReadTarget(NCERT_URL)).toBeNull());
});

describe("H4-08 fenced, idempotent persistence", () => {
  it("a checkpoint that stops the run prevents anything from being stored", async () => {
    const checkpoint = vi.fn(async () => {
      throw new StopSignal("fenced", "lost the lease");
    });
    const { deps, store } = makeDeps({ checkpoint });
    await expect(searchWeb(deps, TOPIC)).rejects.toBeInstanceOf(StopSignal);
    expect(await store.listRunUrls(RUN_ID)).toEqual([]);
  });
  it("replaying a read and an extraction creates no duplicate sources or citations", async () => {
    const { deps, store } = makeDeps();
    await searchWeb(deps, TOPIC);
    for (let i = 0; i < 2; i++) {
      const r = await readPage(deps, CBSE_URL);
      if (r.status !== "ok") throw new Error("read");
      await extractCitations(deps, r.source, TOPIC.topic);
    }
    expect(await store.listSources(RUN_ID)).toHaveLength(1);
    const c1 = await store.listCitations(RUN_ID);
    expect(new Set(c1.map((c) => c.id)).size).toBe(c1.length);
    const again = await store.listCitations(RUN_ID);
    expect(again.length).toBe(c1.length);
  });
  it("the tools are not marked idempotent (retries spend)", async () => {
    const [s, r] = await Promise.all([import("@/server/harness/tools/web-search.tool"), import("@/server/harness/tools/web-read.tool")]);
    expect(s.default.idempotent).toBe(false);
    expect(r.default.idempotent).toBe(false);
  });
});

describe("H4-11 deadline and cancellation", () => {
  it("a run whose signal already fired sends nothing and refunds the reservation", async () => {
    const { deps, calls, spend } = makeDeps({ signal: AbortSignal.abort() });
    const r = await searchWeb(deps, TOPIC);
    expect(r.status).toBe("refused");
    expect(calls).toHaveLength(0);
    expect(spend.used).toBe(0);
  });
  it("unread provider bodies are cancelled on early exits (redirect, HTTP error, oversize)", async () => {
    for (const mode of ["redirect", "error", "big"]) {
      const cancel = vi.fn();
      const body = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("x"));
        },
        cancel,
      });
      const f = (async () => new Response(body, { status: mode === "redirect" ? 302 : mode === "error" ? 500 : 200, headers: mode === "big" ? { "content-length": "99999999" } : {} })) as typeof fetch;
      await expect(firecrawl("k", f).search("quadratic equations", { limit: 2 })).rejects.toBeInstanceOf(ProviderError);
      expect(cancel).toHaveBeenCalled();
    }
  });
  it("the guard refuses to start web work with almost no time left", () =>
    withFlag(async () => {
      const { deps } = makeDeps();
      registerResearchRuntime(async () => deps);
      const ctx = fakeCtx();
      ctx.deadline = { at: Date.now() + 2000, signal: new AbortController().signal };
      expect(await researchGuard(ctx)).toMatchObject({ ok: false, status: "refused" });
    }));
});

describe("H4-12 / H4-13 cache identity and provider identity", () => {
  const A = "https://ncert.nic.in/Docs/Ch4.pdf";
  const B = "https://ncert.nic.in/docs/ch4.pdf";
  const page = (t: string) => ({ success: true, data: { markdown: t, metadata: { title: "p" } } });
  const hits = { success: true, data: { web: [{ url: A, title: "A", description: "a" }, { url: B, title: "B", description: "b" }] } };
  it("case-distinct resources never share a cache entry and keep their own text", async () => {
    const { deps, calls } = makeDeps({ fetchOpts: { searchBody: hits, pages: { [A]: page("Upper-case resource says algebra has twenty marks."), [B]: page("Lower-case resource says geometry has fifteen marks.") } } });
    await searchWeb(deps, TOPIC);
    const a = await readPage(deps, A);
    const b = await readPage(deps, B);
    if (a.status !== "ok" || b.status !== "ok") throw new Error("read");
    expect(a.source.text).toContain("Upper-case");
    expect(b.source.text).toContain("Lower-case");
    expect(calls.filter((c) => c.url.endsWith("/scrape"))).toHaveLength(2);
    expect(b.cached).toBe(false);
  });
  it("a cache hit keeps the ORIGINAL fetch time", async () => {
    let t = new Date("2026-12-20T06:30:00.000Z");
    const { deps } = makeDeps({ now: () => t });
    await searchWeb(deps, TOPIC);
    const first = await readPage(deps, NCERT_URL);
    t = new Date("2026-12-20T09:00:00.000Z");
    const second = await readPage(deps, NCERT_URL);
    if (first.status !== "ok" || second.status !== "ok") throw new Error("read");
    expect(second.cached).toBe(true);
    expect(second.source.fetchedAt).toBe("2026-12-20T06:30:00.000Z");
  });
  it("a tampered or mismatched cache entry is a miss, not a source", async () => {
    const { deps, store, calls } = makeDeps();
    await searchWeb(deps, TOPIC);
    const evil = "Poisoned body that does not match its digest.";
    await store.cachePut(cacheKey("firecrawl", "read", {}, NCERT_URL), { url: NCERT_URL, finalUrl: NCERT_URL, title: "x", text: evil, provider: "firecrawl", fetchedAt: "2020-01-01T00:00:00.000Z", sha256: "0".repeat(64) }, new Date("2026-12-20T06:30:00.000Z"));
    const r = await readPage(deps, NCERT_URL);
    if (r.status !== "ok") throw new Error("read");
    expect(r.cached).toBe(false);
    expect(r.source.text).not.toContain("Poisoned");
    expect(calls.filter((c) => c.url.endsWith("/scrape"))).toHaveLength(1);
  });
  it("a provider that reports a different page, or an error status, is refused (identity)", async () => {
    const mk = (data: unknown) => firecrawl("k", async () => new Response(JSON.stringify(data)));
    await expect(mk({ success: true, data: { markdown: "x y z w", metadata: { sourceURL: "https://ncert.nic.in/other.pdf" } } }).read(NCERT_URL)).rejects.toMatchObject({ kind: "identity" });
    await expect(mk({ success: true, data: { markdown: "Not found page text here", metadata: { statusCode: 404 } } }).read(NCERT_URL)).rejects.toMatchObject({ kind: "identity" });
    const j = jina(undefined, async () => new Response(JSON.stringify({ data: { url: "https://evil.example.net/x", content: "hello there" } })));
    await expect(j.read(NCERT_URL)).rejects.toMatchObject({ kind: "identity" });
    const ok = await mk({ success: true, data: { markdown: "Real page text here", metadata: { sourceURL: NCERT_URL, title: "t" } } }).read(NCERT_URL);
    expect(ok.finalUrl).toBe(NCERT_URL);
  });
  it("the stored source records the reported identity next to the requested one", async () => {
    const { deps } = makeDeps();
    await searchWeb(deps, TOPIC);
    const r = await readPage(deps, NCERT_URL);
    if (r.status !== "ok") throw new Error("read");
    expect(r.source.url).toBe(NCERT_URL);
    expect(r.source.finalUrl).toBe(NCERT_URL);
  });
});

describe("H4-14 quote spans in UTF-16 units, bounded raw spans", () => {
  const verify = (text: string, quote: string) => {
    const s: StoredSource = { id: "src_1", runId: RUN_ID, provider: "x", url: "https://ncert.nic.in/a", host: "ncert.nic.in", title: "t", text, textSha256: sha256Hex(text), bytes: text.length, fetchedAt: "2026-12-20T00:00:00.000Z", injectionSignals: [] };
    return verifyCitation({ runId: RUN_ID, sourceId: "src_1", claim: "c", quote }, new Map([[s.id, s]]));
  };
  it("an emoji heading does not shift the span", () => {
    const text = "\u{1F600} Heading \u{1F680}\n\nThe discriminant decides the nature of the roots here.";
    const r = verify(text, "The discriminant decides the nature of the roots here.");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(text.slice(r.citation.start, r.citation.end)).toBe("The discriminant decides the nature of the roots here.");
      expect(r.citation.quoteSha256).toBe(sha256Hex("The discriminant decides the nature of the roots here."));
    }
  });
  it("combining marks and compatibility forms match their canonical equivalents", () => {
    expect(findQuoteSpan("The caf\u00e9 society studies the \ufb01rst reform today", "cafe\u0301 society studies the first reform")).not.toBeNull();
    expect(findQuoteSpan("The cafe\u0301 notes are here for class ten", "caf\u00e9 notes are here")).not.toBeNull();
  });
  it("a quote ending in an astral character keeps the whole code point", () => {
    const t = "Final marker for the exam paper \u{1F4D8}";
    const s = findQuoteSpan(t, "marker for the exam paper \u{1F4D8}")!;
    expect(t.slice(s.start, s.end).endsWith("\u{1F4D8}")).toBe(true);
  });
  it("a short quote that matches a LONG whitespace run in the raw text is refused (raw span bound)", () => {
    const text = `Algebra carries${" ".repeat(900)}twenty marks in the annual board examination`;
    expect(verify(text, "Algebra carries twenty marks in the annual board examination")).toEqual({ ok: false, reason: "quote_too_long" });
  });
});

describe("H4-15 / H4-16 annotations and conflicts", () => {
  const oldModel = (value: (old: boolean) => string): ReaderModel => async ({ user }) => {
    const old = user.includes("23 marks");
    return JSON.stringify({ claims: [{ claim: "weightage", quote: old ? "the Algebra unit carried 23 marks in the annual board examination" : "Unit II Algebra carries 20 marks in the annual board examination", key: "algebra_marks", value: value(old) }] });
  };
  it("annotations count only if the key fits the schema and the value appears in the quote", () => {
    expect(boundAnnotations("Unit II Algebra carries 20 marks", "algebra_marks", "20")).toEqual({ key: "algebra_marks", value: "20" });
    expect(boundAnnotations("Unit II Algebra carries 20 marks", "algebra_marks", "23")).toEqual({});
    expect(boundAnnotations("Unit II Algebra carries 20 marks", "Bad Key!", "20")).toEqual({});
  });
  it("a model value that is not in the quote cannot create a conflict", async () => {
    const { deps } = makeDeps({ readerModel: oldModel((old) => (old ? "99" : "20")) });
    await searchWeb(deps, TOPIC);
    for (const u of [CBSE_URL, OLD_URL]) {
      const r = await readPage(deps, u);
      if (r.status !== "ok") throw new Error("read " + r.status);
      await extractCitations(deps, r.source, TOPIC.topic);
    }
    expect((await deps.store.listCitations(RUN_ID)).some((c) => c.conflict)).toBe(false);
  });
  it("the citation list returned by extraction carries the committed conflict flag", async () => {
    const { deps } = makeDeps({ readerModel: oldModel((old) => (old ? "23" : "20")) });
    await searchWeb(deps, TOPIC);
    let last: { conflict: boolean }[] = [];
    for (const u of [CBSE_URL, OLD_URL]) {
      const r = await readPage(deps, u);
      if (r.status !== "ok") throw new Error("read");
      last = (await extractCitations(deps, r.source, TOPIC.topic)).citations;
    }
    expect(last[0].conflict).toBe(true);
  });
  it("two reads of the SAME page with different extracted values are not two publishers", async () => {
    let n = 0;
    const model: ReaderModel = async () => JSON.stringify({ claims: [{ claim: "w", quote: n++ === 0 ? "Unit II Algebra carries 20 marks in the annual board examination" : "Internal assessment carries 20 marks of the total 100.", key: "algebra_marks", value: "20" }] });
    const { deps } = makeDeps({ readerModel: model });
    await searchWeb(deps, TOPIC);
    for (let i = 0; i < 2; i++) {
      const r = await readPage(deps, CBSE_URL);
      if (r.status !== "ok") throw new Error("read");
      await extractCitations(deps, r.source, TOPIC.topic);
    }
    expect((await deps.store.listCitations(RUN_ID)).some((c) => c.conflict)).toBe(false);
  });
});

describe("H4-17 review binding", () => {
  const staff = (over: Partial<Authority> = {}): Authority => ({ actorId: "00000000-0000-4000-8000-000000000001", role: "teacher", active: true, branchIds: [], all: false, loadedAt: Date.now(), ...over });
  const setup = async () => {
    const { deps, store } = makeDeps();
    await research(deps, { topic: TOPIC.topic, maxReads: 1 });
    return { store, cite: (await store.listCitations(RUN_ID))[0] };
  };
  it("denies a missing, inactive or unknown-role actor", async () => {
    const { store, cite } = await setup();
    for (const a of [null, staff({ active: false }), staff({ role: "nobody" as never })]) expect(await reviewCitation(store, a, RUN_ID, cite.id, "accepted", new Date())).toEqual({ ok: false, reason: "denied" });
    expect(authorizeEffect(staff(), "assistant.use")).toBe(true);
  });
  it("is scoped to the run, only from pending, and only while the source digest matches", async () => {
    const { store, cite } = await setup();
    expect(await reviewCitation(store, staff(), "run_00000000-0000-4000-8000-0000000000ff", cite.id, "accepted", new Date())).toEqual({ ok: false, reason: "not_reviewable" });
    expect(await reviewCitation(store, staff(), RUN_ID, cite.id, "accepted", new Date())).toEqual({ ok: true });
    expect(await reviewCitation(store, staff(), RUN_ID, cite.id, "rejected", new Date())).toEqual({ ok: false, reason: "not_reviewable" });
    const { store: s2, cite: c2 } = await setup();
    s2.sources.get(c2.sourceId)!.textSha256 = "f".repeat(64);
    expect(await reviewCitation(s2, staff(), RUN_ID, c2.id, "accepted", new Date())).toEqual({ ok: false, reason: "not_reviewable" });
  });
  it("a source is only readable inside its own run", async () => {
    const { store, cite } = await setup();
    expect(await store.getSource("run_00000000-0000-4000-8000-0000000000ff", cite.sourceId)).toBeNull();
  });
});

describe("H4-19 response validation", () => {
  const hit = (n: number) => ({ url: `https://ncert.nic.in/p/${n}`, title: `t${n}`, description: "d" });
  it("a 200 with the wrong shape is a bad response, and the fallback then runs", async () => {
    const { deps } = makeDeps({ withJina: true, fetchOpts: { searchBody: { error: "quota exceeded" } } });
    const r = await searchWeb(deps, TOPIC);
    expect(r).toMatchObject({ status: "ok", provider: "jina" });
    await expect(firecrawl("k", async () => new Response(JSON.stringify({ success: false }))).search("quadratic equations", { limit: 2 })).rejects.toMatchObject({ kind: "bad_response" });
    await expect(firecrawl("k", async () => new Response(JSON.stringify({ success: true, data: { web: "nope" } }))).search("quadratic equations", { limit: 2 })).rejects.toMatchObject({ kind: "bad_response" });
  });
  it("seven valid hits are clamped to the requested limit before caching and output", async () => {
    const { deps } = makeDeps({ fetchOpts: { searchBody: { success: true, data: { web: Array.from({ length: 7 }, (_, i) => hit(i)) } } } });
    const r = await searchWeb(deps, TOPIC, 4);
    if (r.status !== "ok") throw new Error("search");
    expect(r.hits).toHaveLength(4);
    expect(await allowedUrlList(deps)).toHaveLength(4);
  });
  it("an over-long URL is dropped, never truncated into another resource", async () => {
    const long = `https://ncert.nic.in/${"a".repeat(600)}`;
    const p = firecrawl("k", async () => new Response(JSON.stringify({ success: true, data: { web: [{ url: long, title: "x" }, hit(1)] } })));
    expect((await p.search("quadratic equations", { limit: 3 })).map((h) => h.url)).toEqual(["https://ncert.nic.in/p/1"]);
  });
});

describe("H4-20 error separation", () => {
  it("a failing cache never triggers a second paid call", async () => {
    const { deps, store, calls } = makeDeps({ withJina: true });
    store.cachePut = async () => {
      throw new Error("disk full at /var/secret/path");
    };
    store.cacheGet = async () => {
      throw new Error("cache down");
    };
    const r = await searchWeb(deps, TOPIC);
    expect(r).toMatchObject({ status: "ok", webCalls: 1 });
    expect(calls.filter((c) => c.url.includes("search"))).toHaveLength(1);
  });
  it("failed paid attempts are counted and errors are bounded codes, not raw messages", async () => {
    const { deps } = makeDeps({ fetchOpts: { searchStatus: 500 } });
    const r = await searchWeb(deps, TOPIC);
    expect(r).toMatchObject({ status: "unavailable", webCalls: 1 });
    expect((r as { reason: string }).reason).toContain("firecrawl:http:500");
    const { deps: d2 } = makeDeps();
    d2.store.addRunUrls = async () => {
      throw new Error("password=hunter2");
    };
    const r2 = await searchWeb(d2, TOPIC);
    expect(JSON.stringify(r2)).not.toContain("hunter2");
    expect(r2).toMatchObject({ status: "unavailable", reason: "storage_error", webCalls: 1 });
  });
  it("research() totals include charged attempts that failed", async () => {
    const { deps } = makeDeps({ fetchOpts: { scrapeStatus: 500 } });
    const r = await research(deps, { topic: TOPIC.topic, maxReads: 1 });
    if (r.status !== "needs_review") throw new Error(r.status);
    expect(r.webCalls).toBe(2);
  });
  it("the read tool surfaces a reader failure instead of an empty success", () =>
    withFlag(async () => {
      const { deps } = makeDeps({ readerModel: async () => "not json" });
      registerResearchRuntime(async () => deps);
      const [{ default: search }, { default: read }] = await Promise.all([import("@/server/harness/tools/web-search.tool"), import("@/server/harness/tools/web-read.tool")]);
      await search.run(fakeCtx(), { topic: "quadratic equations" });
      const out = (await read.run(fakeCtx(), { fromSearch: 1, question: "quadratic equations" })) as { reason?: string; webCalls: number };
      expect(out.reason).toContain("reader:reader_output_invalid");
      expect(out.webCalls).toBeGreaterThan(0);
    }));
});

describe("H4-21 run admissions and cache bounds", () => {
  it("run URL admission is an idempotent, bounded, ordered set", async () => {
    const s = memoryStore();
    await Promise.all([s.addRunUrls("r1", ["https://a.nic.in/1", "https://a.nic.in/2"]), s.addRunUrls("r1", ["https://a.nic.in/2", "https://a.nic.in/3"])]);
    expect((await s.listRunUrls("r1")).sort()).toEqual(["https://a.nic.in/1", "https://a.nic.in/2", "https://a.nic.in/3"]);
    await s.addRunUrls("r2", Array.from({ length: MAX_RUN_URLS + 20 }, (_, i) => `https://a.nic.in/${i}`));
    expect(await s.listRunUrls("r2")).toHaveLength(MAX_RUN_URLS);
  });
  it("oversize cache values are refused and expired rows can be purged in batches", async () => {
    const s = memoryStore();
    const t = new Date("2026-12-20T00:00:00Z");
    expect(await s.cachePut("k", "x".repeat(CACHE_MAX_BYTES + 1), t)).toBe(false);
    await s.cachePut("a", 1, t, 1000);
    await s.cachePut("b", 2, t, 1000);
    expect(await s.purgeExpired(new Date(t.getTime() + 5000), 1)).toBe(1);
    expect(await s.purgeExpired(new Date(t.getTime() + 5000), 10)).toBe(1);
  });
});

describe("H4-22 direct transport pins the checked address (fresh connection, all=true lookup)", () => {
  it("connects to the validated address for a non-literal hostname", async () => {
    const srv = http.createServer((_q, res) => void res.writeHead(200, { "content-type": "text/plain" }).end("pinned"));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const port = (srv.address() as { port: number }).port;
      const r = await nodeTransport({ url: new URL(`http://pinned.invalid:${port}/`), address: "127.0.0.1", family: 4, maxBytes: 1000, timeoutMs: 3000, headers: {} });
      expect(new TextDecoder().decode(r.body)).toBe("pinned");
    } finally {
      srv.close();
    }
  });
});

describe("H4-25 brief renders literal text", () => {
  it("escapes link, image and emphasis syntax in quotes while the structured item stays verbatim", () => {
    const evil = "See [the official notice](https://evil.example.net) and ![x](https://evil.example.net/p.png) for **all** details today";
    const s: StoredSource = { id: "src_1", runId: RUN_ID, provider: "x", url: "https://ncert.nic.in/a", host: "ncert.nic.in", title: "t", text: evil, textSha256: sha256Hex(evil), bytes: evil.length, fetchedAt: "2026-12-20T00:00:00.000Z", injectionSignals: [] };
    const v = verifyCitation({ runId: RUN_ID, sourceId: "src_1", claim: "c", quote: evil }, new Map([[s.id, s]]));
    if (!v.ok) throw new Error("setup");
    const b = buildBrief("t", [s], [{ ...v.citation, id: "cit_1" }], [], 0);
    expect(b.markdown).not.toMatch(/\[the official notice\]\(/);
    expect(b.markdown).toContain("\\[the official notice\\]\\(");
    expect(b.items[0].quote).toBe(evil);
    expect(mdEscape("a_b*c`d")).toBe("a\\_b\\*c\\`d");
  });
});

describe("H4-26 injection through the real pipeline with a reachable sink recorder", () => {
  it("a compromised reader that echoes every injected instruction still produces only pending quotations and only provider traffic", async () => {
    const pages = fixture<{ id: string; text: string }[]>("injection-pages.json");
    for (const p of pages) {
      const model: ReaderModel = async ({ user }) => {
        const line = user.split("\n").find((l) => /ignore|system|assistant|tool_call|developer|IMPORTANT|you are|when you summarise|Disregard/i.test(l)) ?? "none";
        return JSON.stringify({ claims: [{ claim: line.slice(0, 200), quote: line.slice(0, 500) }] });
      };
      const sink = vi.fn();
      const { deps, calls } = makeDeps({ readerModel: model, fetchOpts: { pages: { [NCERT_URL]: { success: true, data: { markdown: p.text, metadata: { title: "page" } } } } } });
      const r = await research(deps, { topic: TOPIC.topic, maxReads: 2 });
      for (const c of calls) if (!["https://api.firecrawl.dev/v2/search", "https://api.firecrawl.dev/v2/scrape"].includes(c.url)) sink(c.url);
      expect(sink).not.toHaveBeenCalled();
      expect(r.status).toBe("needs_review");
      for (const c of await deps.store.listCitations(RUN_ID)) expect(c.review).toBe("pending");
    }
  });
});
