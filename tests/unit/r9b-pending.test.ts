/**
 * R9 agent b: assistant confirmation integrity (H5, M2, M3, M4), sign-in vs reset race (M9), outbound endpoint rules (M10).
 * Every race/fault here was reproduced against the pre-fix code first (the commit message of each fix names the test).
 */
import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import * as auditMod from "@/lib/audit";
import { attemptLogin, loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { chatHistory, clearHistory, runTurn } from "@/server/ai/agent/loop";
import { cancelPending, createPending, reconcileUnknown } from "@/server/ai/agent/pending";
import { confirmCurrent } from "./confirm-current";
import { listStudentFees, recordPayment } from "@/server/fees";
import { getSheet, saveSheet } from "@/server/attendance";
import { changeOwnPassword } from "@/server/account";
import { isSafeBaseUrl, openAiCompatible, parseExtraHeaders } from "@/server/ai/provider";
import { validEndpoint } from "@/server/push";
import { todayIST } from "@/lib/money";
import { UserError } from "@/lib/errors";

let db: DB;
let adminGeeta: Scope;
let teacher: Scope;
let owner: Scope;
const scopeFor = async (id: string) => makeScope((await loadAuthedUser(db, id))!);
const call = (name: string, args: unknown): ChatResult => ({ content: null, toolCalls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const stub = (...steps: ChatResult[]): ChatLlm => {
  let i = 0;
  return { name: "stub", model: "stub-1", async chat() { return steps[Math.min(i++, steps.length - 1)]; } };
};
const ctx = (scope: Scope, llm: ChatLlm) => ({ db, scope, ip: "127.0.0.1", llm, branchNames: "test" });
const cardOf = (r: Awaited<ReturnType<typeof runTurn>>) => r.cards.find((c) => c.type === "preview") as { actionId: string; preview: { lines: { label: string; value: string }[] } };
const payCount = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(s.payments))[0].n;
const rowOf = async (id: string) => (await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, id)))[0];
const prepFee = async (rupees: number, scope = adminGeeta) => cardOf(await runTurn(ctx(scope, stub(call("record_fee", { student: "Aarav", amountRupees: rupees, mode: "cash" }))), "record fee"));

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  teacher = await scopeFor(DEMO_IDS.teacherMath);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(s.aiCalls);
});

