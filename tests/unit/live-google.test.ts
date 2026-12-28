import { createHash, randomBytes } from "node:crypto";
import { clientId } from "@/lib/client-id";
import { afterEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { jobs, liveClasses, liveGoogle, notificationEvents } from "@/db/schema";
import { drain } from "@/server/jobs";
import { makeScope } from "@/server/scope";
import { createRoom, roomFor } from "@/server/live-classes";
import { checkBranchBroadcasts, roomCommand, stopWarning, watchBroadcast } from "@/server/live-room";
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
  vi.stubGlobal("liveProviderFixture", vi.fn());
  const flow = beginGoogle(redirect, user.sessionId);
  const query = new URL(flow.url).searchParams;
  const b = { id: "abcdefghijk", status: { privacyStatus: "private", lifeCycleStatus: "ready" },
    snippet: { title: "Maths", scheduledStartTime: new Date().toISOString(), actualStartTime: new Date(Date.now() - 120000).toISOString() }, contentDetails: { enableEmbed: true, boundStreamId: "stream" } };
  let bound = false, revoked = false, challenge = "", offline = false, created = 0, deleted = 0;
  const fake = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const body = init.body instanceof URLSearchParams ? init.body : new URLSearchParams();
    if (u.pathname === "/token") {
      if (body.get("grant_type") === "authorization_code") challenge = createHash("sha256").update(body.get("code_verifier")!).digest("base64url");
      else if (body.get("refresh_token") !== "demo-refresh") return new Response(null, { status: 401 });
      return Response.json({ access_token: "demo-access", refresh_token: "demo-refresh", scope: query.get("scope") });
    }
    if (u.pathname === "/revoke") { revoked = body.get("token") === "demo-refresh"; return Response.json({}); }
    if (offline) throw Error("Google offline");
    if (new Headers(init.headers).get("Authorization") !== "Bearer demo-access") return new Response(null, { status: 401 });
    if (u.pathname === "/v2/spaces") return Response.json({ meetingUri: "https://meet.google.com/abc-defg-hij" });
    if (u.pathname.endsWith("/liveBroadcasts")) {
      if (init.method === "DELETE") { deleted++; return new Response(null, { status: 204 }); }
      if (init.method === "POST") created++;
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
  vi.stubGlobal("liveProviderFixture", fake);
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
  const input = { batchId: ids.batchGnMaths10, source: "youtube", youtubeMode: "create", title: "Maths", requestId: clientId() };
  const id = await createRoom(db, teacher, input);
  expect(await createRoom(db, teacher, input)).toBe(id);
  expect(created).toBe(1);
  expect(bound).toBe(true);
  expect((await streamDetails(db, user.id, b.id)).key).toBe("host-only");
  const room = await roomFor(db, teacher, id);
  expect(JSON.stringify(room)).not.toContain("host-only");
  expect(room.startedAt).toBeNull();
  await expect(roomCommand(db, teacher, id, { type: "start" })).rejects.toThrow(/automatically/);
  expect(await watchBroadcast(db, room)).toBe(false);
  b.status.lifeCycleStatus = "live";
  await db.update(liveClasses).set({ checkAfter: null }).where(eq(liveClasses.id, id));
  expect(await checkBranchBroadcasts(db, { ...teacher, branchIds: [ids.kalyanpur] })).toBe(false);
  expect(await checkBranchBroadcasts(db, teacher)).toBe(true);
  const count = fake.mock.calls.length;
  expect(await watchBroadcast(db, room)).toBe(false);
  expect(fake.mock.calls).toHaveLength(count);
  await roomCommand(db, teacher, id, { type: "end", recording: "" });
  expect(b.status.lifeCycleStatus).toBe("complete");
  expect((await roomFor(db, teacher, id)).recording).toBe(b.id);
  b.id = "lmnopqrstuv";
  b.status.lifeCycleStatus = "ready";
  const short = await createRoom(db, teacher, { batchId: ids.batchGnMaths10, source: "youtube", youtubeMode: "existing", link: b.id, title: "Short class" });
  b.status.lifeCycleStatus = "complete";
  expect(await watchBroadcast(db, await roomFor(db, teacher, short))).toBe(true);
  expect(await roomFor(db, teacher, short)).toMatchObject({ startedAt: new Date(b.snippet.actualStartTime), recording: b.id });
  const admin = makeScope({ id: ids.adminGeeta, name: "Admin", role: "branch_admin", branchIds: [ids.geeta] });
  b.status.lifeCycleStatus = "ready";
  b.id = "ab123456789";
  const fallback = await createRoom(db, teacher, { ...input, requestId: clientId() });
  offline = true;
  await expect(watchBroadcast(db, await roomFor(db, teacher, fallback))).rejects.toThrow();
  await roomCommand(db, teacher, fallback, { type: "start", confirmed: true });
  offline = false;
  b.status.lifeCycleStatus = "live";
  await db.update(liveClasses).set({ checkAfter: null }).where(eq(liveClasses.id, fallback));
  await checkBranchBroadcasts(db, teacher);
  await roomCommand(db, teacher, fallback, { type: "start", confirmed: true });
  const notices = await db.select().from(notificationEvents).where(eq(notificationEvents.liveClassId, fallback));
  expect(notices.filter(n => n.kind === "class_started")).toHaveLength(1);
  expect(fake.mock.calls.filter(([url]) => url.endsWith("/token"))).toHaveLength(2);
  offline = true;
  await drain(db, { now: new Date(Date.now() + 6 * 3600000) });
  const [job] = await db.select().from(jobs).where(eq(jobs.key, "youtube:" + fallback));
  expect(job.status).toBe("done");
  expect(job.result).toMatchObject({ note: expect.stringContaining("stopped") });
  await expect(roomCommand(db, { ...admin, branchIds: [ids.kalyanpur] }, fallback, { type: "end", recording: "" })).rejects.toThrow();
  expect(await roomCommand(db, admin, fallback, { type: "end", recording: "" })).toMatchObject({ warning: stopWarning });
  expect((await roomFor(db, teacher, fallback)).endedAt).not.toBeNull();
  offline = false;
  // A different host's existing request id forces the unique insert to lose after Google succeeds.
  await db.insert(liveGoogle).values({ userId: admin.userId, token: seal("demo-refresh", admin.userId), youtube: true, meet: true });
  b.id = "bc123456789";
  await expect(createRoom(db, admin, input)).rejects.toThrow(/already has a room/);
  expect(deleted).toBe(1);
  await disconnectGoogle(db, admin.userId);
  await disconnectGoogle(db, user.id);
  expect(revoked).toBe(true);
  expect(await db.select().from(liveGoogle)).toHaveLength(0);
});
