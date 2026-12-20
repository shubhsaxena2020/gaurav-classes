import { describe, expect, it } from "vitest";
import { assertPublicUrl, checkUrlSyntax, guardedFetchText, isBlockedAddress, nodeTransport, parseIPv6, resolvePublic, SsrfError, type Transport } from "@/server/harness/research/ssrf";
import http from "node:http";

const code = async (p: Promise<unknown> | (() => unknown)): Promise<string> => {
  try {
    await (typeof p === "function" ? p() : p);
    return "ALLOWED";
  } catch (e) {
    return e instanceof SsrfError ? e.code : `other:${String(e)}`;
  }
};
const pub = async () => [{ address: "93.184.216.34", family: 4 as const }];

describe("WP-04 SSRF guard: URL syntax", () => {
  const blocked: [string, string][] = [
    ["http://example.com/", "bad_scheme"],
    ["ftp://example.com/", "bad_scheme"],
    ["file:///etc/passwd", "bad_scheme"],
    ["gopher://example.com/", "bad_scheme"],
    ["javascript:alert(1)", "bad_scheme"],
    ["data:text/html,hi", "bad_scheme"],
    ["https://user:pass@example.com/", "credentials"],
    ["https://user@example.com/", "credentials"],
    ["https://example.com:8443/", "bad_port"],
    ["https://example.com:22/", "bad_port"],
    ["https://localhost/", "blocked_host"],
    ["https://LOCALHOST/", "blocked_host"],
    ["https://localhost./", "blocked_host"],
    ["https://app.localhost/", "blocked_host"],
    ["https://printer.local/", "blocked_host"],
    ["https://metadata.google.internal/computeMetadata/v1/", "blocked_host"],
    ["https://svc.internal/", "blocked_host"],
    ["https://intranet/", "blocked_host"],
    ["https://wiki.corp/", "blocked_host"],
    ["https://router.lan/", "blocked_host"],
    ["https://host.docker.internal/", "blocked_host"],
    ["https://kubernetes.default/", "blocked_host"],
    ["https://127.0.0.1/", "ip_literal"],
    ["https://127.1/", "ip_literal"],
    ["https://2130706433/", "ip_literal"],
    ["https://0x7f000001/", "ip_literal"],
    ["https://0177.0.0.1/", "ip_literal"],
    ["https://10.0.0.5/", "ip_literal"],
    ["https://169.254.169.254/latest/meta-data/", "ip_literal"],
    ["https://192.168.1.1/", "ip_literal"],
    ["https://[::1]/", "ip_literal"],
    ["https://[::ffff:127.0.0.1]/", "ip_literal"],
    ["https://[fd00:ec2::254]/", "ip_literal"],
    ["https://[fe80::1]/", "ip_literal"],
    ["https://0.0.0.0/", "ip_literal"],
    ["https://example.com\\@evil.test/", "bad_url"],
    ["https://exa mple.com/", "bad_url"],
    ["https://example.com/\r\nHost: evil", "bad_url"],
    ["https://example.com/\u0000", "bad_url"],
    ["", "bad_url"],
    ["not a url", "bad_url"],
    ["https://" + "a".repeat(2100) + ".com/", "bad_url"],
  ];
  it.each(blocked)("blocks %s", async (url, why) => {
    expect(await code(() => checkUrlSyntax(url))).toBe(why);
  });
  it("blocks these at least 40 ways", () => expect(blocked.length).toBeGreaterThanOrEqual(40));
  it("allows an ordinary https URL and drops the fragment", () => {
    expect(checkUrlSyntax("https://ncert.nic.in/a/b.pdf?x=1#frag").toString()).toBe("https://ncert.nic.in/a/b.pdf?x=1");
  });
  it("applies deny and allow domain lists (deny wins)", async () => {
    expect(await code(() => checkUrlSyntax("https://bad.example.com/", { denyHosts: ["example.com"] }))).toBe("denied_domain");
    expect(await code(() => checkUrlSyntax("https://other.org/", { allowHosts: ["nic.in"] }))).toBe("not_allowed_domain");
    expect(await code(() => checkUrlSyntax("https://ncert.nic.in/", { allowHosts: ["nic.in"] }))).toBe("ALLOWED");
    expect(await code(() => checkUrlSyntax("https://ncert.nic.in/", { allowHosts: ["nic.in"], denyHosts: ["ncert.nic.in"] }))).toBe("denied_domain");
  });
});

