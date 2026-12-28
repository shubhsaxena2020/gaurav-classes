import { demoLive, liveFetch } from "./live-provider";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { liveGoogle } from "@/db/schema";
import { UserError } from "@/lib/errors";

const youtube = "https://www.googleapis.com/auth/youtube.force-ssl";
const meet = "https://www.googleapis.com/auth/meetings.space.created";
const reconnect = "Google could not authorise this request. Connect again and grant the requested access.";
const key = () => Buffer.from(process.env.GOOGLE_TOKEN_KEY ?? "", "base64");
const access = new Map<string, { grant: string; token: string; until: number }>();

export function missingGoogle() {
  if (demoLive()) return ["Google is offline in demo mode"];
  return ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_TOKEN_KEY"].filter(name =>
    !process.env[name]?.trim() || (name === "GOOGLE_TOKEN_KEY" && key().length !== 32));
}

export function seal(value: string, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

export function openToken(value: string, context: string) {
  try {
    const data = Buffer.from(value, "base64url");
    const cipher = createDecipheriv("aes-256-gcm", key(), data.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
  } catch { throw new UserError(reconnect); }
}

export async function googleStatus(db: DB, userId: string) {
  const missing = missingGoogle();
  const [row] = missing.length ? [] : await db.select({ youtube: liveGoogle.youtube, meet: liveGoogle.meet })
    .from(liveGoogle).where(eq(liveGoogle.userId, userId));
  return { missing, youtube: !!row?.youtube, meet: !!row?.meet };
}

export function beginGoogle(redirect: string, sessionId: string) {
  if (missingGoogle().length) throw new UserError(reconnect);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const query = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!, redirect_uri: redirect, response_type: "code",
    access_type: "offline", prompt: "consent select_account", scope: [youtube, meet].join(" "),
    state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  });
  return { url: "https://accounts.google.com/o/oauth2/v2/auth?" + query,
    cookie: seal(JSON.stringify({ state, verifier, expires: Date.now() + 600000 }), "oauth:" + sessionId) };
}

async function tokenRequest(fields: Record<string, string>) {
  const response = await liveFetch("https://oauth2.googleapis.com/token", {
    method: "POST", signal: AbortSignal.timeout(8000), cache: "no-store",
    body: new URLSearchParams({ ...fields, client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET! }),
  }).catch(() => null);
  if (!response?.ok) throw new UserError(reconnect);
  const data = await response.json().catch(() => null);
  if (!data?.access_token) throw new UserError(reconnect);
  return data as { access_token: string; refresh_token?: string; scope: string; expires_in?: number };
}

export async function finishGoogle(db: DB, user: { id: string; sessionId: string }, redirect: string, cookie: string, params: URLSearchParams) {
  const flow = JSON.parse(openToken(cookie, "oauth:" + user.sessionId));
  const code = params.get("code");
  if (!code || flow.expires < Date.now() || flow.state !== params.get("state")) throw new UserError(reconnect);
  const data = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirect, code_verifier: flow.verifier });
  const scopes = data.scope?.split(" ") ?? [];
  if (!data.refresh_token || !(scopes.includes(youtube) || scopes.includes(meet))) throw new UserError(reconnect);
  const connection = { token: seal(data.refresh_token, user.id), youtube: scopes.includes(youtube), meet: scopes.includes(meet) };
  await db.insert(liveGoogle).values({ userId: user.id, ...connection }).onConflictDoUpdate({ target: liveGoogle.userId, set: connection });
  access.delete(user.id);
}

async function credentials(db: DB, id: string, service?: "youtube" | "meet") {
  const [row] = await db.select().from(liveGoogle).where(eq(liveGoogle.userId, id));
  if (!row || (service && !row[service]) || missingGoogle().length) throw new UserError(reconnect);
  return row.token;
}

export async function disconnectGoogle(db: DB, id: string) {
  const token = openToken(await credentials(db, id), id);
  const response = await liveFetch("https://oauth2.googleapis.com/revoke", {
    method: "POST", body: new URLSearchParams({ token }), signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!response?.ok && !(response?.status === 400 && (await response.json().catch(() => null))?.error === "invalid_token")) {
    throw new UserError("Google could not revoke access. Try Disconnect again.");
  }
  await db.delete(liveGoogle).where(eq(liveGoogle.userId, id));
  access.delete(id);
}

export async function googleApi(db: DB, id: string, service: "youtube" | "meet", refresh = false) {
  const grant = await credentials(db, id, service);
  let cached = access.get(id);
  if (refresh || !cached || cached.grant !== grant || cached.until <= Date.now()) {
    const data = await tokenRequest({ grant_type: "refresh_token", refresh_token: openToken(grant, id) });
    cached = { grant, token: data.access_token, until: Date.now() + ((data.expires_in ?? 3600) - 60) * 1000 };
    access.set(id, cached);
  }
  const access_token = cached.token;
  const base = service === "youtube" ? "https://www.googleapis.com/youtube/v3/" : "https://meet.googleapis.com/v2/";
  return async function request<T>(path: string, body?: object, method = body ? "POST" : "GET"): Promise<T> {
    const response = await liveFetch(base + path, {
      method, headers: { Authorization: "Bearer " + access_token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined, cache: "no-store", signal: AbortSignal.timeout(8000),
    }).catch(() => null);
    if (response?.status === 401) { access.delete(id); throw new UserError(reconnect); }
    if (response?.status === 403) {
      const reason = (await response.json().catch(() => null))?.error?.errors?.[0]?.reason;
      if (["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded"].includes(reason))
        throw new UserError("The Google request limit has been reached. Use a pasted link now and try again when the quota resets.");
      if (reason === "liveStreamingNotEnabled" || reason === "livePermissionBlocked")
        throw new UserError("YouTube has not enabled live streaming on this channel. Check channel features in YouTube Studio.");
      if (reason === "insufficientPermissions") throw new UserError(reconnect);
    }
    if (!response?.ok) throw new UserError(service === "youtube"
      ? "YouTube could not complete this step. Check live access, embedding and quota in Studio, or paste a link."
      : "Google Meet could not make a link. Check account access or paste one.");
    return response.status === 204 ? undefined as T : response.json();
  };
}

export async function makeMeet(db: DB, id: string) {
  const api = await googleApi(db, id, "meet");
  return (await api<{ meetingUri: string }>("spaces", {})).meetingUri;
}
