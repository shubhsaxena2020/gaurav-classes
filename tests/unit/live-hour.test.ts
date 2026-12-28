import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { Command, Snapshot } from "@/lib/live";
import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { enrolments, livePresence, students, users } from "@/db/schema";
import { clientId } from "@/lib/client-id";
import { todayIST } from "@/lib/money";
import { createRoom } from "@/server/live-classes";
import { roomCommand } from "@/server/live-room";
import { makeScope } from "@/server/scope";
import { studentUpdate } from "@/server/live-wait";
import { bellFeed } from "@/server/notifications";

// Opt in explicitly. One loopback classroom, no hosted account, encoder or video traffic.
it.runIf(process.env.LIVE_HOUR === "1")("holds 100 students for one hour with a poll, questions and a reconnect", async () => {
  const db = await createTestDb("multi");
  const batchId = ids.batchGnMaths10;
  const teacher = makeScope({ id: ids.teacherMath, name: "Teacher", role: "teacher", branchIds: [ids.geeta] });
  const group = Array.from({ length: 100 }, (_, i) => ({ id: clientId(), userId: clientId(), branchId: ids.geeta,
    name: "Learner" + (i + 1) + " Demo", phone: String(8100000000 + i) }));
  await db.insert(users).values(group.map(r => ({ id: r.userId, name: r.name, phone: r.phone, role: "student" as const, passwordHash: "disabled" })));
  await db.insert(students).values(group);
  await db.insert(enrolments).values(group.map(r => ({ studentId: r.id, branchId: r.branchId, batchId, joinedOn: todayIST() })));
  const clients = group.map(r => makeScope({ id: r.userId, name: r.name, role: "student", branchIds: [r.branchId] }));
  const id = await createRoom(db, teacher, { batchId, source: "youtube", link: "abcdefghijk", title: "Group lesson" });
  const sync = { type: "sync", heartbeat: true, after: 0 } as const;
  const counts = { sync: 0, wait: 0, host: 0, bell: 0, write: 0, aborted: 0, retries: 0, errors: 0 };
  const initial = process.memoryUsage.rss();
  let peak = initial, memory = 0, held = 0, active = 0, concurrent = 0, bytes = 0, teacherBytes = 0;
  const server = createServer(async (req, res) => {
    const i = Number(req.url?.slice(1));
    const scope = i === clients.length ? teacher : clients[i];
    const body: Buffer[] = [];
    for await (const chunk of req) body.push(chunk);
    const cmd: Command | { type: "bell" } = JSON.parse(Buffer.concat(body).toString());
    const waiting = cmd.type === "sync" && !!cmd.version;
    const controller = new AbortController();
    res.on("close", () => { if (!res.writableEnded) controller.abort(); });
    const start = performance.now();
    if (waiting) concurrent = Math.max(concurrent, ++active);
    const kind = cmd.type === "bell" ? "bell" : scope === teacher ? "host" : cmd.type !== "sync" ? "write" : waiting ? "wait" : "sync";
    counts[kind]++;
    try {
      const result = cmd.type === "bell" ? await bellFeed(db, teacher.userId)
        : cmd.type === "sync" && scope !== teacher ? await studentUpdate(db, scope, id, cmd, controller.signal)
        : await roomCommand(db, scope, id, cmd);
      const json = JSON.stringify(result ?? { ok: true });
      if (!controller.signal.aborted) {
        bytes += Buffer.byteLength(json);
        if (scope === teacher) teacherBytes += Buffer.byteLength(json);
        res.end(json);
      }
    } catch (error) {
      if (controller.signal.aborted) counts.aborted++;
      else { counts.errors++; console.error(error); res.writeHead(500).end(); }
    } finally {
      if (waiting) { active--; held += performance.now() - start; }
    }
  });
  server.keepAliveTimeout = 180_000;
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test port");
  const send = async (i: number, cmd: Command | { type: "bell" }, signal?: AbortSignal) => {
    for (let attempt = 0; attempt <= 3; attempt++) {
      try {
        const res = await fetch("http://127.0.0.1:" + address.port + "/" + i, { method: "POST", body: JSON.stringify(cmd), signal });
        if (!res.ok) throw Error("Class request failed: " + cmd.type);
        return await res.json() as Partial<Snapshot> & { version?: string };
      } catch (error) {
        if (signal?.aborted || !(error instanceof TypeError) || attempt >= 3) throw error;
        counts.retries++;
        await sleep(400 * 2 ** attempt);
      }
    }
    throw Error("No classroom response");
  };
  const start = performance.now(), cpu = process.cpuUsage();
  const elapsed = () => performance.now() - start;
  const until = (ms: number) => sleep(Math.max(0, ms - elapsed()));
  const minute = 60000, hour = 60 * minute, pollId = clientId();
  let last = 0, finished = false;
  const sample = () => {
    const now = elapsed(), rss = process.memoryUsage.rss();
    peak = Math.max(peak, rss);
    memory += (now - last) * rss;
    if (Math.floor(now / minute) !== Math.floor(last / minute))
      console.log("minute", Math.floor(now / minute), "held", active, "RSS MiB", Math.round(rss / 1048576), JSON.stringify(counts));
    last = now;
  };
  const timer = setInterval(sample, 1000);
  const student = async (i: number) => {
    await until(i * 300);
    let version = "", after = 0;
    const events = [
      ...(i < 20 ? [{ at: 10 * minute + i * 3000, cmd: { type: "chat", kind: "doubt", text: "Question " + i, clientId: clientId() } as const }] : []),
      { at: 20 * minute + 10000 + i * 120, cmd: { type: "vote", pollId, vote: "C" } as const },
      { at: 30 * minute }, { at: hour },
    ];
    for (let n = 0; n < 600 && !finished; n++) {
      const remaining = events[0].at - elapsed();
      if (remaining <= 0) {
        const event = events.shift()!;
        if (event.at === hour) break;
        if (event.cmd) {
          await send(i, { ...sync, after, version: "" });
          await send(i, event.cmd);
        } else await until(32 * minute + i * 18);
        version = "";
        continue;
      }
      const controller = new AbortController();
      const interrupt = setTimeout(() => controller.abort(), remaining);
      try {
        const data = await send(i, { ...sync, after, version }, controller.signal);
        version = data.version ?? "";
        after = data.updates?.at(-1)?.id ?? after;
      } catch (e) { if (!controller.signal.aborted) throw e; }
      finally { clearTimeout(interrupt); }
      await sleep(Math.min(300 + i * 12, Math.max(0, events[0].at - elapsed())));
    }
  };
  const repeat = async (period: number, cmd: Command | { type: "bell" }) => {
    for (let i = 0; !finished && i < hour / period && elapsed() < hour; i++) {
      await send(100, cmd);
      await sleep(Math.min(period, Math.max(0, hour - elapsed())));
    }
  };
  try {
    const host = async () => {
      await until(20 * minute);
      await send(100, { type: "poll", question: "One plus two?", options: ["1", "2", "3", "4"], correct: "C", clientId: pollId });
      await until(21 * minute);
      await send(100, { type: "closePoll", pollId });
    };
    await Promise.all([host(), repeat(3000, sync), repeat(20000, { type: "bell" }), ...clients.map((_, i) => student(i))]);
    const final = await send(100, sync);
    await send(100, { type: "end", recording: "" });
    sample();
    const time = process.cpuUsage(cpu);
    const attendance = await db.select().from(livePresence).where(eq(livePresence.classId, id));
    const present = attendance.filter(r => r.userId !== teacher.userId && r.elapsedMs > 30 * minute).length;
    console.log("LIVE_HOUR_RESULT", JSON.stringify({ counts, elapsedMs: last, heldMs: held, concurrent, bytes, teacherBytes,
      initial, peak, meanRSS: memory / last, cpuSeconds: (time.user + time.system) / 1e6, present }));
    expect(present).toBe(100);
    expect(final.poll?.counts).toEqual([0, 0, 100, 0]);
    expect(final.messages?.filter(m => m.kind === "doubt")).toHaveLength(20);
    expect(counts.errors).toBe(0);
    expect(concurrent).toBeGreaterThanOrEqual(95);
    expect(last).toBeGreaterThanOrEqual(hour);
  } finally {
    finished = true;
    clearInterval(timer);
    server.close();
    server.closeAllConnections();
  }
}, 3900000);
