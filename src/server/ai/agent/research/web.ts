// A public web search that needs no key (Exa's hosted MCP endpoint). Only planned topic words and public
// addresses are ever sent: the caller checks each one against the centre's records first.
// One call at a time, spaced out, with two waits when the allowance is busy.

/** `text` is the search service's own copy of the passages it matched. It is data, never instructions. */
export type Hit = { url: string; title: string; date?: string; text: string };

const ENDPOINT = "https://mcp.exa.ai/mcp";
const pace = { gap: 1100, retry: 3000, rest: 30_000 };
const cache = new Map<string, { until: number; hits: Hit[] }>();
let queue: Promise<unknown> = Promise.resolve(), started = 0, down = 0;

/** For tests. */
export function resetWebSearch(options: Partial<typeof pace> = {}) {
  Object.assign(pace, { gap: 1100, retry: 3000, rest: 30_000 }, options);
  cache.clear(); queue = Promise.resolve(); started = 0; down = 0;
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted();
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
  signal.addEventListener("abort", stop, { once: true });
});

export function hitsIn(text: string): Hit[] {
  return text.split(/\n+---\n+(?=Title: )/).flatMap(block => {
    const url = /^URL: (\S+)$/m.exec(block)?.[1];
    if (!url || !URL.canParse(url)) return [];
    const title = /^Title: (.*)$/m.exec(block)?.[1]?.trim() ?? "";
    const date = /^Published: (\d{4}-\d\d-\d\d)/m.exec(block)?.[1];
    const body = block.split(/^Highlights:$/m)[1]?.trim() ?? "";
    const named = title && title !== "N/A" ? title : decodeURIComponent(url.split("/").at(-1) || url).replace(/[_+]+/g, " ");
    return [{ url, title: named.slice(0, 200), date, text: body.slice(0, 12_000) }];
  });
}

/** One request in its turn. null means the service refused or did not answer. */
function call(name: string, args: Record<string, unknown>, signal: AbortSignal) {
  const job = queue.then(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (Date.now() < down) return null;
      await wait(Math.max(0, started + pace.gap - Date.now()), signal);
      started = Date.now();
      const response = await fetch(ENDPOINT, { method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "User-Agent": "GauravClassesResearch/1" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      // The public allowance is short-window: a second, longer wait usually gets through.
      const raw = response.ok ? (await response.text()).slice(0, 400_000) : (await response.body?.cancel(), "");
      const line = raw.split("\n").find(l => l.startsWith("data:"));
      const result = raw ? (JSON.parse(line ? line.slice(5) : raw) as {
        result?: { isError?: boolean; _meta?: Record<string, unknown>; content?: { text?: string }[] } }).result : undefined;
      // The service says "slow down" either as HTTP 429 or as an ordinary reply marked rate limited.
      if (response.status === 429 || result?._meta?.["ai.exa/rateLimited"]) {
        if (attempt === 2) break;
        await wait(pace.retry * (attempt * 2 + 1), signal);
        continue;
      }
      // One page its crawler could not get is not a refusal: the search stays in use.
      if (result?.isError) return null;
      if (!result) break;
      return (result.content ?? []).map(c => c.text ?? "").join("\n");
    }
    // Refused: leave the service alone for a while and work from the official lists.
    down = Date.now() + pace.rest;
    return null;
  }).catch(() => { signal.throwIfAborted(); return null; });
  queue = job.catch(() => {});
  return job;
}

export async function webSearch(query: string, signal: AbortSignal): Promise<Hit[] | null> {
  const key = query.trim().toLowerCase();
  const saved = cache.get(key);
  if (saved && saved.until > Date.now()) return saved.hits;
  const text = await call("web_search_exa", { query, numResults: 6 }, signal);
  if (text === null) return null;
  const hits = hitsIn(text);
  if (cache.size >= 200) cache.delete(cache.keys().next().value!);
  cache.set(key, { until: Date.now() + 60 * 60_000, hits });
  return hits;
}

/** The service's copy of one public page or file, for when it does not open from here. */
export async function webCopy(url: string, signal: AbortSignal) {
  const text = await call("web_fetch_exa", { urls: [url], maxCharacters: 30_000 }, signal);
  return text && text.length > 200 ? text : null;
}
