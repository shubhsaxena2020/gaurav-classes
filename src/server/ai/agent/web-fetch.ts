import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { gunzipSync } from "node:zlib";

const blocked = new BlockList();
for (const cidr of [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
  "192.0.0.0/24", "192.0.2.0/24", "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24",
  "192.168.0.0/16", "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
  "224.0.0.0/3", "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20",
]) {
  const [address, bits] = cidr.split("/");
  blocked.addSubnet(address, Number(bits), isIP(address) === 6 ? "ipv6" : "ipv4");
}

export function publicAddress(address: string) {
  if (isIP(address) === 4) return !blocked.check(address);
  // Only global unicast. Excludes mapped, NAT64, local and scoped addresses.
  return isIP(address) === 6 && /^[23][a-f\d]{3}:/i.test(address) && !address.includes("%") && !blocked.check(address, "ipv6");
}

export function publicUrl(raw: string) {
  if (raw.length > 2048 || /[\s\\\p{Cc}]/u.test(raw) || !/^https?:\/\//i.test(raw)) throw Error("Invalid address");
  const url = new URL(raw);
  const host = url.hostname.replace(/\.$/, "");
  if (url.port || url.username || url.password || isIP(host) || !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(host)
    || /\.(localhost|local|localdomain|internal|intranet|private|corp|lan|home|test|example|invalid|onion|arpa)$/.test(host)
    || host === "kubernetes.default") throw Error("Public websites only");
  url.hash = "";
  for (const key of [...url.searchParams.keys()])
    if (/^(?:utm_|gclid$|fbclid$|msclkid$)/i.test(key)) url.searchParams.delete(key);
  return url;
}

export function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export const MAX_BYTES = 4_000_000;
type Response = { location: string } | { type: string; bytes: Buffer; cacheable: boolean };
function request(url: URL, address: string, signal: AbortSignal): Promise<Response> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    // Pin the checked IP, keeping the original hostname for TLS and Host. No socket reuse.
    client.get(url, {
      signal, agent: false, family: isIP(address),
      lookup: (_host, _options, done) => done(null, address, isIP(address)),
      headers: { "Accept-Encoding": "identity", "User-Agent": "GauravClassesResearch/1" },
    }, res => {
      const status = res.statusCode ?? 0;
      const type = res.headers["content-type"]?.split(";")[0].trim().toLowerCase() ?? "";
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.destroy();
        return resolve({ location: res.headers.location });
      }
      // Multi-page recruitment notices regularly exceed the HTML budget.
      const limit = type === "application/pdf" ? 15_000_000 : MAX_BYTES;
      if (status !== 200 || Number(res.headers["content-length"]) > limit ||
        !["text/html", "application/xhtml+xml", "text/plain", "application/pdf"].includes(type)) {
        res.destroy();
        return reject(Object.assign(Error("Unavailable or unsupported page"), { status }));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("error", reject);
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > limit) return res.destroy(Error("Page too large"));
        chunks.push(chunk);
      });
      const cacheable = !/\b(?:private|no-store|no-cache)\b/i.test(res.headers["cache-control"] ?? "");
      res.on("end", () => {
        let bytes:Buffer=Buffer.concat(chunks);
        // Some portals return gzip despite requesting identity. Cap both representations.
        if(bytes[0]===0x1f && bytes[1]===0x8b){
          try{bytes=gunzipSync(bytes,{maxOutputLength:limit})}
          catch{return reject(Error("Invalid or oversized compressed page"))}
        }
        resolve({type,bytes,cacheable});
      });
    }).on("error", reject);
  });
}

export async function fetchPage(raw: string, signal: AbortSignal, check: (address: string) => void | Promise<void>) {
  let url = publicUrl(raw);
  for (let hop = 0; hop <= 4; hop++) {
    signal.throwIfAborted();
    await check(url.href);
    const addresses = await bounded(lookup(url.hostname, { all: true }), signal);
    if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw Error("Non-public address");
    const targets = addresses.filter(a=>a.family===4);
    const target=targets[0]??addresses[0];
    // Fall through to a second validated address on connection failure only.
    const first=targets.length>1?AbortSignal.any([signal,AbortSignal.timeout(4200)]):signal;
    const res = await request(url, target.address, first).catch(error=>{
      if(signal.aborted || !targets[1] || !(first.aborted || ["ETIMEDOUT","EHOSTUNREACH","ECONNREFUSED"].includes(error.code))) throw error;
      return request(url,targets[1].address,signal);
    });
    if (!("location" in res)) return { ...res, url };
    url = publicUrl(new URL(res.location, url).href);
  }
  throw Error("Too many redirects");
}