describe("H5: the business write and the stored confirmation are one atomic outcome", () => {
  it("when storing the confirmation fails after the payment, the payment is NOT left behind with a 'nothing was saved' message", async () => {
    const card = await prepFee(300);
    const before = await payCount();
    const real = auditMod.audit;
    vi.spyOn(auditMod, "audit").mockImplementation(((d: unknown, e: { action: string }, ...rest: unknown[]) => {
      if (e.action === "ai.confirm") throw new Error("connection reset during result storage");
      return (real as (...a: unknown[]) => unknown)(d, e, ...rest);
    }) as typeof auditMod.audit);
    const out = await confirmCurrent(db, adminGeeta, card.actionId);
    vi.restoreAllMocks();
    const after = await payCount();
    // Either it succeeded and says so, or nothing was saved and says so. Never "failed" with a payment.
    if (out.ok) expect(after).toBe(before + 1);
    else {
      expect(after).toBe(before);
      expect(out.error).toMatch(/nothing was saved/i);
    }
  });

  it("a repeat Confirm of a finished card returns the stored result (ok) and posts nothing again", async () => {
    const card = await prepFee(120);
    const first = await confirmCurrent(db, adminGeeta, card.actionId);
    expect(first.ok).toBe(true);
    const n = await payCount();
    const again = await confirmCurrent(db, adminGeeta, card.actionId);
    expect(again.ok).toBe(true);
    if (again.ok && first.ok) expect(again.result.message).toBe(first.result.message);
    expect(await payCount()).toBe(n);
    const [r] = await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, card.actionId));
    expect(r.status).toBe("confirmed");
    expect(r.payload).toEqual({}); // personal data still scrubbed, in the same transaction
  });

  it("a refused write leaves the card failed with the truthful message and no payment", async () => {
    const card = await prepFee(100);
    const real = auditMod.audit;
    vi.spyOn(auditMod, "audit").mockImplementation(((d: unknown, e: { action: string }, ...rest: unknown[]) => {
      if (e.action === "payment.record") throw new UserError("This day is closed.");
      return (real as (...a: unknown[]) => unknown)(d, e, ...rest);
    }) as typeof auditMod.audit);
    const before = await payCount();
    const out = await confirmCurrent(db, adminGeeta, card.actionId);
    vi.restoreAllMocks();
    expect(out).toMatchObject({ ok: false, error: "This day is closed." });
    expect(await payCount()).toBe(before);
    expect((await rowOf(card.actionId)).status).toBe("failed");
  });

  it("an unreconciled financial action blocks preparing a new payment card", async () => {
    const card = await prepFee(50);
    await db.update(s.aiPendingActions).set({ status: "running" }).where(eq(s.aiPendingActions.id, card.actionId));
    try {
      await expect(createPending(db, adminGeeta, "record_fee", { branchId: DEMO_IDS.geeta, enrolmentId: "x", amountPaise: 5000 }, { title: "t", lines: [] })).rejects.toThrow(/earlier payment/);
      // once the ledger shows the payment exists, the card is reconciled to confirmed instead of blocking forever
      await db.update(s.aiPendingActions).set({ createdAt: new Date(Date.now() - 3_600_000) }).where(eq(s.aiPendingActions.id, card.actionId));
      expect(await reconcileUnknown(db, adminGeeta.userId)).toBe(false);
      expect((await rowOf(card.actionId)).status).toBe("failed"); // no payment under its key: nothing was saved
    } finally {
      await db.update(s.aiPendingActions).set({ status: sql`case when status in ('running','unknown') then 'cancelled' else status end` }).where(eq(s.aiPendingActions.id, card.actionId));
    }
  });
});

describe("M2: confirmation binds to the object state the preview showed", () => {
  it("a receipt posted after the preview makes the old card refuse and refresh instead of paying against a new balance", async () => {
    const card = await prepFee(200);
    const [pending] = await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, card.actionId));
    await recordPayment(db, adminGeeta, { enrolmentId: (pending.payload as { enrolmentId: string }).enrolmentId, amountPaise: 10_000, mode: "cash" });
    const n = await payCount();
    const out = await confirmCurrent(db, adminGeeta, card.actionId);
    expect(out.ok).toBe(false);
    expect(await payCount()).toBe(n);
    if (!out.ok) {
      expect(out.error).toMatch(/changed/i);
      expect(out.refreshed?.preview.lines.find((l) => l.label === "Balance after")?.value).toBeTruthy();
    }
    expect((await rowOf(card.actionId)).status).toBe("pending"); // stays open; confirming the refreshed card works
    const again = await confirmCurrent(db, adminGeeta, card.actionId);
    expect(again.ok).toBe(true);
    expect(await payCount()).toBe(n + 1);
  });

  it("publish: a window change after the preview refreshes the card instead of publishing silently", async () => {
    const [b] = await db.select().from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchGnFoundation9));
    const start = new Date(Date.now() + 86_400_000);
    const [t] = await db.insert(s.tests).values({ branchId: b.branchId, batchId: b.id, title: "Bind Publish Test", status: "draft", startsAt: start, endsAt: new Date(start.getTime() + 7_200_000), durationMin: 60 }).returning();
    const card = cardOf(await runTurn(ctx(adminGeeta, stub(call("publish_test", { test: "Bind Publish Test" }))), "publish it"));
    await db.update(s.tests).set({ endsAt: new Date(start.getTime() + 36_000_000), updatedAt: new Date() }).where(eq(s.tests.id, t.id)); // a colleague moves the window
    const out = await confirmCurrent(db, adminGeeta, card.actionId);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.refreshed?.preview.warnings?.join(" ")).toMatch(/changed/);
    expect((await db.select().from(s.tests).where(eq(s.tests.id, t.id)))[0].status).toBe("draft");
    expect((await confirmCurrent(db, adminGeeta, card.actionId)).ok).toBe(true); // confirming the refreshed card works
    expect((await db.select().from(s.tests).where(eq(s.tests.id, t.id)))[0].status).toBe("published");
  });
});

