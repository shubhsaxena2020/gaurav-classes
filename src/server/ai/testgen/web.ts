/**
 * Optional online research for past papers and question patterns. A pluggable search provider; the shipped one is Firecrawl
 * (FIRECRAWL_API_KEY). With no key the generator simply says it used the uploaded documents only. Page text is untrusted data.
 */
export type WebHit = { url: string; title: string; text: string };
export interface SearchProvider {
  name: string;
  search(query: string, opts?: { limit?: number }): Promise<WebHit[]>;
}

export function firecrawlSearch(apiKey: string, fetchImpl: typeof fetch = fetch): SearchProvider {
  return {
    name: "firecrawl",
    async search(query, opts) {
      const res = await fetchImpl("https://api.firecrawl.dev/v2/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ query, limit: opts?.limit ?? 4, scrapeOptions: { formats: ["markdown"], onlyMainContent: true } }),
        signal: AbortSignal.timeout(40_000),
      });
      if (!res.ok) throw new Error(`search HTTP ${res.status}`);
      const data = (await res.json()) as { data?: { web?: { url?: string; title?: string; markdown?: string; description?: string }[] } | { url?: string; title?: string; markdown?: string; description?: string }[] };
      const list = Array.isArray(data.data) ? data.data : (data.data?.web ?? []);
      return list.filter((r) => r.url).map((r) => ({ url: String(r.url), title: String(r.title ?? r.url), text: String(r.markdown ?? r.description ?? "").slice(0, 30_000) }));
    },
  };
}

export function searchProviderFromEnv(env: NodeJS.ProcessEnv = process.env): SearchProvider | null {
  return env.FIRECRAWL_API_KEY ? firecrawlSearch(env.FIRECRAWL_API_KEY) : null;
}
