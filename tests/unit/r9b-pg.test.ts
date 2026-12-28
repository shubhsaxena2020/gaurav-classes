/**
 * R9b races that need real parallel connections (set TEST_PG_URL to a throwaway local Postgres, e.g. postgres://postgres:x@127.0.0.1:55432/postgres).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import bcrypt from "bcryptjs";
import * as s from "@/db/schema";
import type { DB } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { seed, DEMO_IDS } from "@/db/seed";
import { makeScope, type Scope } from "@/server/scope";
import { attemptLogin, loadAuthedUser } from "@/server/auth-core";
import { setSwitch } from "@/server/ai/service";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { runTurn } from "@/server/ai/agent/loop";
import { confirmPending } from "@/server/ai/agent/pending";
import { getSheet, saveSheet } from "@/server/attendance";
import { todayIST } from "@/lib/money";

const url = process.env.TEST_PG_URL;
const call = (name: string, args: unknown): ChatResult => ({ content: null, toolCalls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const stub = (...steps: ChatResult[]): ChatLlm => {
  let i = 0;
  return { name: "stub", model: "stub-1", async chat() { return steps[Math.min(i++, steps.length - 1)]; } };
};
const cardOf = (r: Awaited<ReturnType<typeof runTurn>>) => r.cards.find((c) => c.type === "preview") as { actionId: string };

describe.skipIf(!url)("R9b on real Postgres", () => {
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let holder: ReturnType<typeof postgres>;
  let dbName = "";
  let db: DB;
  let owner: Scope;
  let teacher: Scope;
  let gn: Scope;

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} });
    dbName = `gc_r9b_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await admin.unsafe(`create database ${dbName}`);
    const u = new URL(url!);
    u.pathname = `/${dbName}`;
    client = postgres(u.toString(), { max: 16, prepare: false, onnotice: () => {} });
    holder = postgres(u.toString(), { max: 1, prepare: false, onnotice: () => {} });
    for (const m of migrations) for (const stmt of m.statements) await client.unsafe(stmt);
    db = drizzle(client, { schema: s }) as unknown as DB;
    await seed(db, { multiBranch: true });
    owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
    gn = makeScope((await loadAuthedUser(db, DEMO_IDS.adminGeeta))!);
    teacher = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
    for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
  }, 400_000);

  afterAll(async () => {
    await holder?.end({ timeout: 5 });
    await client?.end({ timeout: 5 });
    if (dbName) await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin?.end({ timeout: 5 });
  });

  it("M3: an assistant attendance confirm keeps a colleague's save that committed while it waited for the class lock", async () => {
    const date = todayIST();
    const batchId = DEMO_IDS.batchGnFoundation9;
    const card = cardOf(await runTurn({ db, scope: teacher, ip: "", llm: stub(call("mark_attendance", { batch: "Class 9 Foundation", absent: ["Demo Pupil 07"], date })), branchNames: "t" }, "mark"));
    const sheet = await getSheet(db, teacher, batchId, date);
    const other = sheet.rows.find((r) => r.name === "Demo Pupil 12")!;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const lockTaken = new Promise<void>((resolve) => {
      void holder.begin(async (tx) => {
        await tx.unsafe(`select pg_advisory_xact_lock(hashtext('gc-attendance:${batchId}:${date}'))`);
        resolve();
        await held;
      });
    });
    await lockTaken;
    const colleague = saveSheet(db, teacher, batchId, date, { absentIds: [other.studentId], lateIds: [] }); // queues on the lock first
    await new Promise((r) => setTimeout(r, 400));
    const confirm = confirmPending(db, teacher, card.actionId); // reads/prepares while the colleague is still queued
    await new Promise((r) => setTimeout(r, 400));
    release();
    await colleague;
    expect((await confirm).ok).toBe(true);
    const after = await getSheet(db, teacher, batchId, date);
    expect(after.rows.find((r) => r.name === "Demo Pupil 07")!.status).toBe("absent");
    expect(after.rows.find((r) => r.name === "Demo Pupil 12")!.status).toBe("absent"); // the colleague's absence is still there
  });

  it("H5: eight simultaneous Confirms of one payment card record exactly one payment and every caller gets the same stored answer", async () => {
    const card = cardOf(await runTurn({ db, scope: gn, ip: "", llm: stub(call("record_fee", { student: "Aarav", amountRupees: 100, mode: "cash" })), branchNames: "t" }, "record fee of 100 from Aarav"));
    const before = (await db.select({ n: sql<number>`count(*)::int` }).from(s.payments))[0].n;
    const outs = await Promise.all(Array.from({ length: 8 }, () => confirmPending(db, gn, card.actionId)));
    expect(outs.every((o) => o.ok)).toBe(true);
    expect(new Set(outs.map((o) => (o.ok ? o.result.message : ""))).size).toBe(1);
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(s.payments))[0].n).toBe(before + 1);
  });

  it("M9: twelve parallel wrong passwords all count: the account locks (a read-then-write counter lost most of them)", async () => {
    const phone = "9000055501";
    const [u] = await db.insert(s.users).values({ name: "Parallel Fail", phone, email: null, role: "teacher", passwordHash: await bcrypt.hash("Rightpass1!", 4), active: true } as never).returning();
    await Promise.all(Array.from({ length: 12 }, () => attemptLogin(db, { identifier: phone, password: "wrong" })));
    const [row] = await db.select().from(s.users).where(eq(s.users.id, u.id));
    expect(row.lockedUntil && row.lockedUntil.getTime() > Date.now()).toBe(true);
    const ok = await attemptLogin(db, { identifier: phone, password: "Rightpass1!" });
    expect(ok.ok).toBe(false);
  });
});