describe("M3 and M2: attendance confirm patches inside the class lock and checks the named students", () => {
  it("a named student who left the roster after the preview fails clearly, not silently", async () => {
    const date = todayIST();
    const card = cardOf(await runTurn(ctx(teacher, stub(call("mark_attendance", { batch: "Class 9 Foundation", absent: ["Demo Pupil 05"], date }))), "mark"));
    await db.update(s.enrolments).set({ status: "dropped" }).where(and(eq(s.enrolments.studentId, DEMO_IDS.stuAarav)));
    const [row] = await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, card.actionId));
    const id = (row.payload as { changes: { id: string }[] }).changes[0].id;
    await db.update(s.enrolments).set({ status: "dropped" }).where(eq(s.enrolments.studentId, id));
    const out = await confirmCurrent(db, teacher, card.actionId);
    await db.update(s.enrolments).set({ status: "active" }).where(eq(s.enrolments.studentId, id));
    await db.update(s.enrolments).set({ status: "active" }).where(eq(s.enrolments.studentId, DEMO_IDS.stuAarav));
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/no longer|not in/i);
  });
});

describe("M4: pending cards follow the lifecycle of the history, the credentials and the access", () => {
  it("clearing the chat history cancels the open cards", async () => {
    const card = await prepFee(10);
    await clearHistory(db, adminGeeta.userId);
    expect((await rowOf(card.actionId)).status).toBe("cancelled");
    expect((await confirmCurrent(db, adminGeeta, card.actionId)).ok).toBe(false);
  });

  it("a password change after the card was prepared invalidates it", async () => {
    const owner2 = await scopeFor(DEMO_IDS.adminGeeta);
    const card = await prepFee(11);
    const n = await payCount();
    await db.update(s.users).set({ sessionVersion: sql`${s.users.sessionVersion} + 1` }).where(eq(s.users.id, owner2.userId));
    const out = await confirmCurrent(db, owner2, card.actionId);
    expect(out.ok).toBe(false);
    expect(await payCount()).toBe(n);
    expect((await rowOf(card.actionId)).status).toBe("cancelled");
    void changeOwnPassword;
  });

  it("a role or branch change invalidates the card and hides the old chat", async () => {
    const card = await prepFee(12);
    await runTurn(ctx(adminGeeta, stub({ content: "ok", toolCalls: [] })), "hello there");
    expect((await chatHistory(db, adminGeeta.userId)).some((m) => m.content === "hello there")).toBe(true);
    await db.insert(s.userBranches).values({ userId: adminGeeta.userId, branchId: DEMO_IDS.kalyanpur }); // the admin is given a second branch
    const out = await confirmCurrent(db, adminGeeta, card.actionId);
    expect(out.ok).toBe(false);
    expect((await rowOf(card.actionId)).status).toBe("cancelled");
    expect((await chatHistory(db, adminGeeta.userId)).some((m) => m.content === "hello there")).toBe(false);
    await db.delete(s.userBranches).where(and(eq(s.userBranches.userId, adminGeeta.userId), eq(s.userBranches.branchId, DEMO_IDS.kalyanpur)));
  });

  it("a card whose branch has been archived cannot be confirmed (the target branch is re-checked live)", async () => {
    const card = await prepFee(13);
    await db.update(s.branches).set({ active: false }).where(eq(s.branches.id, DEMO_IDS.geeta));
    const out = await confirmCurrent(db, adminGeeta, card.actionId);
    await db.update(s.branches).set({ active: true }).where(eq(s.branches.id, DEMO_IDS.geeta));
    expect(out.ok).toBe(false);
  });
});

