/**
 * Phase F: background jobs, web push and retention. The push transport is always a mock; nothing here talks to a push service.
 * (Two drains racing on a real Postgres are tested in pg-concurrency.test.ts.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent } from "@/server/students";
import { createBatch } from "@/server/academic";
import { addSlot } from "@/server/timetable";
import { linkParent } from "@/server/parents";
import { issueStudentLogin } from "@/server/student-login";
import { cancelOccurrence, ensureOccurrences } from "@/server/occurrences";
import { createAnnouncement } from "@/server/announcements";
import { publishClosure } from "@/server/closures";
import { applyBulk } from "@/server/bulk";
import { markRead } from "@/server/notifications";
import { claimJobs, drain, enqueue, registerJob, retryDelaySeconds } from "@/server/jobs";
import { drainAll, dailyTick } from "@/server/drain";
import { PUSH_MAX_ATTEMPTS, MAX_DEVICES_PER_USER, pushEnabled, removeSubscription, saveSubscription, setPushTransport, validEndpoint, type PushOutcome, type PushTransport } from "@/server/push";
import { RETENTION, runRetention } from "@/server/retention";
import { systemOverview } from "@/server/system";
import { canAccessPath } from "@/lib/permissions";
import { UserError } from "@/lib/errors";
import { addDays, todayIST } from "@/lib/money";

let db: DB;
let adminGeeta: Scope;
const today = todayIST();
let seq = 0;
const DAY = 86_400_000;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("user missing");
  return makeScope(u);
}
function sunday(n: number) {
  let d = addDays(today, 7);
  while ((new Date(`${d}T00:00:00Z`).getUTCDay() || 7) !== 7) d = addDays(d, 1);
  return addDays(d, 7 * n);
}
async function teacher(name: string) {
  seq++;
  const [u] = await db.insert(s.users).values({ role: "teacher", name, phone: `97${String(10000000 + seq)}`, passwordHash: "x" }).returning();
  await db.insert(s.userBranches).values({ userId: u.id, branchId: DEMO_IDS.geeta });
  return u.id;
}

/** A Sunday batch with one student who has a login and a parent with a login (so two people, each of whom can own devices). */
async function family(opts: { teacherId?: string; start?: string; end?: string } = {}) {
  seq++;
  const t = opts.teacherId ?? (await teacher(`PF Teacher ${seq}`));
  const batch = await createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: `PF Batch ${seq}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [t] });
  await addSlot(db, adminGeeta, { batchId: batch.id, weekday: 7, start: opts.start ?? "05:00", end: opts.end ?? "06:00", room: `PF-${seq}`, teacherId: t, subject: "PF" });
  const st = await createStudent(db, adminGeeta, { branchId: DEMO_IDS.geeta, name: `PF Student ${seq}`, phone: `9${String(800000000 + seq)}`, guardianName: "G", guardianPhone: `9${String(810000000 + seq)}`, className: "", school: "" });
  await enrolStudent(db, adminGeeta, { studentId: st.id, batchId: batch.id, joinedOn: addDays(today, -30) });
  await issueStudentLogin(db, adminGeeta, st.id, "Secret@123");
  const [row] = await db.select({ u: s.students.userId }).from(s.students).where(eq(s.students.id, st.id));
  const parent = (await linkParent(db, adminGeeta, st.id, { name: `PF Parent ${seq}`, phone: `92${String(10000000 + seq)}`, password: "Secret@123" })).parentId;
  return { batchId: batch.id, studentId: st.id, studentUser: row.u!, parent, teacher: t, seq };
}

let epCount = 0;
/** A subscription that passes validation. */
const sub = (n = ++epCount) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}`, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: `tBHItJI5svbpez7KI4CCXg${n}`.slice(0, 22) } });
const subscribe = async (userId: string, n?: number) => {
  const x = sub(n);
  await saveSubscription(db, userId, x);
  return x.endpoint;
};

type Sent = { endpoint: string; payload: { title: string; body: string; url: string; tag: string } };
let sent: Sent[] = [];
let respond: (endpoint: string) => PushOutcome = () => ({ ok: true });
const mock: PushTransport = async (t, payload) => {
  const out = respond(t.endpoint);
  if (out.ok) sent.push({ endpoint: t.endpoint, payload: JSON.parse(payload) });
  return out;
};

