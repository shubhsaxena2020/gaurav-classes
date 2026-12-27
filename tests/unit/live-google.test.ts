import { createHash, randomBytes } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { liveClasses, liveGoogle } from "@/db/schema";
import { makeScope } from "@/server/scope";
import { createRoom, roomFor } from "@/server/live-classes";
import { roomCommand, watchBroadcast } from "@/server/live-room";
import { beginGoogle, disconnectGoogle, finishGoogle, makeMeet, openToken, seal } from "@/server/live-google";
import { listBroadcasts, prepareBroadcast, PrivateBroadcast, streamDetails } from "@/server/live-youtube";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("encrypts each token differently, binds it to one user and rejects corruption", () => {
  vi.stubEnv("GOOGLE_TOKEN_KEY", randomBytes(32).toString("base64"));
  const a = seal("refresh-secret", "owner");
  expect(a).not.toBe(seal("refresh-secret", "owner"));
  expect(openToken(a, "owner")).toBe("refresh-secret");
  expect(() => openToken(a, "teacher")).toThrow();
  expect(() => openToken(a.slice(0, -4), "owner")).toThrow();
});

it("uses state and PKCE, checks privacy, binds a stream, watches real status, ends and revokes against fake Google", async () => {
  const db = await createTestDb("multi");
  const user = { id: ids.teacherMath, sessionId: "local-session" };
  const teacher = makeScope({ ...user, name: "Teacher", role: "teacher", branchIds: [ids.geeta] });
  const redirect = "https://school.test/api/live/google";
  vi.stubEnv("GOOGLE_CLIENT_ID", "local");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "local");
  vi.stubEnv("GOOGLE_TOKEN_KEY", randomBytes(32).toString("base64"));
  const flow = beginGoogle(redirect, user.sessionId);
  const query = new URL(flow.url).searchParams;
  const b = { id: "abcdefghijk", status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    snippet: { title: "Maths", scheduledStartTime: new Date().toISOString(), actualStartTime: new Date(Date.now() - 120000).toISOString() }, contentDetails: { enableEmbed: true, boundStreamId: "stream" } };
  let bound = false, revoked = false, challenge = "";
  const fake = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const body = init.body instanceof URLSearchParams ? init.body : new URLSearchParams();
    if (u.pathname === "/token") {
      if (body.get("grant_type") === "authorization_code") challenge = createHash("sha256").update(body.get("code_verifier")!).digest("base64url");
      else if (body.get("refresh_token") !== "demo-refresh") return new Response(null, { status: 401 });
      return Response.json({ access_token: "demo-access", refresh_token: "demo-refresh", scope: query.get("scope") });
    }
    if (u.pathname === "/revoke") { revoked = body.get("token") === "demo-refresh"; return Response.json({}); }
    if (new Headers(init.headers).get("Authorization") !== "Bearer demo-access") return new Response(null, { status: 401 });
    if (u.pathname === "/v2/spaces") return Response.json({ meetingUri: "https://meet.google.com/abc-defg-hij" });
    if (u.pathname.endsWith("/liveBroadcasts")) {
      if (init.method === "GET") return Response.json({ items: u.searchParams.get("broadcastStatus") === "active" ? [] : [b] });
      const data = JSON.parse(String(init.body));
      if (init.method === "POST" && !(data.contentDetails.enableAutoStart && data.contentDetails.enableAutoStop && data.contentDetails.enableEmbed)) return new Response(null, { status: 400 });
      b.status.privacyStatus = data.status.privacyStatus;
      return Response.json(b);
    }
    if (u.pathname.endsWith("/liveStreams")) return Response.json(init.method === "POST" ? { id: "stream" }
      : { items: [{ cdn: { ingestionInfo: { streamName: "host-only", rtmpsIngestionAddress: "rtmps://example.test" } } }] });
    if (u.pathname.endsWith("/bind")) bound = u.searchParams.get("streamId") === "stream" && u.searchParams.get("id") === b.id;
    if (u.pathname.endsWith("/transition")) b.status.lifeCycleStatus = u.searchParams.get("broadcastStatus")!;
    return Response.json({});
  });
  vi.stubGlobal("fetch", fake);
  const params = new URLSearchParams({ code: "code", state: "wrong" });
  await expect(finishGoogle(db, user, redirect, flow.cookie, params)).rejects.toThrow();
  expect(fake).not.toHaveBeenCalled();
  params.set("state", query.get("state")!);
  await finishGoogle(db, user, redirect, flow.cookie, params);
  expect(challenge).toBe(query.get("code_challenge"));
  expect((await db.select().from(liveGoogle))[0].token).not.toContain("demo-refresh");
  expect(await makeMeet(db, user.id)).toBe("https://meet.google.com/abc-defg-hij");
  expect(await listBroadcasts(db, user.id)).toMatchObject([{ privacy: "private" }]);
  await expect(prepareBroadcast(db, user.id, "Maths", new Date(), b.id)).rejects.toThrow(PrivateBroadcast);
  expect(b.status.privacyStatus).toBe("private");
  await prepareBroadcast(db, user.id, "Maths", new Date(), b.id, b.id);
  expect(b.status.privacyStatus).toBe("unlisted");
  const id = await createRoom(db, teacher, { batchId: ids.batchGnMaths10, source: "youtube", youtubeMode: "create", title: "Maths" });
  expect(bound).toBe(true);
  expect((await streamDetails(db, user.id, b.id)).key).toBe("host-only");
  const room = await roomFor(db, teacher, id);
  expect(JSON.stringify(room)).not.toContain("host-only");
  expect(room.startedAt).toBeNull();
  await expect(roomCommand(db, teacher, id, { type: "start" })).rejects.toThrow(/automatically/);
  expect(await watchBroadcast(db, room)).toBe(false);
  b.status.lifeCycleStatus = "live";
  await db.update(liveClasses).set({ checkAfter: null }).where(eq(liveClasses.id, id));
  expect(await watchBroadcast(db, room)).toBe(true);
  expect(await watchBroadcast(db, room)).toBe(false);
  await roomCommand(db, teacher, id, { type: "end", recording: "" });
  expect(b.status.lifeCycleStatus).toBe("complete");
  expect((await roomFor(db, teacher, id)).recording).toBe(b.id);
  b.id = "lmnopqrstuv";
  b.status.lifeCycleStatus = "ready";
  const short = await createRoom(db, teacher, { batchId: ids.batchGnMaths10, source: "youtube", youtubeMode: "existing", link: b.id, title: "Short class" });
  b.status.lifeCycleStatus = "complete";
  expect(await watchBroadcast(db, await roomFor(db, teacher, short))).toBe(true);
  expect(await roomFor(db, teacher, short)).toMatchObject({ startedAt: new Date(b.snippet.actualStartTime), recording: b.id });
  await disconnectGoogle(db, user.id);
  expect(revoked).toBe(true);
  expect(await db.select().from(liveGoogle)).toHaveLength(0);
});