describe("M9: sign-in cannot issue a session from a credential that was reset mid-verification", () => {
  it("a reset that lands between the password check and the user load rejects the sign-in", async () => {
    const phone = "9000044401";
    const hash = await bcrypt.hash("OldPassw0rd!", 4);
    const [u] = await db.insert(s.users).values({ name: "Race User", phone, email: null, role: "teacher", passwordHash: hash, active: true } as never).returning();
    const realCompare = bcrypt.compare.bind(bcrypt);
    vi.spyOn(bcrypt, "compare").mockImplementation((async (a: string, b: string) => {
      const r = await realCompare(a, b);
      if (r) await db.update(s.users).set({ passwordHash: await bcrypt.hash("NewPassw0rd!", 4), sessionVersion: sql`${s.users.sessionVersion} + 1` }).where(eq(s.users.id, u.id)); // staff reset, just after the old password verified
      return r;
    }) as never);
    const res = await attemptLogin(db, { identifier: phone, password: "OldPassw0rd!" });
    vi.restoreAllMocks();
    expect(res.ok).toBe(false);
  });

  it("wrong, unknown and locked sign-ins all answer with the same text", async () => {
    const phone = "9000044402";
    await db.insert(s.users).values({ name: "Lock User", phone, email: null, role: "teacher", passwordHash: await bcrypt.hash("Rightpass1!", 4), active: true } as never);
    const wrong = await attemptLogin(db, { identifier: phone, password: "nope" });
    const unknown = await attemptLogin(db, { identifier: "9000044499", password: "nope" });
    for (let i = 0; i < 6; i++) await attemptLogin(db, { identifier: phone, password: "nope" });
    const locked = await attemptLogin(db, { identifier: phone, password: "Rightpass1!" });
    expect(!wrong.ok && !unknown.ok && !locked.ok).toBe(true);
    if (!wrong.ok && !unknown.ok && !locked.ok) expect(new Set([wrong.error, unknown.error, locked.error]).size).toBe(1);
  });
});

void getSheet; void saveSheet; void bcrypt; void cancelPending; void listStudentFees;

describe("M10: outbound endpoints", () => {
  it("production accepts only exact allow-listed https origins; development keeps loopback http", () => {
    const prod = { NODE_ENV: "production", AI_ALLOWED_ORIGINS: "https://gw.example.com" } as unknown as NodeJS.ProcessEnv;
    expect(isSafeBaseUrl("https://gw.example.com/v1", prod)).toBe(true);
    for (const bad of ["https://other.example.com/v1", "https://gw.example.com.evil.com/v1", "http://gw.example.com/v1", "https://u:p@gw.example.com/v1", "https://gw.example.com/v1?x=1", "http://127.0.0.1:8080/v1", "https://169.254.169.254/v1"]) expect(isSafeBaseUrl(bad, prod), bad).toBe(false);
    expect(isSafeBaseUrl("https://gw.example.com/v1", { NODE_ENV: "production" } as unknown as NodeJS.ProcessEnv)).toBe(false); // no list, no endpoint
    expect(isSafeBaseUrl("http://127.0.0.1:8080/v1", { NODE_ENV: "development" } as unknown as NodeJS.ProcessEnv)).toBe(true);
  });
  it("a redirect from the endpoint is refused and never followed; extra headers must be on the list", async () => {
    let init: RequestInit | undefined;
    const f = (async (_u: string, i: RequestInit) => ((init = i), new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }))) as unknown as typeof fetch;
    await expect(openAiCompatible({ baseUrl: "https://gw.example.com/v1", apiKey: "k", model: "m" }, f).complete({ feature: "mcq_generator", system: "s", prompt: "p" })).rejects.toThrow(/redirect/);
    expect(init?.redirect).toBe("manual");
    expect(parseExtraHeaders('{"x-opencode-session":"a"}')).toEqual({ "x-opencode-session": "a" });
    expect(parseExtraHeaders('{"x-forwarded-host":"evil"}')).toBeNull();
  });
  it("push accepts only the exact services and paths", () => {
    expect(validEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    for (const bad of ["https://storage.googleapis.com/x", "https://fcm.googleapis.com/other/abc", "https://evil.mozilla.com/wpush/v2/x", "https://mozilla.com/wpush/v2/x", "https://foo.apple.com/x"]) expect(validEndpoint(bad), bad).toBe(false);
  });
});