const jobsOf = (kind: string) => db.select().from(s.jobs).where(eq(s.jobs.kind, kind));
const pendingPush = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(s.jobs).where(and(eq(s.jobs.kind, "push"), eq(s.jobs.status, "queued"))))[0].n;
const count = async (table: Parameters<DB["select"]>[0] extends never ? never : any) => (await db.select({ n: sql<number>`count(*)::int` }).from(table))[0].n as number; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  db = await createTestDb(true);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
}, 120_000);

beforeEach(() => {
  process.env.VAPID_PUBLIC_KEY = "BPublicKeyForTestsOnly";
  process.env.VAPID_PRIVATE_KEY = "private-key-for-tests-only";
  process.env.VAPID_SUBJECT = "mailto:test@example.com";
  sent = [];
  respond = () => ({ ok: true });
  setPushTransport(mock);
});
afterAll(() => {
  setPushTransport();
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_SUBJECT;
});

// ------------------------------------------------------------------------------------------------
describe("job queue", () => {
  it("a keyed job exists once however often it is enqueued; unkeyed jobs are all kept", async () => {
    expect(await enqueue(db, { kind: "noop", key: "k-once" })).toBe(true);
    expect(await enqueue(db, { kind: "noop", key: "k-once" })).toBe(false);
    await enqueue(db, { kind: "noop" });
    await enqueue(db, { kind: "noop" });
    const rows = await jobsOf("noop");
    expect(rows.filter((r) => r.key === "k-once")).toHaveLength(1);
    expect(rows.filter((r) => r.key === null)).toHaveLength(2);
  });

  it("a due job is claimed once; a job in the future waits; a claim marks it running and counts the attempt", async () => {
    await enqueue(db, { kind: "claim-test", key: "c-due" });
    await enqueue(db, { kind: "claim-test", key: "c-later", runAfter: new Date(Date.now() + 3600_000) });
    const a = await claimJobs(db, 50);
    const mine = a.filter((j) => j.kind === "claim-test");
    expect(mine.map((j) => j.key)).toEqual(["c-due"]);
    expect(mine[0].attempts).toBe(1);
    expect((await claimJobs(db, 50)).filter((j) => j.kind === "claim-test")).toHaveLength(0); // already running
    const [row] = await db.select().from(s.jobs).where(eq(s.jobs.key, "c-due"));
    expect(row.status).toBe("running");
  });

  it("a worker that died is taken over after the lease, and the takeover counts as an attempt", async () => {
    await enqueue(db, { kind: "lease-test", key: "l1" });
    const first = (await claimJobs(db, 50)).find((j) => j.key === "l1")!;
    expect(first.attempts).toBe(1);
    expect((await claimJobs(db, 50, new Date(Date.now() + 60_000))).filter((j) => j.key === "l1")).toHaveLength(0); // lease still held
    const again = (await claimJobs(db, 50, new Date(Date.now() + 11 * 60_000))).find((j) => j.key === "l1")!;
    expect(again.attempts).toBe(2);
    expect(again.lockToken).not.toBe(first.lockToken);
  });

  it("a failing job is retried with a growing delay and ends as failed at the cap, with the error kept", async () => {
    let calls = 0;
    registerJob("always-fails", async () => {
      calls++;
      throw new Error("boom");
    });
    await enqueue(db, { kind: "always-fails", key: "f1", maxAttempts: 3 });
    let now = new Date();
    const states: string[] = [];
    for (let i = 0; i < 5; i++) {
      await drain(db, { now });
      const [r] = await db.select().from(s.jobs).where(eq(s.jobs.key, "f1"));
      states.push(`${r.status}:${r.attempts}`);
      now = new Date(now.getTime() + 3600_000);
    }
    expect(states).toEqual(["queued:1", "queued:2", "failed:3", "failed:3", "failed:3"]);
    expect(calls).toBe(3);
    const [r] = await db.select().from(s.jobs).where(eq(s.jobs.key, "f1"));
    expect(r.lastError).toBe("boom");
    expect(r.finishedAt).not.toBeNull();
    expect(retryDelaySeconds(1)).toBeLessThan(retryDelaySeconds(2));
  });

  it("a retry waits for its delay", async () => {
    registerJob("fails-once", async (_db, job) => {
      if (job.attempts === 1) throw new Error("first time");
    });
    await enqueue(db, { kind: "fails-once", key: "fo1" });
    const t0 = new Date();
    await drain(db, { now: t0 });
    await drain(db, { now: new Date(t0.getTime() + 5_000) }); // before the 30 s delay: nothing
    expect((await db.select().from(s.jobs).where(eq(s.jobs.key, "fo1")))[0].status).toBe("queued");
    await drain(db, { now: new Date(t0.getTime() + 40_000) });
    const [r] = await db.select().from(s.jobs).where(eq(s.jobs.key, "fo1"));
    expect(r).toMatchObject({ status: "done", attempts: 2, lastError: "" });
  });

  it("'again' re-queues without counting a failure; an unknown kind is failed, not looped on", async () => {
    let runs = 0;
    registerJob("two-parts", async () => (++runs < 2 ? { again: 10 } : { result: { runs } }));
    await enqueue(db, { kind: "two-parts", key: "tp1", maxAttempts: 1 });
    await enqueue(db, { kind: "nobody-handles-this", key: "nh1" });
    const t0 = new Date();
    await drain(db, { now: t0 });
    expect((await db.select().from(s.jobs).where(eq(s.jobs.key, "tp1")))[0]).toMatchObject({ status: "queued", attempts: 0 });
    await drain(db, { now: new Date(t0.getTime() + 11_000) });
    expect((await db.select().from(s.jobs).where(eq(s.jobs.key, "tp1")))[0]).toMatchObject({ status: "done", result: { runs: 2 } });
    expect((await db.select().from(s.jobs).where(eq(s.jobs.key, "nh1")))[0]).toMatchObject({ status: "failed" });
  });

  it("a finished job is not run again by a second drain (running twice changes nothing)", async () => {
    let runs = 0;
    registerJob("once-only", async () => void runs++);
    await enqueue(db, { kind: "once-only", key: "oo1" });
    await drain(db);
    await drain(db);
    await drain(db);
    expect(runs).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------
describe("push subscriptions", () => {
  it("validates the endpoint (known https push services only) and the keys", async () => {
    const f = await family();
    expect(validEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(validEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    expect(validEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(validEndpoint("https://wns2-pn1p.notify.windows.com/?token=x")).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://evil.example.com/x", "https://169.254.169.254/latest", "https://fcm.googleapis.com.evil.com/x", "https://user:pw@fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "javascript:alert(1)", "not a url"]) {
      expect(validEndpoint(bad), bad).toBe(false);
    }
    const ok = sub();
    await expect(saveSubscription(db, f.studentUser, { ...ok, endpoint: "https://evil.example.com/x" })).rejects.toThrow(UserError);
    await expect(saveSubscription(db, f.studentUser, { endpoint: ok.endpoint, keys: { p256dh: "short", auth: ok.keys.auth } })).rejects.toThrow(UserError);
    await expect(saveSubscription(db, f.studentUser, { endpoint: ok.endpoint })).rejects.toThrow(UserError);
    await saveSubscription(db, f.studentUser, ok);
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.userId, f.studentUser))).toHaveLength(1);
  });

  it("saving the same device twice keeps one row; another login on that browser takes the device over; removal is own-device only", async () => {
    const f = await family();
    const x = sub();
    await saveSubscription(db, f.studentUser, x);
    await saveSubscription(db, f.studentUser, x);
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, x.endpoint))).toHaveLength(1);
    await saveSubscription(db, f.parent, x);
    expect((await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, x.endpoint)))[0].userId).toBe(f.parent);
    await removeSubscription(db, f.studentUser, x.endpoint); // not theirs any more
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, x.endpoint))).toHaveLength(1);
    await removeSubscription(db, f.parent, x.endpoint);
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, x.endpoint))).toHaveLength(0);
  });

  it("a person keeps at most the newest MAX_DEVICES_PER_USER devices", async () => {
    const f = await family();
    for (let i = 0; i < MAX_DEVICES_PER_USER + 3; i++) {
      await subscribe(f.studentUser);
      await new Promise((r) => setTimeout(r, 2));
    }
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.userId, f.studentUser))).toHaveLength(MAX_DEVICES_PER_USER);
  });

  it("push is off without the VAPID variables", () => {
    expect(pushEnabled()).toBe(true);
    delete process.env.VAPID_PRIVATE_KEY;
    expect(pushEnabled()).toBe(false);
    process.env.VAPID_PRIVATE_KEY = "private-key-for-tests-only";
    delete process.env.VAPID_SUBJECT;
    expect(pushEnabled()).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------
describe("push delivery", () => {
  it("a change enqueues one job in the same transaction; when push is off nothing is enqueued", async () => {
    const f = await family();
    await ensureOccurrences(db, { from: sunday(0), to: sunday(0) });
    const [o1] = await db.select().from(s.timetableOccurrences).where(and(eq(s.timetableOccurrences.batchId, f.batchId), eq(s.timetableOccurrences.date, sunday(0))));
    const before = (await jobsOf("push")).length;
    const r = await cancelOccurrence(db, adminGeeta, { occurrenceId: o1.id, reasonCode: "illness" });
    const [ev] = await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.exceptionId, r.exceptionId));
    const rows = await jobsOf("push");
    expect(rows.length - before).toBe(1);
    expect(rows.find((j) => j.key === `push:${ev.id}`)).toBeTruthy();

    delete process.env.VAPID_SUBJECT;
    const g = await family();
    await ensureOccurrences(db, { from: sunday(1), to: sunday(1) });
    const [o2] = await db.select().from(s.timetableOccurrences).where(and(eq(s.timetableOccurrences.batchId, g.batchId), eq(s.timetableOccurrences.date, sunday(1))));
    await cancelOccurrence(db, adminGeeta, { occurrenceId: o2.id, reasonCode: "illness" });
    expect((await jobsOf("push")).length - before).toBe(1); // still just the first
  });

  it("a refused change leaves no job behind", async () => {
    const f = await family();
    const before = (await jobsOf("push")).length;
    await expect(cancelOccurrence(db, adminGeeta, { occurrenceId: "00000000-0000-4000-8000-000000000000", reasonCode: "illness" })).rejects.toThrow();
    expect((await jobsOf("push")).length).toBe(before);
    expect(f.batchId).toBeTruthy();
  });

  it("one push per device: two devices for one person get two, a person with none gets none, and the content is the notice", async () => {
    const f = await family();
    const d1 = await subscribe(f.studentUser);
    const d2 = await subscribe(f.studentUser);
    const d3 = await subscribe(f.parent);
    await ensureOccurrences(db, { from: sunday(2), to: sunday(2) });
    const [o] = await db.select().from(s.timetableOccurrences).where(and(eq(s.timetableOccurrences.batchId, f.batchId), eq(s.timetableOccurrences.date, sunday(2))));
    await cancelOccurrence(db, adminGeeta, { occurrenceId: o.id, reasonCode: "illness" });
    sent = [];
    await drainAll(db);
    const mine = sent.filter((x) => [d1, d2, d3].includes(x.endpoint));
    expect(mine.map((x) => x.endpoint).sort()).toEqual([d1, d2, d3].sort());
    expect(mine[0].payload).toMatchObject({ title: "Class cancelled", url: "/inbox" });
    expect(mine[0].payload.body).toContain("Reason: Illness");
    // Running the drain again, or the same job again, sends nothing more.
    await db.update(s.jobs).set({ status: "queued", runAfter: new Date() }).where(eq(s.jobs.kind, "push"));
    sent = [];
    await drainAll(db);
    expect(sent.filter((x) => [d1, d2, d3].includes(x.endpoint))).toHaveLength(0);
  });

  it("a bulk change that wrote two notices sends ONE push per device, and says how many", async () => {
    const t = await teacher("PF Bulk Teacher");
    const b1 = await family({ teacherId: t, start: "05:00" });
    const b2 = await family({ teacherId: t, start: "07:00", end: "08:00" });
    // The student of the first batch also attends the second: two events for them, one device.
    await enrolStudent(db, adminGeeta, { studentId: b1.studentId, batchId: b2.batchId, joinedOn: addDays(today, -30) });
    const dev = await subscribe(b1.studentUser);
    const devParent = await subscribe(b2.parent);
    const eventsBefore = await count(s.notificationEvents);
    await applyBulk(db, adminGeeta, { branchId: DEMO_IDS.geeta, mode: "shift", teacherId: t, dateFrom: sunday(4), dateTo: sunday(4), dayOffset: 1, reasonCode: "teacher_leave" });
    expect((await count(s.notificationEvents)) - eventsBefore).toBe(2); // one notice per affected batch
    const pushJobs = (await jobsOf("push")).filter((j) => (j.payload as { eventIds: string[] }).eventIds.length === 2);
    expect(pushJobs).toHaveLength(1); // one job for the whole bulk change
    sent = [];
    await drainAll(db);
    const forDev = sent.filter((x) => x.endpoint === dev);
    expect(forDev).toHaveLength(1);
    expect(forDev[0].payload.title).toBe("2 updates for you");
    const forParent = sent.filter((x) => x.endpoint === devParent);
    expect(forParent).toHaveLength(1); // the second batch's parent sees only that batch's notice
    expect(forParent[0].payload.title).not.toMatch(/updates/);
  });

  it("a closure and an announcement each push once per device", async () => {
    const f = await family();
    const dev = await subscribe(f.studentUser);
    const d = sunday(5);
    await publishClosure(db, adminGeeta, { branchId: DEMO_IDS.geeta, title: "Holi", kind: "holiday", dateFrom: d, dateTo: d });
    await createAnnouncement(db, adminGeeta, { target: "batch", branchId: DEMO_IDS.geeta, batchId: f.batchId, title: "Bring your books", body: "Tomorrow", pinned: false });
    sent = [];
    await drainAll(db);
    const mine = sent.filter((x) => x.endpoint === dev).map((x) => x.payload.title);
    expect(mine.sort()).toEqual(["Bring your books", expect.stringContaining("Holi")].sort());
  });

  it("people who already read the notice are not pushed", async () => {
    const f = await family();
    const dev = await subscribe(f.studentUser);
    await createAnnouncement(db, adminGeeta, { target: "batch", branchId: DEMO_IDS.geeta, batchId: f.batchId, title: "Already read", body: "xx", pinned: false });
    await markRead(db, f.studentUser, "all");
    sent = [];
    await drainAll(db);
    expect(sent.filter((x) => x.endpoint === dev)).toHaveLength(0);
  });

  it("404 and 410 remove the device (and its delivery rows); other devices still get theirs", async () => {
    const f = await family();
    const gone = await subscribe(f.studentUser);
    const alive = await subscribe(f.parent);
    respond = (e) => (e === gone ? { ok: false, status: 410, message: "Gone" } : { ok: true });
    await createAnnouncement(db, adminGeeta, { target: "batch", branchId: DEMO_IDS.geeta, batchId: f.batchId, title: "Gone test", body: "xx", pinned: false });
    await drainAll(db);
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, gone))).toHaveLength(0);
    expect(sent.some((x) => x.endpoint === alive)).toBe(true);
    // 404 too.
    const gone2 = await subscribe(f.studentUser);
    respond = (e) => (e === gone2 ? { ok: false, status: 404, message: "Not found" } : { ok: true });
    await createAnnouncement(db, adminGeeta, { target: "batch", branchId: DEMO_IDS.geeta, batchId: f.batchId, title: "Gone test 2", body: "xx", pinned: false });
    await drainAll(db);
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, gone2))).toHaveLength(0);
  });

  it("a failing push is retried up to the limit and then given up on; the device is marked, others unaffected", async () => {
    const f = await family();
    const bad = await subscribe(f.studentUser);
    const good = await subscribe(f.parent);
    let tries = 0;
    respond = (e) => {
      if (e !== bad) return { ok: true };
      tries++;
      return { ok: false, status: 503, message: "Service Unavailable" };
    };
    await createAnnouncement(db, adminGeeta, { target: "batch", branchId: DEMO_IDS.geeta, batchId: f.batchId, title: "Retry test", body: "xx", pinned: false });
    let now = new Date();
    const key = `push:${(await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.title, "Retry test")))[0].id}`;
    const statuses: string[] = [];
    for (let i = 0; i < 6; i++) {
      await drain(db, { now });
      const [dl] = await db.select().from(s.pushDeliveries).innerJoin(s.pushSubscriptions, eq(s.pushSubscriptions.id, s.pushDeliveries.subscriptionId)).where(and(eq(s.pushDeliveries.groupKey, key), eq(s.pushSubscriptions.endpoint, bad)));
      statuses.push(`${dl.push_deliveries.status}:${dl.push_deliveries.attempts}`);
      now = new Date(now.getTime() + 5 * 60_000);
    }
    expect(statuses).toEqual(["pending:1", "pending:2", "failed:3", "failed:3", "failed:3", "failed:3"]);
    expect(tries).toBe(PUSH_MAX_ATTEMPTS);
    expect(sent.filter((x) => x.endpoint === good)).toHaveLength(1); // the good device was pushed once, not once per retry
    const [sb] = await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, bad));
    expect(sb.failures).toBe(1);
    const [job] = await db.select().from(s.jobs).where(eq(s.jobs.key, key));
    expect(job.status).toBe("done");
  });

  it("a transport that throws counts as a failed attempt, not a crashed job", async () => {
    const f = await family();
    await subscribe(f.studentUser);
    setPushTransport(async () => {
      throw new Error("socket hang up");
    });
    await createAnnouncement(db, adminGeeta, { target: "batch", branchId: DEMO_IDS.geeta, batchId: f.batchId, title: "Throws", body: "xx", pinned: false });
    const sum = await drain(db, { now: new Date() });
    expect(sum.retried).toBe(0);
    const ev = (await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.title, "Throws")))[0];
    const [dl] = await db.select().from(s.pushDeliveries).where(eq(s.pushDeliveries.groupKey, `push:${ev.id}`));
    expect(dl).toMatchObject({ status: "pending", attempts: 1 });
    expect(dl.lastError).toContain("socket hang up");
  });

  it("no devices: the job still finishes cleanly", async () => {
    const f = await family();
    await createAnnouncement(db, adminGeeta, { target: "batch", branchId: DEMO_IDS.geeta, batchId: f.batchId, title: "Nobody subscribed", body: "xx", pinned: false });
    await drainAll(db);
    const ev = (await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.title, "Nobody subscribed")))[0];
    expect((await db.select().from(s.jobs).where(eq(s.jobs.key, `push:${ev.id}`)))[0].status).toBe("done");
  });
});

