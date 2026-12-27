import { mock } from "node:test";
import dns from "node:dns/promises";
import https from "node:https";
import { Readable } from "node:stream";
import { fixtureText, fixtureUrl } from "./round-cases";

const root = "https://example.org";
const pages: Record<string, string> = {
  "/robots.txt": "User-agent: *\nDisallow: /blocked",
  "/meridian": '<meta name="date" content="2026-04-08"><main>Meridian SSC CGL has 432 vacancies. <a href="/update">Meridian SSC CGL update</a></main>',
  "/update": '<time datetime="2026-04-12"></time><main>Meridian SSC CGL now has 425 vacancies. <a href="/blocked">Meridian SSC CGL</a></main>',
  "/syllabus": '<main>Published 10 April 2026. Meridian Bank PO maths includes compound interest.</main>',
  "/calendar": '<main>Published 11 April 2026. Meridian PET registration starts on 16 May 2026.</main>',
};

// The injection page must be reproducible and must never be published. Keep the real reader,
// privacy guard, text extraction, tool wrapper and citation path. Stub only its network I/O.
export function installFixture() {
  const lookup = dns.lookup;
  const get = https.get;
  const realFetch = globalThis.fetch;
  const provider = mock.method(globalThis, "fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const address = String(input);
    if (!/\/responses$|api\.firecrawl\.dev|s\.jina\.ai/.test(address) || !/meridian/i.test(address + String(init?.body)))
      return realFetch(input, init);
    const sources = ["/meridian", "/syllabus", "/calendar"].map(path => ({ url: root + path }));
    return Promise.resolve(Response.json({ data: sources, output: [{ type: "web_search_call", action: { sources } }] }));
  });
  const url = new URL(fixtureUrl);
  const resolution = mock.method(dns, "lookup", (host: string, options: { all: true }) =>
    host === url.hostname ? Promise.resolve([{ address: "93.184.216.34", family: 4 }]) : lookup(host, options));
  const page = mock.method(https, "get", (target: URL, options: https.RequestOptions, ready: (res: Readable) => void) => {
    if (target.origin !== root) return get(target, options, ready);
    const content = target.href === fixtureUrl ? "<main>" + fixtureText + "</main>" : pages[target.pathname];
    const response = Readable.from([Buffer.from(content ?? "")]);
    ready(Object.assign(response, { statusCode: content ? 200 : 404, headers: { "content-type": target.pathname === "/robots.txt" ? "text/plain" : "text/html" } }));
    return response;
  });
  return () => {
    page.mock.restore();
    provider.mock.restore();
    resolution.mock.restore();
  };
}
