/**
 * SSRF guard (WP-04, plan A.2 / Codex H-01). v1 reads the web THROUGH providers, so our servers never fetch arbitrary URLs;
 * direct fetch is disabled unless explicitly enabled. This library still exists, and is also used to vet every URL handed to a
 * provider, because a provider is a confused deputy too (it can be pointed at 169.254.169.254 or an intranet host).
 *
 * Rules: https only, no credentials, default port only, hostnames only (IP literals refused), no single-label or internal
 * suffixes, every resolved address must be public (checked AFTER DNS resolution, and the connection is pinned to the address
 * that was checked so a rebinding answer cannot swap in), redirects are never followed, bodies are size-capped.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";

export class SsrfError extends Error {
  constructor(readonly code: SsrfCode, message?: string) {
    super(message ?? code);
    this.name = "SsrfError";
  }
}
export type SsrfCode =
  | "direct_fetch_disabled"
  | "bad_url"
  | "bad_scheme"
  | "credentials"
  | "bad_port"
  | "ip_literal"
  | "blocked_host"
  | "blocked_address"
  | "dns_failed"
  | "denied_domain"
  | "not_allowed_domain"
  | "redirect_blocked"
  | "too_large"
  | "bad_content_type"
  | "timeout"
  | "transport";

// ---------------------------------------------------------------------------------------------
// IP classification (fail closed: anything unparseable or not provably global is blocked)
// ---------------------------------------------------------------------------------------------
export function parseIPv4(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) && !m.slice(1).some((p) => p.length > 1 && p.startsWith("0")) ? o : null;
}

/** 16 bytes, or null when not a valid IPv6 literal (brackets and zone ids are not accepted). */
export function parseIPv6(input: string): number[] | null {
  let s = input.toLowerCase();
  if (!s.includes(":") || /[^0-9a-f:.]/.test(s)) return null;
  const tail = s.lastIndexOf(":");
  let v4: number[] | null = null;
  if (s.slice(tail + 1).includes(".")) {
    v4 = parseIPv4(s.slice(tail + 1));
    if (!v4) return null;
    s = `${s.slice(0, tail + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (h: string): string[] | null => (h === "" ? [] : h.split(":").every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? h.split(":") : null);
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  if (!head || !rest) return null;
  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return null;
    groups = [...head, ...Array<string>(fill).fill("0"), ...rest];
  } else groups = head;
  if (groups.length !== 8) return null;
  return groups.flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]);
}

const V4_BLOCKED: readonly [number[], number][] = [
  [[0, 0, 0, 0], 8], // "this" network
  [[10, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10], // CGNAT (includes the Alibaba metadata address 100.100.100.200)
  [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16], // link-local, cloud metadata 169.254.169.254
  [[172, 16, 0, 0], 12],
  [[192, 0, 0, 0], 24],
  [[192, 0, 2, 0], 24],
  [[192, 31, 196, 0], 24],
  [[192, 52, 193, 0], 24],
  [[192, 88, 99, 0], 24],
  [[192, 168, 0, 0], 16],
  [[192, 175, 48, 0], 24],
  [[198, 18, 0, 0], 15],
  [[198, 51, 100, 0], 24],
  [[203, 0, 113, 0], 24],
  [[224, 0, 0, 0], 4], // multicast
  [[240, 0, 0, 0], 4], // reserved + broadcast
];
const inV4 = (ip: number[], net: number[], bits: number): boolean => {
  const a = ((ip[0] << 24) | (ip[1] << 16) | (ip[2] << 8) | ip[3]) >>> 0;
  const b = ((net[0] << 24) | (net[1] << 16) | (net[2] << 8) | net[3]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (a & mask) === (b & mask);
};
export const isBlockedIPv4 = (ip: number[]): boolean => V4_BLOCKED.some(([n, b]) => inV4(ip, n, b));

export function isBlockedIPv6(b: number[]): boolean {
  const zeros = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  // ::/96 covers unspecified, loopback and the deprecated IPv4-compatible form.
  if (zeros(0, 12)) return true;
  // ::ffff:0:0/96 IPv4-mapped: judge the embedded address.
  if (zeros(0, 10) && b[10] === 0xff && b[11] === 0xff) return isBlockedIPv4(b.slice(12));
  // 64:ff9b::/96 NAT64: judge the embedded address; 64:ff9b:1::/48 local-use is blocked.
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return b[4] === 0 && b[5] === 0 && zeros(6, 12) ? isBlockedIPv4(b.slice(12)) : true;
  // Only global unicast 2000::/3 can be public; everything else (ULA fc00::/7, link-local fe80::/10, site-local, multicast, discard...) is blocked.
  if ((b[0] & 0xe0) !== 0x20) return true;
  const w0 = (b[0] << 8) | b[1];
  const w1 = (b[2] << 8) | b[3];
  if (w0 === 0x2002) return isBlockedIPv4(b.slice(2, 6)); // 6to4 embeds an IPv4 address
  if (w0 === 0x2001 && w1 === 0x0000) return true; // Teredo
  if (w0 === 0x2001 && w1 === 0x0db8) return true; // documentation
  if (w0 === 0x2001 && (w1 & 0xfff0) === 0x0010) return true; // ORCHID
  if (w0 === 0x2001 && (w1 & 0xfff0) === 0x0020) return true; // ORCHIDv2
  if (w0 === 0x2001 && w1 === 0x0002) return true; // benchmarking
  if (w0 === 0x3fff && (w1 & 0xf000) === 0) return true; // documentation 3fff::/20
  return false;
}

/** True when the textual address is not provably a public, globally routable unicast address. */
export function isBlockedAddress(addr: string): boolean {
  const a = addr.replace(/^\[|\]$/g, "");
  const v4 = parseIPv4(a);
  if (v4) return isBlockedIPv4(v4);
  const v6 = parseIPv6(a);
  return v6 ? isBlockedIPv6(v6) : true;
}

// ---------------------------------------------------------------------------------------------
// URL syntax
// ---------------------------------------------------------------------------------------------
const BLOCKED_SUFFIXES = [".localhost", ".local", ".localdomain", ".internal", ".intranet", ".private", ".corp", ".lan", ".home", ".home.arpa", ".in-addr.arpa", ".ip6.arpa", ".test", ".example", ".invalid", ".onion", ".arpa"];
const BLOCKED_NAMES = new Set(["localhost", "metadata", "metadata.google.internal", "instance-data", "kubernetes", "kubernetes.default", "host.docker.internal", "gateway.docker.internal"]);

export type UrlRules = { allowHttp?: boolean; allowHosts?: readonly string[]; denyHosts?: readonly string[] };
const hostMatches = (host: string, pat: string): boolean => host === pat.toLowerCase() || host.endsWith(`.${pat.toLowerCase()}`);

/** Syntactic checks only. Throws SsrfError. Returns the parsed URL with the fragment removed. */
export function checkUrlSyntax(raw: string, rules: UrlRules = {}): URL {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) throw new SsrfError("bad_url");
  // Whitespace, control characters and backslashes are where parsers disagree: refuse rather than normalise.
  if (/[\u0000-\u0020\u007f-\u009f\\]/.test(raw)) throw new SsrfError("bad_url");
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SsrfError("bad_url");
  }
  if (u.protocol !== "https:" && !(rules.allowHttp && u.protocol === "http:")) throw new SsrfError("bad_scheme", u.protocol);
  if (u.username || u.password) throw new SsrfError("credentials");
  if (u.port && !((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80"))) throw new SsrfError("bad_port");
  let host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw new SsrfError("bad_url");
  if (host.startsWith("[") || /^[0-9.]+$/.test(host) || host.includes(":")) throw new SsrfError("ip_literal");
  if (/^0x[0-9a-f]+$/i.test(host) || /^[0-9]+$/.test(host.split(".").pop() ?? "")) throw new SsrfError("ip_literal"); // numeric last label: an obfuscated IPv4
  host = host.replace(/\.$/, "");
  if (!host.includes(".") || BLOCKED_NAMES.has(host) || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) throw new SsrfError("blocked_host", host);
  if (rules.denyHosts?.some((p) => hostMatches(host, p))) throw new SsrfError("denied_domain", host);
  if (rules.allowHosts?.length && !rules.allowHosts.some((p) => hostMatches(host, p))) throw new SsrfError("not_allowed_domain", host);
  u.hash = "";
  return u;
}

// ---------------------------------------------------------------------------------------------
// DNS: every resolved address must be public
// ---------------------------------------------------------------------------------------------
export type Resolver = (host: string) => Promise<{ address: string; family: 4 | 6 }[]>;
export const systemResolver: Resolver = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));

/** Rejects when the run deadline/cancellation fires, so a slow lookup cannot overrun the unit (H4-11). */
export function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new SsrfError("timeout"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new SsrfError("timeout"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Resolves and returns the addresses; throws when there are none or ANY is non-public (one bad A/AAAA record poisons the host). */
export async function resolvePublic(host: string, resolver: Resolver = systemResolver, signal?: AbortSignal): Promise<{ address: string; family: 4 | 6 }[]> {
  let addrs: { address: string; family: 4 | 6 }[];
  try {
    addrs = await raceAbort(resolver(host), signal);
  } catch {
    throw new SsrfError("dns_failed", host);
  }
  if (!addrs.length) throw new SsrfError("dns_failed", host);
  const bad = addrs.find((a) => isBlockedAddress(a.address));
  if (bad) throw new SsrfError("blocked_address", `${host} -> ${bad.address}`);
  return addrs;
}

/** Full vetting of a URL that will be handed to a provider (or fetched): syntax plus DNS. Returns the clean URL. */
export async function assertPublicUrl(raw: string, rules: UrlRules = {}, resolver: Resolver = systemResolver): Promise<URL> {
  const u = checkUrlSyntax(raw, rules);
  await resolvePublic(u.hostname.replace(/\.$/, ""), resolver);
  return u;
}

// ---------------------------------------------------------------------------------------------
// Guarded direct fetch (disabled by default)
// ---------------------------------------------------------------------------------------------
export type TransportRequest = { url: URL; address: string; family: 4 | 6; maxBytes: number; timeoutMs: number; headers: Record<string, string>; signal?: AbortSignal };
export type TransportResponse = { status: number; headers: Record<string, string>; body: Uint8Array };
export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

/** Connects to the ALREADY CHECKED address (pinned via `lookup`), never follows redirects, aborts as soon as the byte cap is crossed. */
export const nodeTransport: Transport = (req) =>
  new Promise((resolve, reject) => {
    const mod = req.url.protocol === "https:" ? https : http;
    // Node may call lookup with { all: true } (autoSelectFamily): answer in the shape it asked for, always with the CHECKED address.
    const lookup = ((_h: string, o: { all?: boolean }, cb: (e: Error | null, a: unknown, f?: number) => void) => (o?.all ? cb(null, [{ address: req.address, family: req.family }]) : cb(null, req.address, req.family))) as never;
    const r = mod.request(
      { protocol: req.url.protocol, host: req.url.hostname, servername: req.url.hostname, port: req.url.port || undefined, path: `${req.url.pathname}${req.url.search}`, method: "GET", headers: { ...req.headers, Host: req.url.host, "Accept-Encoding": "identity" }, lookup, timeout: req.timeoutMs, signal: req.signal, agent: false },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
        if (status >= 300 && status < 400) {
          res.destroy();
          return reject(new SsrfError("redirect_blocked", `HTTP ${status}`));
        }
        const declared = Number(headers["content-length"]);
        if (Number.isFinite(declared) && declared > req.maxBytes) {
          res.destroy();
          return reject(new SsrfError("too_large"));
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (c: Buffer) => {
          total += c.length;
          if (total > req.maxBytes) {
            res.destroy();
            reject(new SsrfError("too_large"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => resolve({ status, headers, body: new Uint8Array(Buffer.concat(chunks)) }));
        res.on("error", (e) => reject(e instanceof SsrfError ? e : new SsrfError("transport", e.message)));
      },
    );
    r.on("timeout", () => {
      r.destroy();
      reject(new SsrfError("timeout"));
    });
    r.on("error", (e) => reject(e instanceof SsrfError ? e : new SsrfError("transport", e.message)));
    r.end();
  });

export type GuardedFetchOptions = UrlRules & {
  /** Direct fetch is OFF unless this is true. v1 never sets it. */
  enabled?: boolean;
  resolver?: Resolver;
  transport?: Transport;
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
};
export const DEFAULT_MAX_BYTES = 1_000_000;
const TEXT_TYPE = /^(text\/[a-z0-9.+-]+|application\/(json|xml|xhtml\+xml))(\s*;.*)?$/i;

export async function guardedFetchText(raw: string, o: GuardedFetchOptions = {}): Promise<{ url: string; status: number; contentType: string; text: string; bytes: number }> {
  if (!o.enabled) throw new SsrfError("direct_fetch_disabled", "direct fetch is disabled; read pages through a provider");
  const url = checkUrlSyntax(raw, o);
  const addrs = await resolvePublic(url.hostname.replace(/\.$/, ""), o.resolver);
  const res = await (o.transport ?? nodeTransport)({ url, address: addrs[0].address, family: addrs[0].family, maxBytes: o.maxBytes ?? DEFAULT_MAX_BYTES, timeoutMs: o.timeoutMs ?? 15_000, headers: { Accept: "text/html,text/plain,application/json;q=0.8", "User-Agent": "GauravClassesResearch/1" }, signal: o.signal });
  if (res.status >= 300 && res.status < 400) throw new SsrfError("redirect_blocked", `HTTP ${res.status}`);
  if (res.body.byteLength > (o.maxBytes ?? DEFAULT_MAX_BYTES)) throw new SsrfError("too_large");
  const contentType = res.headers["content-type"] ?? "";
  if (!TEXT_TYPE.test(contentType)) throw new SsrfError("bad_content_type", contentType.slice(0, 60));
  return { url: url.toString(), status: res.status, contentType, text: new TextDecoder("utf-8", { fatal: false }).decode(res.body), bytes: res.body.byteLength };
}