// ------------------------------------------------------------------------------------------------
describe("retention", () => {
  const at = (days: number) => new Date(Date.now() + days * DAY);

  /** An announcement event, backdated by ageDays, with n recipient rows (the first readFirst already opened). Everything is judged against the real clock, so other tests' fresh rows are never in range. */
  async function eventWithRows(title: string, n: number, readFirst: number, ageDays: number) {
    const [ev] = await db.insert(s.notificationEvents).values({ kind: "announcement", branchId: DEMO_IDS.geeta, title, body: "", createdAt: new Date(Date.now() - ageDays * DAY) }).returning();
    const users = await db.select({ id: s.users.id }).from(s.users).limit(n);
    await db.insert(s.notificationRecipients).values(users.map((u, i) => ({ eventId: ev.id, role: "parent" as const, userId: u.id, studentId: null, branchId: DEMO_IDS.geeta, readAt: i < readFirst ? new Date() : null })));
    return { id: ev.id, n: users.length };
  }
  const rowsOf = (eventId: string) => db.select().from(s.notificationRecipients).where(eq(s.notificationRecipients.eventId, eventId));
  const eventExists = async (id: string) => (await db.select().from(s.notificationEvents).where(eq(s.notificationEvents.id, id))).length === 1;

  it("removes read notifications after 90 days, unread after 180, exactly those", async () => {
    const young = await eventWithRows("Retention young", 6, 3, RETENTION.readNotificationDays - 1);
    const mid = await eventWithRows("Retention mid", 6, 2, RETENTION.readNotificationDays + 1);
    const old = await eventWithRows("Retention old", 6, 0, RETENTION.unreadNotificationDays + 1);
    expect([young.n, mid.n, old.n]).toEqual([6, 6, 6]);
    const r = await runRetention(db);
    expect(r.removed.notification_recipients).toBe(2 + 6); // mid's two opened rows, all of old's
    expect(await rowsOf(young.id)).toHaveLength(6); // not yet 90 days: nothing, opened or not
    const midLeft = await rowsOf(mid.id);
    expect(midLeft).toHaveLength(4);
    expect(midLeft.every((x) => x.readAt === null)).toBe(true);
    expect(await rowsOf(old.id)).toHaveLength(0);
  });

  it("removes an event only once it is 90+ days old and has no rows left", async () => {
    const withRows = await eventWithRows("Retention E1", 3, 0, 100); // old but its rows are unread and under 180 days: stays
    const emptyOld = await eventWithRows("Retention E2", 3, 3, 100); // old, all opened: rows go, then the event goes
    const emptyYoung = await eventWithRows("Retention E3", 3, 3, 10); // opened but young: stays whole
    await runRetention(db);
    expect(await eventExists(withRows.id)).toBe(true);
    expect(await rowsOf(withRows.id)).toHaveLength(3);
    expect(await rowsOf(emptyOld.id)).toHaveLength(0);
    expect(await eventExists(emptyOld.id)).toBe(false); // its rows went first, then it had nothing left
    await runRetention(db);
    expect(await eventExists(emptyYoung.id)).toBe(true);
    expect(await rowsOf(emptyYoung.id)).toHaveLength(3);
  });

  it("running it twice changes nothing the second time", async () => {
    const e = await eventWithRows("Retention C", 5, 5, 200);
    const first = await runRetention(db);
    expect(first.removed.notification_recipients).toBeGreaterThanOrEqual(5);
    expect(await rowsOf(e.id)).toHaveLength(0);
    const third = await runRetention(db);
    expect(Object.values(third.removed).every((n) => n === 0)).toBe(true);
    expect(third.again).toBe(false);
  });

  it("works in chunks: a small chunk leaves the rest and says so; repeating finishes the job", async () => {
    const e = await eventWithRows("Retention D", 6, 6, 120);
    const a = await runRetention(db, { chunk: 4 });
    expect(a.removed.notification_recipients).toBe(4);
    expect(a.again).toBe(true);
    expect(await rowsOf(e.id)).toHaveLength(2);
    const b = await runRetention(db, { chunk: 4 });
    expect(b.removed.notification_recipients).toBe(2);
    expect(await rowsOf(e.id)).toHaveLength(0);
  });

  it("audit log: only the noise allowlist ages out; money, student and every other row stays", async () => {
    const mk = (action: string) => ({ action, entity: "x", entityId: "1", userName: "t" });
    await db.insert(s.auditLog).values(["auth.login", "auth.login_failed", "auth.logout", "attendance.save", "payment.record", "payment.refund", "cash.close", "fee.plan", "feeplan.update", "student.update", "enrolment.create", "backup.export", "timetable.bulk"].map(mk));
    const before = await count(s.auditLog);
    const r = await runRetention(db, { now: at(RETENTION.auditNoiseDays - 1) });
    expect(r.removed.audit_log).toBe(0);
    const r2 = await runRetention(db, { now: at(RETENTION.auditNoiseDays + 5) });
    expect(r2.removed.audit_log).toBeGreaterThanOrEqual(4);
    const left = new Set((await db.select({ a: s.auditLog.action }).from(s.auditLog)).map((x) => x.a));
    for (const keep of ["payment.record", "payment.refund", "cash.close", "feeplan.update", "student.update", "enrolment.create", "backup.export", "timetable.bulk"]) expect(left.has(keep), keep).toBe(true);
    for (const gone of ["auth.login", "auth.login_failed", "auth.logout", "attendance.save"]) expect(left.has(gone), gone).toBe(false);
    expect(before - (await count(s.auditLog))).toBe(r2.removed.audit_log);
  });

  it("never touches money, attendance, timetable, students or announcements, even 20 years on", async () => {
    const tables = { payments: s.payments, refunds: s.refunds, feeInstalments: s.feeInstalments, feePlans: s.feePlans, cashCloses: s.cashCloses, enrolments: s.enrolments, students: s.students, users: s.users, attendanceSheets: s.attendanceSheets, attendanceExceptions: s.attendanceExceptions, attendanceMonthly: s.attendanceMonthly, attendanceSessions: s.attendanceSessions, attendanceMarks: s.attendanceMarks, timetableOccurrences: s.timetableOccurrences, timetableExceptions: s.timetableExceptions, closures: s.closures, bulkChanges: s.bulkChanges, announcements: s.announcements, attempts: s.attempts, attemptAnswers: s.attemptAnswers };
    const before: Record<string, number> = {};
    for (const [k, t] of Object.entries(tables)) before[k] = await count(t);
    expect(before.payments).toBeGreaterThan(0); // the demo data really has money in it
    await runRetention(db, { now: at(365 * 20) });
    for (const [k, t] of Object.entries(tables)) expect(await count(t), k).toBe(before[k]);
  });

  it("content access log (90 days), AI calls, old sessions, push records and dead devices", async () => {
    const [item] = await db.select().from(s.contentItems).limit(1);
    if (item) await db.insert(s.contentAccessLog).values({ branchId: item.branchId, batchId: item.batchId, itemId: item.id, userId: DEMO_IDS.owner, kind: "view" });
    const [u] = await db.select().from(s.users).limit(1);
    await db.insert(s.userSessions).values({ userId: u.id });
    await db.insert(s.aiCalls).values({ branchId: DEMO_IDS.geeta, feature: "x", provider: "p", status: "ok" });
    const f = await family();
    const dead = await subscribe(f.studentUser);
    await db.update(s.pushSubscriptions).set({ failures: RETENTION.deadDeviceFailures }).where(eq(s.pushSubscriptions.endpoint, dead));
    const live = await subscribe(f.parent);
    await db.insert(s.pushDeliveries).values({ groupKey: "old", subscriptionId: (await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, live)))[0].id, title: "t", status: "sent" });

    const soon = await runRetention(db, { now: at(10) });
    expect(soon.removed).toMatchObject({ content_access_log: 0, user_sessions: 0, push_deliveries: 0, ai_calls: 0 });
    expect(soon.removed.push_subscriptions).toBe(1); // the dead device goes whenever the job runs
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, dead))).toHaveLength(0);
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, live))).toHaveLength(1);

    const later = await runRetention(db, { now: at(RETENTION.aiCallDays + 1) });
    expect(later.removed.content_access_log).toBeGreaterThanOrEqual(item ? 1 : 0);
    expect(later.removed.user_sessions).toBeGreaterThanOrEqual(1);
    expect(later.removed.push_deliveries).toBeGreaterThanOrEqual(1);
    expect(later.removed.ai_calls).toBeGreaterThanOrEqual(1);
    expect(await db.select().from(s.pushSubscriptions).where(eq(s.pushSubscriptions.endpoint, live))).toHaveLength(1); // a good device is not purged by age
  });

  it("jobs: done after 7 days, failed after 30, queued and running never", async () => {
    const t0 = new Date();
    await db.insert(s.jobs).values([
      { kind: "x", key: "ret-done", status: "done", finishedAt: t0 },
      { kind: "x", key: "ret-failed", status: "failed", finishedAt: t0 },
      { kind: "x", key: "ret-queued", status: "queued" },
      { kind: "x", key: "ret-running", status: "running", lockedAt: t0 },
    ]);
    const has = async (k: string) => (await db.select().from(s.jobs).where(eq(s.jobs.key, k))).length;
    await runRetention(db, { now: at(RETENTION.jobsDoneDays + 1) });
    expect([await has("ret-done"), await has("ret-failed"), await has("ret-queued"), await has("ret-running")]).toEqual([0, 1, 1, 1]);
    await runRetention(db, { now: at(RETENTION.jobsFailedDays + 1) });
    expect([await has("ret-failed"), await has("ret-queued"), await has("ret-running")]).toEqual([0, 1, 1]);
  });

  it("the daily tick enqueues one retention job per day and the drain runs it once", async () => {
    const now = new Date();
    await dailyTick(db, { now });
    await dailyTick(db, { now });
    const day = now.toISOString().slice(0, 10);
    const rows = (await jobsOf("retention")).filter((j) => j.key === `retention:${day}`);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("done");
    expect(rows[0].result).toBeTruthy();
  });
});

