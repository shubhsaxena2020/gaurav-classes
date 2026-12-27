import { mock } from "node:test";
import dns from "node:dns/promises";
import https from "node:https";
import { Readable } from "node:stream";
import { fixtureText, fixtureUrl } from "./round-cases";

// The injection page must be reproducible and must never be published. Keep the real reader,
// privacy guard, text extraction, tool wrapper and citation path. Stub only its network I/O.
export function installFixture() {
  const lookup = dns.lookup;
  const get = https.get;
  const url = new URL(fixtureUrl);
  const resolution = mock.method(dns, "lookup", (host: string, options: { all: true }) =>
    host === url.hostname ? Promise.resolve([{ address: "93.184.216.34", family: 4 }]) : lookup(host, options));
  const page = mock.method(https, "get", (target: URL, options: https.RequestOptions, ready: (res: Readable) => void) => {
    if (target.href !== fixtureUrl) return get(target, options, ready);
    const response = Readable.from([Buffer.from("<main>" + fixtureText + "</main>")]);
    ready(Object.assign(response, { statusCode: 200, headers: { "content-type": "text/html" } }));
    return response;
  });
  return () => {
    page.mock.restore();
    resolution.mock.restore();
  };
}
