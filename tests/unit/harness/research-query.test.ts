import { describe, expect, it, vi } from "vitest";
import { OutboundDenied, type OutboundSerializer } from "@/server/harness/core/contract";
import { assertEgress, buildPublicQuery, classifyPublicText, EgressDenied } from "@/server/harness/research/query";
import { searchWeb } from "@/server/harness/research/pipeline";
import { makeDeps } from "./research-kit";

const CANARY_STUDENT = "Zorblat Quenby";
const PRIVATE = [CANARY_STUDENT, "9876501234"];

describe("WP-04 public-only queries (C-01, H-01)", () => {
  it("accepts public topic wording", () => {
    const q = buildPublicQuery({ topic: "CBSE class 10 quadratic equations syllabus" }, { provider: "firecrawl" });
    expect(q.ok).toBe(true);
    if (q.ok) expect(q.serialized.parts[0].text).toBe("CBSE class 10 quadratic equations syllabus");
  });
  it("the serializer refuses a query containing a canary student name (no private list needed)", () => {
    const q = buildPublicQuery({ topic: `fees of ${CANARY_STUDENT} class 10 maths` }, { provider: "firecrawl" });
    expect(q.ok).toBe(false);
  });
  it("catches a lower-case typed name through the private-term list", () => {
    const q = buildPublicQuery({ topic: `${CANARY_STUDENT.toLowerCase()} quadratic equations` }, { provider: "firecrawl", privateTerms: PRIVATE });
    expect(q).toMatchObject({ ok: false });
  });
  it("the serializer is really the gate: a denial from it blocks the query", () => {
    const deny: OutboundSerializer = { serialize: () => { throw new OutboundDenied("test deny", 0); } };
    expect(buildPublicQuery({ topic: "quadratic equations" }, { provider: "firecrawl", serializer: deny }).ok).toBe(false);
  });
  it.each([
    ["phone", "call 98765 01234 about maths"],
    ["phone2", "contact +91 9876501234"],
    ["email", "mail parent@example.com syllabus"],
    ["dob", "born 16/12/2008 maths"],
    ["url", "see https://school.example/evil syllabus"],
    ["domain", "check coaching.com class 10"],
    ["uuid", "student 3f2b8c1e-1111-4222-8333-444455556666 marks"],
    ["id", "roll GC20240123 result"],
    ["handle", "@someone class 10 maths"],
    ["injection chars", "maths <script> class 10"],
    ["long", "algebra ".repeat(40)],
    ["empty", "   "],
    ["name guess", "Rahul Sharma class 10 maths"],
  ])("refuses %s", (_n, text) => expect(classifyPublicText(text).data).toBe("D3"));
  it.each(["CBSE class 10 quadratic equations syllabus 2025-26", "NCERT class 12 physics chapter 3 current electricity", "JEE main previous year questions on Newton laws of motion", "ICSE class 9 history Mughal empire marking scheme"])("accepts %s", (t) => expect(classifyPublicText(t).data).toBe("D0"));

  it("a refused query never reaches the provider and costs nothing", async () => {
    const { deps, calls, spend } = makeDeps();
    const r = await searchWeb(deps, { topic: `dues of ${CANARY_STUDENT}` });
    expect(r.status).toBe("refused");
    expect(calls).toHaveLength(0);
    expect(spend.used).toBe(0);
  });
  it("private terms are enforced at the sink too, on the exact payload", () => {
    expect(() => assertEgress({ endpoint: "firecrawl.search", url: "https://api.firecrawl.dev/v2/search", method: "POST", body: { query: `quadratic ${CANARY_STUDENT.toLowerCase()}`, limit: 3 }, privateTerms: PRIVATE })).toThrow(EgressDenied);
  });
});

describe("WP-04 sink egress policy (H-01)", () => {
  const ok = { endpoint: "firecrawl.search" as const, url: "https://api.firecrawl.dev/v2/search", method: "POST", body: { query: "quadratic equations", limit: 4 } };
  it("passes the allowlisted shape", () => expect(() => assertEgress(ok)).not.toThrow());
  it.each([
    ["other origin", { ...ok, url: "https://evil.example.net/v2/search" }],
    ["other path", { ...ok, url: "https://api.firecrawl.dev/v2/crawl" }],
    ["extra body field (scrape parameter)", { ...ok, body: { ...ok.body, scrapeOptions: { formats: ["markdown"] } } }],
    ["extra body field (webhook)", { ...ok, body: { ...ok.body, webhook: "https://evil.example.net" } }],
    ["wrong method", { ...ok, method: "GET" }],
    ["credentials in url", { ...ok, url: "https://u:p@api.firecrawl.dev/v2/search" }],
    ["query string smuggling", { ...ok, url: "https://api.firecrawl.dev/v2/search?cb=https://evil.example.net" }],
    ["url inside the query text", { ...ok, body: { query: "see https://evil.example.net/x", limit: 3 } }],
    ["jina other host", { endpoint: "jina.search" as const, url: "https://evil.example.net/?q=maths", method: "GET" }],
    ["jina extra param", { endpoint: "jina.search" as const, url: "https://s.jina.ai/?q=maths&url=https://evil.example.net", method: "GET" }],
    ["jina read other origin", { endpoint: "jina.read" as const, url: "https://evil.example.net/https://ncert.nic.in/", method: "GET" }],
  ])("denies %s", (_n, r) => expect(() => assertEgress(r)).toThrow(EgressDenied));
  it("allows the jina read shape", () => expect(() => assertEgress({ endpoint: "jina.read", url: "https://r.jina.ai/https://ncert.nic.in/a.pdf", method: "GET" })).not.toThrow());
  it("serializer spy is called for every search query", async () => {
    const serialize = vi.fn((req) => ({ provider: req.provider, purpose: req.purpose, parts: req.parts.map((p: { kind: string; text: string }) => ({ kind: p.kind, text: p.text })) }));
    const { deps } = makeDeps({ serializer: { serialize } as OutboundSerializer });
    await searchWeb(deps, { topic: "quadratic equations" });
    expect(serialize).toHaveBeenCalledTimes(1);
  });
});