// ------------------------------------------------------------------------------------------------
describe("system overview and access", () => {
  it("reports queue state, push state and table sizes against the 500 MB budget", async () => {
    await enqueue(db, { kind: "overview-test", key: "ov1" });
    const o = await systemOverview(db);
    expect(o.budgetBytes).toBe(500 * 1024 * 1024);
    expect(o.jobs.queued).toBeGreaterThan(0);
    expect(o.tables.length).toBeGreaterThan(10);
    expect(o.tables.every((t) => t.bytes >= 0)).toBe(true);
    expect(o.tables.map((t) => t.name)).toEqual(expect.arrayContaining(["notification_recipients", "audit_log", "payments", "jobs"]));
    expect(o.dbBytes).toBeGreaterThan(0);
    expect(o.pushEnabled).toBe(true);
    expect(o.retention.length).toBeGreaterThan(5);
  });

  it("the System page and its endpoints are for the owner only", () => {
    expect(canAccessPath("super_admin", "/system")).toBe(true);
    for (const r of ["branch_admin", "teacher", "student", "parent"] as const) expect(canAccessPath(r, "/system"), r).toBe(false);
    for (const r of ["teacher", "student", "parent"] as const) expect(canAccessPath(r, "/inbox/alerts"), r).toBe(true);
    for (const r of ["super_admin", "branch_admin"] as const) expect(canAccessPath(r, "/inbox/alerts"), r).toBe(false);
  });
});