describe("WP-04 SSRF guard: address classes", () => {
  const blocked = ["0.0.0.0", "10.1.2.3", "100.64.0.1", "100.100.100.200", "127.0.0.1", "127.255.255.254", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.8", "192.0.2.1", "192.168.0.10", "198.18.0.1", "198.51.100.5", "203.0.113.9", "224.0.0.1", "240.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::1", "2002:a9fe:a9fe::", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2001:db8::1", "fc00::1", "fd12:3456::1", "fe80::1", "fec0::1", "ff02::1", "100::1", "fd00:ec2::254", "garbage", "999.1.1.1", "1.2.3", "01.2.3.4"];
  it.each(blocked)("blocks %s", (a) => expect(isBlockedAddress(a)).toBe(true));
  const allowed = ["93.184.216.34", "8.8.8.8", "1.1.1.1", "172.32.0.1", "100.63.255.255", "2606:4700:4700::1111", "2a00:1450:4009:81f::200e", "64:ff9b::808:808", "2002:5db8:d822::1"];
  it.each(allowed)("allows %s", (a) => expect(isBlockedAddress(a)).toBe(false));
  it("parses IPv6 forms and rejects malformed ones", () => {
    expect(parseIPv6("::1")?.[15]).toBe(1);
    expect(parseIPv6("1::2::3")).toBeNull();
    expect(parseIPv6("12345::1")).toBeNull();
    expect(parseIPv6("::ffff:1.2.3.4")?.slice(12)).toEqual([1, 2, 3, 4]);
  });
});

describe("WP-04 SSRF guard: DNS re-check, redirects, size", () => {
  it("refuses a host that resolves to a private address (rebinding style)", async () => {
    expect(await code(assertPublicUrl("https://evil.example.com/", {}, async () => [{ address: "127.0.0.1", family: 4 }]))).toBe("blocked_address");
  });
  it("refuses when ANY of several records is private", async () => {
    expect(await code(resolvePublic("x.example.com", async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }]))).toBe("blocked_address");
  });
  it("refuses an empty or failing resolution", async () => {
    expect(await code(resolvePublic("x.example.com", async () => []))).toBe("dns_failed");
    expect(await code(resolvePublic("x.example.com", async () => { throw new Error("nx"); }))).toBe("dns_failed");
  });
  it("direct fetch is disabled by default", async () => {
    expect(await code(guardedFetchText("https://ncert.nic.in/", { resolver: pub }))).toBe("direct_fetch_disabled");
  });
  it("re-resolves at fetch time and connects only to the checked address", async () => {
    let seen = "";
    const transport: Transport = async (r) => {
      seen = r.address;
      return { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: new TextEncoder().encode("hello") };
    };
    const r = await guardedFetchText("https://ncert.nic.in/", { enabled: true, resolver: pub, transport });
    expect(seen).toBe("93.184.216.34");
    expect(r.text).toBe("hello");
  });
  it("never follows a redirect", async () => {
    const transport: Transport = async () => ({ status: 302, headers: { location: "http://169.254.169.254/" }, body: new Uint8Array() });
    expect(await code(guardedFetchText("https://ncert.nic.in/", { enabled: true, resolver: pub, transport }))).toBe("redirect_blocked");
  });
  it("rejects oversized bodies and non-text content", async () => {
    const big: Transport = async () => ({ status: 200, headers: { "content-type": "text/plain" }, body: new Uint8Array(2000) });
    expect(await code(guardedFetchText("https://ncert.nic.in/", { enabled: true, resolver: pub, transport: big, maxBytes: 1000 }))).toBe("too_large");
    const bin: Transport = async () => ({ status: 200, headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(5) });
    expect(await code(guardedFetchText("https://ncert.nic.in/", { enabled: true, resolver: pub, transport: bin }))).toBe("bad_content_type");
  });
  it("the real transport stops at the byte cap and refuses redirects (local server, transport only)", async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/redir") return void res.writeHead(302, { location: "http://127.0.0.1:1/" }).end();
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("x".repeat(5000));
      res.end("y".repeat(5000));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    const base = { address: "127.0.0.1", family: 4 as const, timeoutMs: 3000, headers: {} };
    try {
      expect(await code(nodeTransport({ ...base, url: new URL(`http://127.0.0.1:${port}/big`), maxBytes: 4000 }))).toBe("too_large");
      expect(await code(nodeTransport({ ...base, url: new URL(`http://127.0.0.1:${port}/redir`), maxBytes: 4000 }))).toBe("redirect_blocked");
      const ok = await nodeTransport({ ...base, url: new URL(`http://127.0.0.1:${port}/big`), maxBytes: 50_000 });
      expect(ok.body.byteLength).toBe(10_000);
    } finally {
      srv.close();
    }
  });
});
