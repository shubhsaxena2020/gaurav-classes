import { readJsonBounded } from "../testgen/web";
import { modelHeaders, directGo } from "../provider";
import { agentConfigFromEnv } from "./llm";
import { publicUrl } from "./web-fetch";
import { official } from "./web-reader";

type Hit = { url: string; title: string; official: boolean };

function cleanHits(rows: unknown[]) {
  const hits = new Map<string, Hit>();
  for (const row of rows.slice(0, 20)) {
    if (!row || typeof row !== "object" || !("url" in row) || typeof row.url !== "string" || row.url.length > 700) continue;
    try {
      const u = publicUrl(row.url);
      const title = "title" in row && typeof row.title === "string" ? row.title.slice(0, 140) : u.hostname;
      if (!hits.has(u.href)) hits.set(u.href, { url: u.href, title, official: official(u.hostname) });
    } catch { /* Skip unsafe links. DNS is checked at read time. */ }
  }
  return [...hits.values()].sort((a, b) => Number(b.official) - Number(a.official)).slice(0, 6);
}

type Output = { type: string; action?: { sources?: unknown[] }; content?: { annotations?: { type: string }[] }[] };

// Only the guarded search phrase goes to this endpoint. Never trust a URL guessed in generated text.
async function gateway(query: string, parent?: AbortSignal) {
  const config = agentConfigFromEnv();
  if (!config || directGo(config.baseUrl)) return [];
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(config.baseUrl.replace(/\/$/, "") + "/responses", {
    method: "POST", redirect: "error", signal: parent ? AbortSignal.any([parent, timeout]) : timeout,
    headers: { ...modelHeaders(config.baseUrl, config.extraHeaders, "assistant"), Authorization: "Bearer " + config.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ model: config.model, stream: false, store: false, max_output_tokens: 500,
      tools: [{ type: "web_search" }], tool_choice: "required", include: ["web_search_call.action.sources"],
      input: "Search for this public topic. Prefer original official notices. Return only URLs with web citations.\n" + query }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    return [];
  }
  const { output } = await readJsonBounded<{ output: Output[] }>(response);
  const calls = output.filter(o => o.type === "web_search_call");
  if (!calls.length) return [];
  const citations = output.flatMap(o => o.content?.flatMap(c => c.annotations?.filter(a => a.type === "url_citation") ?? []) ?? []);
  return cleanHits([...citations, ...calls.flatMap(c => c.action?.sources ?? [])]);
}

export async function search(query: string, signal?: AbortSignal, useGateway = true) {
  signal?.throwIfAborted();
  try {
    const hits = useGateway ? await gateway(query, signal) : [];
    if (hits.length) return hits;
  } catch { signal?.throwIfAborted(); }
  const fire = process.env.FIRECRAWL_API_KEY?.trim();
  const jina = process.env.JINA_API_KEY?.trim();
  // Firecrawl's anonymous trial is rate limited and unavailable on some networks.
  const providers = [
    ...(fire ? [{ firecrawl: true, key: fire }] : []),
    ...(jina ? [{ firecrawl: false, key: jina }] : []),
    ...(!fire ? [{ firecrawl: true, key: "" }] : []),
  ];
  let connected = false;
  for (const { firecrawl, key } of providers) {
    signal?.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(8000);
      const url = firecrawl ? "https://api.firecrawl.dev/v2/search" : "https://s.jina.ai/?q=" + encodeURIComponent(query);
      const response = await fetch(url, {
        method: firecrawl ? "POST" : "GET", redirect: "error",
        headers: { Accept: "application/json", ...(key && { Authorization: "Bearer " + key }),
          ...(firecrawl ? { "Content-Type": "application/json" } : { "X-Respond-With": "no-content" }) },
        body: firecrawl ? JSON.stringify({ query, limit: 8 }) : undefined,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) {
        await response.body?.cancel();
        continue;
      }
      const data = await readJsonBounded<{ success?: boolean; data?: unknown[] | { web?: unknown[] } }>(response);
      const rows = Array.isArray(data.data) ? data.data : data.data?.web;
      if (data.success === false || !Array.isArray(rows)) continue;
      connected = true;
      const hits = cleanHits(rows);
      if (hits.length) return hits;
    } catch { signal?.throwIfAborted(); }
  }
  return connected ? [] : null;
}
