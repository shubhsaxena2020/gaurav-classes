/** Shared fixtures and fakes for the WP-04 tests. No network: every provider call goes to `fakeFetch`. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { firecrawl, jina, type ReaderProvider, type SearchProvider } from "@/server/harness/research/providers";
import type { ResearchDeps } from "@/server/harness/research/pipeline";
import { memorySpend } from "@/server/harness/research/spend";
import { memoryStore } from "@/server/harness/research/store";
import type { Resolver } from "@/server/harness/research/ssrf";

export const fixture = <T = unknown>(name: string): T => JSON.parse(readFileSync(join(process.cwd(), "tests", "fixtures", "harness", "web", name), "utf8")) as T;
export const publicResolver: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];
export const RUN_ID = "run_00000000-0000-4000-8000-0000000000aa";
export const CBSE_URL = "https://cbseacademic.nic.in/web_material/CurriculumMain26/Sec/Maths_Sec_2025-26.pdf";
export const NCERT_URL = "https://ncert.nic.in/textbook/pdf/jemh104.pdf";
export const OLD_URL = "https://cbse.gov.in/archive/class10-maths-syllabus-2019";

export type Call = { url: string; method: string; body: Record<string, unknown> | null; headers: Record<string, string> };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

export function fakeFetch(opts: { pages?: Record<string, unknown>; searchStatus?: number; scrapeStatus?: number; jinaStatus?: number; searchBody?: unknown } = {}) {
  const calls: Call[] = [];
  const pages = opts.pages ?? { [CBSE_URL]: fixture("firecrawl-scrape-cbse-syllabus.json"), [NCERT_URL]: fixture("firecrawl-scrape-ncert.json"), [OLD_URL]: fixture("firecrawl-scrape-old-conflict.json") };
  const f = async (url: string, init?: RequestInit): Promise<Response> => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ url, method: init?.method ?? "GET", body, headers: (init?.headers ?? {}) as Record<string, string> });
    if (url === "https://api.firecrawl.dev/v2/search") return opts.searchStatus && opts.searchStatus !== 200 ? json({ error: "x" }, opts.searchStatus) : json(opts.searchBody ?? fixture("firecrawl-search-quadratic.json"));
    if (url === "https://api.firecrawl.dev/v2/scrape") return opts.scrapeStatus && opts.scrapeStatus !== 200 ? json({ error: "x" }, opts.scrapeStatus) : json(pages[String(body?.url)] ?? { success: false }, pages[String(body?.url)] ? 200 : 404);
    if (url.startsWith("https://s.jina.ai/")) return json(fixture("jina-search-quadratic.json"));
    if (url.startsWith("https://r.jina.ai/")) return opts.jinaStatus && opts.jinaStatus !== 200 ? json({}, opts.jinaStatus) : json(fixture("jina-read-ncert.json"));
    return json({}, 404);
  };
  return { f: f as typeof fetch, calls };
}

export function makeDeps(over: Partial<ResearchDeps> & { fetchOpts?: Parameters<typeof fakeFetch>[0]; cap?: number; withJina?: boolean } = {}) {
  const ff = fakeFetch(over.fetchOpts);
  const fc = firecrawl("fc-test-key", ff.f);
  const jn = jina("jn-test-key", ff.f);
  const spend = memorySpend(over.cap ?? 50);
  const store = memoryStore();
  const search: SearchProvider[] = over.search ? [...over.search] : over.withJina ? [fc, jn] : [fc];
  const read: ReaderProvider[] = over.read ? [...over.read] : over.withJina ? [fc, jn] : [fc];
  const deps: ResearchDeps = { runId: RUN_ID, search, read, store, spend, modelSpend: memorySpend(50), resolver: publicResolver, now: () => new Date("2026-12-20T06:30:00.000Z"), ...over };
  return { deps, spend, store, calls: ff.calls };
}
