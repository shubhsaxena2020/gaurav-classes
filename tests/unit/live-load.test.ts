import { expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { enrolments, livePresence, students, users } from "@/db/schema";
import { clientId } from "@/lib/client-id";
import { todayIST } from "@/lib/money";
import { createRoom } from "@/server/live-classes";
import { roomCommand } from "@/server/live-room";
import { makeScope } from "@/server/scope";
import { beatViewers, holdMs, studentUpdate } from "@/server/live-wait";
import { bellFeed } from "@/server/notifications";

it.runIf(process.env.LIVE_LOAD === "1")("measures a 200-student class in isolated Postgres", async () => {
  const db = await createTestDb("multi");
  const batchId = ids.batchGnMaths10;
  const teacher = makeScope({ id: ids.teacherMath, name: "Teacher", role: "teacher", branchIds: [ids.geeta] });
  const group = Array.from({ length: 200 }, (_, i) => ({ id: clientId(), userId: clientId(), branchId: ids.geeta,
    name: "Learner" + (i + 1) + " Demo", phone: String(8100000000 + i) }));
  await db.insert(users).values(group.map(r => ({ id: r.userId, name: r.name, phone: r.phone, role: "student" as const, passwordHash: "disabled" })));
  await db.insert(students).values(group);
  await db.insert(enrolments).values(group.map(r => ({ studentId: r.id, branchId: r.branchId, batchId, joinedOn: todayIST() })));
  const clients = group.map(r => makeScope({ id: r.userId, name: r.name, role: "student", branchIds: [r.branchId] }));
  const id = await createRoom(db, teacher, { batchId, source: "youtube", link: "abcdefghijk", title: "Group lesson" });
  const sync = { type: "sync", heartbeat: true, after: 0 } as const;
  const query = vi.spyOn((db as unknown as { $client: { query: (...args: unknown[]) => unknown } }).$client, "query");
  const bytes = (r: unknown) => Buffer.byteLength(JSON.stringify(r));
  await db.insert(livePresence).values(group.map(g => ({ userId: g.userId, branchId: g.branchId, classId: id })));
  query.mockClear();
  const full = await roomCommand(db, clients[0], id, sync);
  console.log("legacy sync", bytes(full), "bytes, SQL", query.mock.calls.length, "people", full?.people?.length);
  expect(full?.people).toHaveLength(200);
  query.mockClear();
  const bell = await bellFeed(db, clients[0].userId);
  console.log("bell", bytes(bell), "bytes, SQL", query.mock.calls.length);
  query.mockRestore();
  await db.delete(livePresence).where(eq(livePresence.classId, id));
  const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
  const run = (i: number, version = "") => studentUpdate(db, clients[i], id, { ...sync, version }, new AbortController().signal);
  const t = Date.now();
  const joined = await Promise.all(clients.map(async (_, i) => {
    await delay(i * 70);
    return run(i);
  }));
  console.log("200 joins (ms)", Date.now() - t, "response bytes", joined.reduce((n, r) => n + bytes(r), 0));
  expect(joined.every(r => r?.status === "live")).toBe(true);
  const pollId = clientId();
  await roomCommand(db, teacher, id, { type: "poll", question: "One plus two?", options: ["1","2","3","4"], correct: "C", clientId: pollId });
  const doubts = clients.slice(0, 40).map((_, i) => ({ type: "chat" as const, kind: "doubt" as const, text: "Question " + i, clientId: clientId() }));
  const vote = { type: "vote" as const, pollId, vote: "C" as const };
  const send = async (i: number) => {
    await roomCommand(db, clients[i], id, vote);
    if (i < 40) await roomCommand(db, clients[i], id, doubts[i]);
  };
  const beat = () => beatViewers(db, id, clients.map(c => c.userId));
  await beat();
  const chatStart = Date.now();
  await Promise.all(doubts.map(async (doubt,i) => {
    await delay(200 * i);
    await roomCommand(db, clients[i], id, doubt);
  }));
  console.log("40 doubts (ms)", Date.now() - chatStart);
  await beat();
  const start = Date.now();
  const hostTimes: number[] = [];
  const host = async () => {
    for (let i = 0; i < 4; i++) {
      await delay(1500);
      if (i === 2) await beat();
      const begin = Date.now();
      await roomCommand(db, teacher, id, sync);
      hostTimes.push(Date.now() - begin);
    }
  };
  await Promise.all([...clients.map(async (_, i) => { await delay(35 * i); await roomCommand(db, clients[i], id, vote); }), host()]);
  console.log("200 votes (ms)", Date.now() - start, "host reads (ms)", hostTimes);
  // Simulate two minutes with no beats, then replay lost acknowledgements.
  await db.update(livePresence).set({ seenAt: sql`now() - interval '2 minutes'` }).where(eq(livePresence.classId, id));
  await Promise.all(clients.map(async (_, i) => { await delay((i * 397) % 1800); await run(i); await send(i); }));
  await beat();
  const final = await roomCommand(db, teacher, id, sync);
  expect(final?.poll?.counts).toEqual([0, 0, 200, 0]);
  expect(final?.messages?.filter(x => x.kind === "doubt")).toHaveLength(40);
  expect(new Set(final?.messages?.map(x => x.text)).size).toBe(40);
  const presence = await db.select().from(livePresence).where(eq(livePresence.classId, id));
  expect(presence.filter(p => p.userId !== teacher.userId)).toHaveLength(200);
  expect(presence.every(p => p.elapsedMs < 120000)).toBe(true);
  const first = await run(0);
  if (!first || !("version" in first)) throw Error("Missing room cursor");
  const idle = { status: "live", updates: [], version: first.version, bell, changed: false };
  const delta = await run(1, "old/" + first.version.split("/").at(-1));
  expect(delta).toMatchObject({ poll: { vote: "C", counts: [] } });
  expect(delta && "people" in delta && delta.people).toBeUndefined();
  console.log("busy student, host, idle, change bytes", bytes(first), bytes(final), bytes(idle), bytes(delta));
  console.log("90 minutes", simulate(bytes(first), bytes(final), bytes(idle), bytes(bell), bytes(delta)));
  const held = (async () => {
    let version = first.version;
    for (let i = 0; i < 5; i++) {
      const update = await run(0, version);
      if (!update || !("version" in update)) throw Error("Missing update");
      if ("poll" in update && update.poll?.closed) return update;
      version = update.version;
    }
  })();
  await delay(4500);
  await roomCommand(db, teacher, id, { type: "closePoll", pollId });
  expect(await held).toMatchObject({ poll: { closed: true, counts: [0,0,200,0] } });
}, 300000);

// Virtual clock in milliseconds. Count requests started, including waits interrupted by a write or outage.
function simulate(busy: number, teacher: number, idle: number, bell: number, delta: number) {
  let seed = 23;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const changes = [
    ...Array.from({ length: 10 }, (_, i) => 3000 * (i + 1)), // arrival groups
    ...Array.from({ length: 20 }, (_, i) => 600000 + 3000 * i), // 40 doubts
    1200000, 1221000, 2823000, 5400000, // poll, close, return and end
  ];
  let waits = 0, snapshots = 0, quiet = 0, writes = 0, partial = 0;
  for (let i = 0; i < 200; i++) {
    let at = i * 150;
    // Initial sync, plus a new full read after the two-minute outage.
    snapshots += 2;
    for (let j = 0; j < 200 && at < 5400000; j++) {
      waits++;
      const next = changes.find(t => t > at) ?? Infinity;
      const until = at + Math.ceil(holdMs(random()) / 3000) * 3000;
      if (Math.min(until, next) >= 2700000 && at < 2700000) {
        at = 2820000 + random() * 1800;
        continue;
      }
      if (next <= until) {
        if (next >= 600000 && next <= 1221000) partial++;
        snapshots++;
        at = next + random() * 1800;
      }
      else { quiet++; at = until; }
      at += 300 + random() * 1200;
    }
    // Each queued submission interrupts a wait, syncs before and after, and posts once.
    writes += i < 40 ? 2 : 1;
  }
  const student = waits + 400 + 3 * writes;
  const host = 1800 + 270 + 4;
  return { waits, snapshots, partial, quiet, writes, student, host, total: student + host,
    bytes: (snapshots - partial + 2 * writes) * busy + partial * delta + quiet * idle + writes * 2 + 1804 * teacher + 270 * bell };
}
