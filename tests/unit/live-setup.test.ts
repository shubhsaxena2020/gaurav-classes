import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { liveClasses, liveGoogle, notificationEvents, users } from "@/db/schema";
import { makeScope } from "@/server/scope";
import { createRoom, roomFor } from "@/server/live-classes";
import { checkSetup, steps } from "@/server/live-setup";
import { seal } from "@/server/live-google";
import { liveWarning, scheduleLive } from "@/server/live-schedule";
import { bellFeed } from "@/server/notifications";
import { drain } from "@/server/jobs";
import { cronAuthorized } from "@/server/keepalive";
import { finishLiveAction, editLiveRoom, connectRoom } from "@/server/live-changes";
import { roomCommand } from "@/server/live-room";

const owner = makeScope({ id: ids.owner, name: "Owner", role: "super_admin", branchIds: [ids.geeta] });
const teacher = makeScope({ id: ids.teacherMath, name: "Host", role: "teacher", branchIds: [ids.geeta] });
const origin = "https://demo.test";
const phone = "9000000001";
const plan = { batchId: ids.batchGnMaths10, title: "Class checks", source: "youtube", time: "2099-01-01T15:00" };
const local = () => {
  for (const name of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID", "WHATSAPP_TEMPLATE", "WHATSAPP_BUSINESS_ID"]) vi.stubEnv(name, "local");
  vi.stubEnv("GOOGLE_TOKEN_KEY", Buffer.alloc(32, 1).toString("base64"));
};
let db: DB;
beforeAll(async () => {
  db = await createTestDb("multi");
  local();
  for (const userId of [ids.owner, ids.teacherMath]) await db.insert(liveGoogle).values({ userId, token: seal("fake", userId), youtube: true, meet: true });
  vi.unstubAllEnvs();
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("keeps every provider offline in demo even with credentials", async () => {
  local();
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  for (const step of steps) expect(await checkSetup(db, owner, phone, step, origin)).toMatchObject({ ok: false, detail: expect.stringContaining("Demo mode") });
  expect(network).not.toHaveBeenCalled();
});

it("checks each owner step, removes only the test item and sends to the owner only", async () => {
  local();
  let approved = true;
  const fake = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/token")) return Response.json({ access_token: "fake" });
    if (u.pathname.endsWith("/spaces")) return Response.json({ meetingUri: "https://meet.google.com/abc-defg-hij" });
    if (u.pathname.endsWith("/channels")) return Response.json({ items: [{ id: "local", status: { longUploadsStatus: "allowed" } }] });
    if (u.pathname.endsWith("/liveBroadcasts")) {
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return Response.json(init.method === "POST" ? { id: "test-only", status: { privacyStatus: "unlisted" }, contentDetails: { enableEmbed: true } } : { items: [] });
    }
    if (u.pathname.endsWith("/message_templates")) return Response.json({ data: [{ name: "local", language: "en",
      status: approved ? "APPROVED" : "PENDING", components: [{ type: "BODY", text: "Class {{1}} at {{2}} open {{3}}" }] }] });
    if (u.pathname.endsWith("/messages")) return Response.json({ messages: [{ id: "local" }] });
    return Response.json({ id: "local", code_verification_status: "VERIFIED", status: "CONNECTED" });
  });
  vi.stubGlobal("liveProviderFixture", fake);
  await expect(checkSetup(db, teacher, phone, "message", origin)).rejects.toThrow();
  expect(fake).not.toHaveBeenCalled();
  for (const step of steps) expect(await checkSetup(db, owner, phone, step, origin)).toMatchObject({ ok: true });
  expect(fake.mock.calls.filter(([, init]) => init.method === "DELETE").map(([url]) => new URL(url).searchParams.get("id"))).toEqual(["test-only"]);
  expect((await checkSetup(db, owner, phone, "message", origin)).detail).toContain("60 seconds");
  approved = false;
  expect((await checkSetup(db, owner, phone, "message", origin)).ok).toBe(false);
  expect(fake.mock.calls.filter(([url]) => url.endsWith("/messages")).map(([, init]) => JSON.parse(String(init.body)).to)).toEqual(["91" + phone]);
});

it("recovers an interrupted link, moves the owned broadcast and warns before class on quota and revoked access", async () => {
  local();
  vi.stubEnv("WHATSAPP_TOKEN", "");
  let failure = "";
  const fake = vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url);
    if (u.pathname === "/token") return failure === "expired" ? new Response(null, { status: 401 }) : Response.json({ access_token: "local" });
    if (failure) return Response.json({ error: { errors: [{ reason: failure }] } }, { status: 403 });
    if (u.pathname.endsWith("/liveBroadcasts") && init.method === "POST") return Response.json({ id: "abcdefghijk", status: { privacyStatus: "unlisted" }, contentDetails: { enableEmbed: true } });
    return Response.json({ id: "local" });
  });
  vi.stubGlobal("liveProviderFixture", fake);
  const id = await createRoom(db, teacher, plan, origin, true);
  const room = await roomFor(db, teacher, id);
  await expect(connectRoom(db, owner, room)).rejects.toThrow();
  await connectRoom(db, teacher, room);
  const at = new Date(+room.plannedAt + 3600000);
  await editLiveRoom(db, teacher, id, { op: "move", at });
  const moved = { message: "", link: { label: "Open the class", href: "/classes/" + id, google: "move" } };
  await finishLiveAction(db, teacher, moved);
  expect(moved.message).toContain("broadcast moved");
  expect(fake.mock.calls.find(([, init]) => init.method === "PUT")?.[1].body).toContain(at.toISOString());
  const tick = async (minutes: number) => {
    const now = new Date(+at - 60000 * minutes);
    await scheduleLive(db, now);
    await scheduleLive(db, now);
    await drain(db, { now });
  };
  failure = "quotaExceeded";
  await tick(9);
  expect(await liveWarning(db, id, at)).toContain("quota");
  expect(JSON.stringify(await bellFeed(db, ids.owner))).toContain("quota");
  expect(JSON.stringify(await bellFeed(db, ids.student))).not.toContain("quota");
  failure = "expired";
  await tick(4);
  expect(await liveWarning(db, id, at)).toContain("Connect again");
  await tick(-2);
  expect((await db.select().from(notificationEvents)).filter(r => r.title === "Starting soon · " + plan.title)).toHaveLength(1);
  await editLiveRoom(db, teacher, id, { op: "cancel" });

  failure = "";
  const immediate = await createRoom(db, teacher, { ...plan, time: "" }, origin, true);
  const open = { message: "", link: { label: "Open the class", href: "/classes/" + immediate, google: "open" } };
  await finishLiveAction(db, teacher, open);
  expect(open.message).toContain("Students can join now");
  expect((await roomFor(db, teacher, immediate)).startedAt).toBeTruthy();
  await roomCommand(db, teacher, immediate, { type: "end", recording: "" }, true);
});

it("fails closed on a deployed scheduler and retires a forgotten idle room only once", async () => {
  expect(cronAuthorized(null, "", true)).toBe(false);
  expect(cronAuthorized("Bearer wrong", "local", true)).toBe(false);
  expect(cronAuthorized("Bearer local", "local", true)).toBe(true);
  const id = await createRoom(db, teacher, { ...plan, time: "", link: "abcdefghijk" });
  const at = new Date(Date.now() + 100 * 60000);
  await scheduleLive(db, at);
  await drain(db, { now: at });
  expect(JSON.stringify(await bellFeed(db, ids.owner))).toContain("Still open");
  await db.update(users).set({ active: false }).where(eq(users.id, teacher.userId));
  const later = new Date(+at + 5 * 3600000);
  await scheduleLive(db, later);
  await drain(db, { now: later });
  await scheduleLive(db, later);
  await db.update(users).set({ active: true }).where(eq(users.id, teacher.userId));
  expect((await roomFor(db, teacher, id)).endedAt).toBeTruthy();
  await expect(roomCommand(db, teacher, id, { type: "start" })).rejects.toThrow();
  expect(await db.$count(liveClasses, eq(liveClasses.id, id))).toBe(1);
});
