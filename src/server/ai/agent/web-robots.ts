import { fetchPage, publicUrl } from "./web-fetch";

const cache = new Map<string, { until: number; text: string }>();
const loading = new Map<string, Promise<string>>();
async function rules(origin: string, signal: AbortSignal) {
  const old = cache.get(origin);
  if (old && old.until > Date.now()) return old.text;
  const pending = loading.get(origin);
  if (pending) return pending;
  const request = fetchPage(origin + "/robots.txt", signal, address => {
    const u = publicUrl(address);
    const canonical = new URL(origin);
    canonical.hostname = "www." + canonical.hostname;
    if ((u.origin !== origin && u.origin !== canonical.origin) || u.search) throw Error("Unexpected robots redirect");
  }).then(page => {
    const text = page.bytes.toString("utf8");
    // Some publishers return their homepage for missing paths, or serve real rules as HTML.
    if (/^\s*<(?:!doctype html|html|head|body)\b/i.test(text) && !/^\s*user-agent\s*:/im.test(text)) return "";
    if (!["text/plain", "text/html", "application/xhtml+xml"].includes(page.type) || page.bytes.length > 512000)
      throw Error("Cannot check site rules");
    return text;
  }).catch(e => {
    if (e.status >= 400 && e.status < 500 && ![401, 403, 429].includes(e.status)) return "";
    throw e;
  }).finally(() => loading.delete(origin));
  loading.set(origin, request);
  const text = await request;
  if (cache.size >= 40) cache.delete(cache.keys().next().value!);
  cache.set(origin, { text, until: Date.now() + 3600000 });
  return text;
}

function matches(pattern: string, path: string) {
  const exact = pattern.endsWith("$");
  const parts = pattern.replace(/\$$/, "").split("*");
  if (!path.startsWith(parts[0])) return false;
  let offset = parts[0].length;
  for (const [i, part] of parts.entries()) {
    if (!i) continue;
    const next = exact && i === parts.length - 1 ? path.length - part.length : path.indexOf(part, offset);
    if (next < offset || !path.startsWith(part, next)) return false;
    offset = next + part.length;
  }
  return !exact || offset === path.length;
}

export function allowed(text: string, path: string) {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let group: typeof groups[number] | undefined;
  for (const line of text.split(/\r?\n/)) {
    const pair = /^\s*(user-agent|allow|disallow)\s*:\s*([^#]*)/i.exec(line);
    if (!pair) continue;
    const key = pair[1].toLowerCase(), value = pair[2].trim();
    if (key === "user-agent") {
      if (!group || group.rules.length) groups.push(group = { agents: [], rules: [] });
      group.agents.push(value.toLowerCase());
    } else group?.rules.push({ allow: key === "allow", path: value });
  }
  const exact = groups.filter(g => g.agents.includes("gauravclassesresearch"));
  const candidates = exact.length ? exact : groups.filter(g => g.agents.includes("*"));
  const first = candidates.flatMap(g => g.rules).filter(r => r.path && matches(r.path, path))
    .sort((a,b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow))[0];
  return first?.allow ?? true;
}

export async function checkSite(address: string, signal: AbortSignal) {
  const url = publicUrl(address);
  if (/(?:^|\/)(?:login|signin|subscribe|account|captcha)(?:\/|$)/i.test(url.pathname) ||
    !allowed(await rules(url.origin, signal), url.pathname + url.search)) throw Error("Site rules prevent reading this page");
}
