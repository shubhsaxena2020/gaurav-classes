import { createHash, createHmac } from "node:crypto";

/**
 * AWS Signature V4 for S3-compatible stores (Cloudflare R2). Written against the spec rather than
 * pulling in the AWS SDK, and checked against the published S3 presigned-URL test vector.
 */
const sha256hex = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const hmac = (k: Buffer | string, s: string) => createHmac("sha256", k).update(s).digest();
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (p: string) => p.split("/").map(enc).join("/");

export type S3Creds = { accessKeyId: string; secretAccessKey: string; region: string };

const stamp = (d: Date) => d.toISOString().replace(/[:-]|\.\d{3}/g, ""); // 20130524T000000Z

function signingKey(secret: string, date: string, region: string) {
  return hmac(hmac(hmac(hmac("AWS4" + secret, date), region), "s3"), "aws4_request");
}

/** Presigned GET URL (query-string auth). `extra` query params (for example response-content-disposition) are signed too. */
export function presignGet(o: S3Creds & { host: string; path: string; expiresSeconds: number; now?: Date; extra?: Record<string, string> }): string {
  const t = stamp(o.now ?? new Date());
  const date = t.slice(0, 8);
  const scope = `${date}/${o.region}/s3/aws4_request`;
  const q: Record<string, string> = {
    ...(o.extra ?? {}),
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${o.accessKeyId}/${scope}`,
    "X-Amz-Date": t,
    "X-Amz-Expires": String(o.expiresSeconds),
    "X-Amz-SignedHeaders": "host",
  };
  const query = Object.keys(q).sort().map((k) => `${enc(k)}=${enc(q[k])}`).join("&");
  const canonical = ["GET", encPath(o.path), query, `host:${o.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", t, scope, sha256hex(canonical)].join("\n");
  const sig = createHmac("sha256", signingKey(o.secretAccessKey, date, o.region)).update(toSign).digest("hex");
  return `https://${o.host}${encPath(o.path)}?${query}&X-Amz-Signature=${sig}`;
}

/** Headers for a server-side PUT (header auth) of a small object. */
export function signPut(o: S3Creds & { host: string; path: string; body: Buffer; contentType: string; now?: Date }): { url: string; headers: Record<string, string> } {
  const t = stamp(o.now ?? new Date());
  const date = t.slice(0, 8);
  const scope = `${date}/${o.region}/s3/aws4_request`;
  const payloadHash = sha256hex(o.body);
  const headers: Record<string, string> = { "content-type": o.contentType, host: o.host, "x-amz-content-sha256": payloadHash, "x-amz-date": t };
  const names = Object.keys(headers).sort();
  const canonical = ["PUT", encPath(o.path), "", names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", t, scope, sha256hex(canonical)].join("\n");
  const sig = createHmac("sha256", signingKey(o.secretAccessKey, date, o.region)).update(toSign).digest("hex");
  const { host: _h, ...send } = headers;
  void _h;
  return {
    url: `https://${o.host}${encPath(o.path)}`,
    headers: { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${sig}` },
  };
}

/** Headers for a server-side DELETE of one object (header auth, empty body). */
export function signDelete(o: S3Creds & { host: string; path: string; now?: Date }): { url: string; headers: Record<string, string> } {
  const t = stamp(o.now ?? new Date());
  const date = t.slice(0, 8);
  const scope = `${date}/${o.region}/s3/aws4_request`;
  const payloadHash = sha256hex("");
  const headers: Record<string, string> = { host: o.host, "x-amz-content-sha256": payloadHash, "x-amz-date": t };
  const names = Object.keys(headers).sort();
  const canonical = ["DELETE", encPath(o.path), "", names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", t, scope, sha256hex(canonical)].join("\n");
  const sig = createHmac("sha256", signingKey(o.secretAccessKey, date, o.region)).update(toSign).digest("hex");
  const { host: _h, ...send } = headers;
  void _h;
  return { url: `https://${o.host}${encPath(o.path)}`, headers: { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${sig}` } };
}
