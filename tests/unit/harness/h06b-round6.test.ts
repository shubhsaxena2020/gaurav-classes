/**
 * WP-06b round 6 (docs/harness/WP-06B-CODEX-RECHECK.md, "Round 6 fixes"). Each behavioural test fails on 70d5a5e (the round-5 head).
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createTestDb, schema, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { Boundary } from "@/server/ai/boundary";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { chatHistory, resolveChoice, runTurn } from "@/server/ai/agent/loop";
import { ensureAssistantRev, reconcileStaleGenerations } from "@/server/ai/agent/lifecycle";
import { confirmPending } from "@/server/ai/agent/pending";
import { TurnGuard } from "@/server/ai/agent/guard";
import { runRetention } from "@/server/retention";
import { recordPayment, clientPaymentKey } from "@/server/fees";
import { UserError } from "@/lib/errors";
import { confirmCurrent } from "../confirm-current";

const say = (content: string): ChatResult => ({ content, toolCalls: [] });
const call = (name: string, args: unknown): ChatResult => ({ content: null, toolCalls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const stub = (...steps: ChatResult[]): ChatLlm => {
  let i = 0;
  return { name: "stub", model: "stub-1", async chat() { return steps[Math.min(i++, steps.length - 1)]; } };
};
type Card = { actionId: string; tool: string; rev: string };

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
const scopeFor = async (id: string) => makeScope((await loadAuthedUser(db, id))!);
const ctx = (scope: Scope, llm: ChatLlm, branchNames: string | string[] = "test") => ({ db, scope, ip: "127.0.0.1", llm, branchNames });
const cardOf = (r: Awaited<ReturnType<typeof runTurn>>) => r.cards.find((c) => c.type === "preview") as Card | undefined;
const rowOf = async (id: string) => (await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, id)))[0];
const clean = () => db.update(s.students).set({ school: "" }).where(eq(s.students.id, DEMO_IDS.stuAarav));
const prepFee = async (rupees: number) => {
  await clean();
  return cardOf(await runTurn(ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: rupees, mode: "cash" }))), `record ${rupees} rupees cash for Aarav`))!;
};
const logged = () => {
  const seen: string[] = [];
  const l = drizzle((db as unknown as { $client: never }).$client, { schema, logger: { logQuery: (q: string) => void seen.push(q.toLowerCase()) } }) as unknown as DB;
  return { seen, l };
};
type Seed = { role: "user" | "assistant"; content: string; tainted?: boolean; cards?: unknown[] };
const choices = (options: string[]) => ({ type: "choices", question: "Which?", options, choiceId: randomUUID(), lineage: { tainted: false, tool: null as string | null } });
const seed = async (rows: Seed[]) => {
  await ensureAssistantRev(db, adminGeeta.userId);
  await db.delete(s.aiChatMessages).where(eq(s.aiChatMessages.userId, adminGeeta.userId));
  const base = Date.now() - 3_600_000;
  for (const [i, r] of rows.entries()) await db.insert(s.aiChatMessages).values({ userId: adminGeeta.userId, role: r.role, content: r.content, tainted: r.tainted ?? false, cards: (r.cards ?? []) as never, createdAt: new Date(base + i * 1000) });
};
const PICKED = (id: string) => [{ type: "picked", choiceId: id }];
const lastRows = async () => db.select().from(s.aiChatMessages).where(eq(s.aiChatMessages.userId, adminGeeta.userId)).orderBy(desc(s.aiChatMessages.createdAt));
const genCard = async () => {
  await setSwitch(db, owner, DEMO_IDS.kakadeo, "test_generator", true);
  const [b] = await db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchKdBank));
  return cardOf(await runTurn(ctx(owner, stub(call("generate_test", { batch: b.name, count: 3 }))), `make a test for ${b.name}`))!;
};

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
});
afterEach(async () => {
  await db.delete(s.aiCalls);
});

describe("1. an originless card closed because its payment exists shows the receipt, and a repeat payment is warned about", () => {
  it("Confirm and the history show 'already recorded' with the receipt, not just 'cancelled'; a new preview of the same payment warns", async () => {
    const old = await prepFee(94);
    const payload = (await rowOf(old.actionId)).payload;
    expect((await confirmCurrent(db, adminGeeta, old.actionId)).ok).toBe(true);
    await db.update(s.aiPendingActions).set({ status: "running", origin: null, result: {}, payload: payload as never }).where(eq(s.aiPendingActions.id, old.actionId));
    const next = await prepFee(95); // reconciles the old card: closed as cancelled with the receipt
    expect((await rowOf(old.actionId)).status).toBe("cancelled");
    const again = await confirmPending(db, adminGeeta, old.actionId, { rev: "" });
    expect(again.ok).toBe(false);
    expect(!again.ok && again.error).toMatch(/already recorded/i);
    expect(!again.ok && again.error).toMatch(/Receipt/);
    const hist = await chatHistory(db, adminGeeta.userId);
    const shown = hist.flatMap((m) => m.cards).find((c) => c.type === "preview" && c.actionId === old.actionId) as { closed?: { message: string; link?: { href: string } } } | undefined;
    expect(shown?.closed?.message).toMatch(/already recorded/i);
    expect(shown?.closed?.link?.href).toMatch(/^\/receipts\//);
    // the same student, amount and date again, shortly after: the new preview carries a warning that names the receipt
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, next.actionId));
    const dup = await prepFee(94);
    const warnings = ((await rowOf(dup.actionId)).preview as { warnings?: string[] }).warnings ?? [];
    expect(warnings.join(" ")).toMatch(/already recorded|Receipt/i);
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, dup.actionId));
  });
});

describe("2. payment reconciliation verifies the ledger row, and the key namespaces are separate", () => {
  it("a payment under the card's key that does not match the card is not its receipt", async () => {
    const card = await prepFee(81);
    const row = await rowOf(card.actionId);
    const p = row.payload as { enrolmentId: string };
    // someone else's payment (a different amount) holds the key ai-<card id>
    await recordPayment(db, adminGeeta, { enrolmentId: p.enrolmentId, amountPaise: 500, mode: "cash", receivedOn: new Date().toISOString().slice(0, 10), idempotencyKey: `ai-${card.actionId}` }, "");
    await db.update(s.aiPendingActions).set({ status: "running", origin: null, createdAt: new Date(Date.now() - 3_600_000) }).where(eq(s.aiPendingActions.id, card.actionId));
    const next = await prepFee(82);
    const after = await rowOf(card.actionId);
    expect(after.status).toBe("failed");
    expect(JSON.stringify(after.result)).not.toMatch(/Receipt/);
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, next.actionId));
  });
  it("a client-supplied payment key cannot use the assistant's namespace", () => {
    expect(() => clientPaymentKey("ai-0f3c")).toThrow(UserError);
    expect(() => clientPaymentKey("  AI-0f3c")).toThrow(UserError);
    expect(clientPaymentKey(randomUUID())).toMatch(/^[0-9a-f-]{36}$/);
    expect(clientPaymentKey("")).toBe("");
    expect(readFileSync("src/actions/fees.ts", "utf8")).toMatch(/clientPaymentKey\(/);
  });
});

describe("3. generation reconciliation is bounded, isolated, and runs without a later preview", () => {
  it("a fee preview runs no generation query at all", async () => {
    await clean();
    const a = logged();
    await runTurn({ ...ctx(adminGeeta, stub(call("record_fee", { student: "Aarav", amountRupees: 83, mode: "cash" }))), db: a.l }, "record 83 rupees cash for Aarav");
    expect(a.seen.filter((q) => /claimedat/i.test(q))).toEqual([]);
    const id = (await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.status, "pending"))).map((r) => r.id);
    for (const x of id) await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, x));
  });
  it("the reconciler is one bounded statement and never throws", async () => {
    const a = logged();
    await reconcileStaleGenerations(a.l, adminGeeta.userId);
    const q = a.seen.filter((x) => /ai_pending_actions/.test(x));
    expect(q.length).toBe(1);
    expect(q[0]).toMatch(/limit/);
    expect(q[0]).not.toMatch(/select "id", "user_id", "tool".*"origin"/);
    const broken = { execute: async () => { throw new Error("db down"); } } as unknown as DB;
    await expect(reconcileStaleGenerations(broken, adminGeeta.userId)).resolves.toBe(0);
  });
  it("a missing or malformed claim time counts as stale; a fresh one, and one ahead of the clock, do not", async () => {
    const mk = async (result: unknown) => {
      const c = await genCard();
      await db.update(s.aiPendingActions).set({ status: "running", result: result as never }).where(eq(s.aiPendingActions.id, c.actionId));
      return c.actionId;
    };
    const none = await mk({ claim: "x" });
    const junk = await mk({ claim: "x", claimedAt: "not a date" });
    const fresh = await mk({ claim: "x", claimedAt: new Date().toISOString() });
    const ahead = await mk({ claim: "x", claimedAt: new Date(Date.now() + 2 * 3_600_000).toISOString() });
    const old = await mk({ claim: "x", claimedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() });
    await reconcileStaleGenerations(db, owner.userId);
    expect((await rowOf(none)).status).toBe("unknown");
    expect((await rowOf(junk)).status).toBe("unknown");
    expect((await rowOf(old)).status).toBe("unknown");
    expect((await rowOf(fresh)).status).toBe("running");
    expect((await rowOf(ahead)).status).toBe("running");
    for (const id of [none, junk, fresh, ahead, old]) await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, id));
  });
  it("the daily retention job reconciles stale generations without anyone previewing again", async () => {
    const c = await genCard();
    await db.update(s.aiPendingActions).set({ status: "running", result: { claim: "x", claimedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() } as never }).where(eq(s.aiPendingActions.id, c.actionId));
    await runRetention(db);
    expect((await rowOf(c.actionId)).status).toBe("unknown");
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, c.actionId));
  });
});

describe("4. an abandoned open card gets a terminal status and is scrubbed before retention deletes it", () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  it("old running and unknown cards are closed, their payload and origin go; a recent one is left alone", async () => {
    const run = await genCard();
    const unk = await genCard();
    const recent = await genCard();
    await db.update(s.aiPendingActions).set({ status: "running", createdAt: ago(10) }).where(eq(s.aiPendingActions.id, run.actionId));
    await db.update(s.aiPendingActions).set({ status: "unknown", createdAt: ago(12) }).where(eq(s.aiPendingActions.id, unk.actionId));
    await db.update(s.aiPendingActions).set({ status: "running", result: { claim: "x", claimedAt: new Date().toISOString() } as never }).where(eq(s.aiPendingActions.id, recent.actionId));
    await runRetention(db);
    for (const c of [run, unk]) {
      const r = await rowOf(c.actionId);
      expect(r.status).toBe("cancelled");
      expect(r.payload).toEqual({});
      expect(r.origin).toBeNull();
      expect(JSON.stringify(r.result)).toMatch(/not report back|could not be confirmed|closed/i);
    }
    const r = await rowOf(recent.actionId);
    expect(r.status).toBe("running");
    expect(r.origin).not.toBeNull();
    await db.update(s.aiPendingActions).set({ status: "failed" }).where(eq(s.aiPendingActions.id, recent.actionId));
  });
  it("an old payment card is closed from the ledger: with the receipt when it exists, as failed when it does not", async () => {
    const paid = await prepFee(71);
    const paidPayload = (await rowOf(paid.actionId)).payload;
    expect((await confirmCurrent(db, adminGeeta, paid.actionId)).ok).toBe(true);
    await db.update(s.aiPendingActions).set({ status: "running", origin: null, result: {}, createdAt: ago(10), payload: paidPayload as never }).where(eq(s.aiPendingActions.id, paid.actionId));
    const none = await prepFee(72);
    await db.update(s.aiPendingActions).set({ status: "unknown", createdAt: ago(10) }).where(eq(s.aiPendingActions.id, none.actionId));
    await runRetention(db);
    const a = await rowOf(paid.actionId);
    expect(a.status).toBe("cancelled");
    expect(JSON.stringify(a.result)).toMatch(/Receipt/);
    expect(a.payload).toEqual({});
    const b = await rowOf(none.actionId);
    expect(b.status).toBe("failed");
    expect(b.payload).toEqual({});
  });
});

describe("5. choice lineage: only an unmarked row from before the markers is a legacy press", () => {
  it("a freshly typed reply identical to a button label is typed text, not a press", async () => {
    const c1 = choices(["Class 10 Maths", "Class 9 Foundation"]);
    await seed([{ role: "user", content: "record 77 rupees cash please" }, { role: "assistant", content: "Which batch?", cards: [c1] }]);
    await clean();
    await runTurn(ctx(adminGeeta, stub(say("Which student?"))), "Class 10 Maths");
    const rows = await lastRows();
    const typed = rows.find((r) => r.role === "user")!;
    expect(JSON.stringify(typed.cards)).toMatch(/typed/);
    const c2 = choices(["Aarav"]);
    await db.update(s.aiChatMessages).set({ cards: [c2] as never }).where(eq(s.aiChatMessages.id, rows.find((r) => r.role === "assistant")!.id));
    const got = await resolveChoice(db, adminGeeta.userId, { id: c2.choiceId, index: 0 });
    expect(got?.request).toBe("Class 10 Maths");
  });
  it("a legacy press whose question is outside the window is not returned as typed text", async () => {
    const q0 = choices(["x"]);
    const rows: Seed[] = [{ role: "user", content: "record 77 rupees cash please" }, { role: "assistant", content: "Which?", cards: [q0] }, { role: "user", content: "x" }];
    for (let k = 0; k < 24; k++) {
      const c = choices([`opt${k}`]);
      rows.push({ role: "assistant", content: "Which?", cards: [c] }, { role: "user", content: `opt${k}`, cards: PICKED(c.choiceId) });
    }
    const last = choices(["cash", "upi"]);
    rows.push({ role: "assistant", content: "How paid?", cards: [last] });
    expect(rows.length).toBe(52);
    await seed(rows);
    expect((await resolveChoice(db, adminGeeta.userId, { id: last.choiceId, index: 0 }))?.request).toBe("");
  });
});

describe("6. dates", () => {
  const NOW = new Date("2026-12-20T06:00:00Z");
  const feeProblem = (corpus: string, extra: Record<string, unknown> = {}) =>
    new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus }).carryProblem("record_fee", { studentName: "Aarav", amountPaise: 7700, mode: "cash", receivedOn: "2026-12-20", reference: "", ...extra }, NOW);
  const BASE = "record 77 rupees cash for Aarav";
  it("'5 Mar 25' is 5 March 2025 and nothing else", () => {
    expect(feeProblem(`${BASE} on 5 Mar 25`, { receivedOn: "2026-03-25" })).toBe("carried_taint");
    expect(feeProblem(`${BASE} on 5 Mar 25`, { receivedOn: "2025-03-05" })).toBeNull();
  });
  it("an ISO date inside an alphanumeric reference is not a date", () => {
    expect(feeProblem(`${BASE} ref REF2026-03-05X`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
    expect(feeProblem(`${BASE} ref 2026-03-05X`, { receivedOn: "2026-03-05" })).toBe("carried_taint");
    expect(feeProblem(`${BASE} on 2026-03-05.`, { receivedOn: "2026-03-05" })).toBeNull();
  });
});

describe("7. payment references keep their punctuation and leading zeros", () => {
  const NOW = new Date("2026-12-20T06:00:00Z");
  const feeProblem = (corpus: string, reference: string) =>
    new TurnGuard("branch_admin", "x", new Boundary({ names: [] }), { tainted: true, corpus }).carryProblem("record_fee", { studentName: "Aarav", amountPaise: 7700, mode: "cash", receivedOn: "2026-12-20", reference }, NOW);
  it("00123 is not 123, and A-12/B is not A12B", () => {
    expect(feeProblem("record 77 rupees cash for Aarav ref 00123", "123")).toBe("carried_taint");
    expect(feeProblem("record 77 rupees cash for Aarav ref 123", "00123")).toBe("carried_taint");
    expect(feeProblem("record 77 rupees cash for Aarav ref 00123", "00123")).toBeNull();
    expect(feeProblem("record 77 rupees cash for Aarav ref A-12/B", "A12B")).toBe("carried_taint");
    expect(feeProblem("record 77 rupees cash for Aarav ref a-12/b", "A-12/B")).toBeNull();
    expect(feeProblem("record 77 rupees cash for Aarav ref 1234", "123")).toBe("carried_taint");
  });
});

describe("8. status-write scan (a static backstop, not a proof)", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : []; });
  const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  /** the text between the parenthesis that opens at `open` and its match */
  const balanced = (t: string, open: number) => {
    let d = 0;
    for (let i = open; i < t.length; i++) {
      if (t[i] === "(") d++;
      else if (t[i] === ")" && --d === 0) return t.slice(open + 1, i);
    }
    return t.slice(open + 1);
  };
  const names = (t: string) => {
    const n = new Set(["aiPendingActions"]);
    for (const m of t.matchAll(/\baiPendingActions\s+as\s+([A-Za-z_$][\w$]*)/g)) n.add(m[1]);
    for (const m of t.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*aiPendingActions\b/g)) n.add(m[1]);
    return [...n];
  };
  const SAFE = /status:\s*["'`](pending|cancelled|failed|unknown)["'`]/;
  /** Every place `file` writes a status of ai_pending_actions that is not one of the safe literals. */
  const hitsIn = (file: string, raw: string): string[] => {
    const t = strip(raw);
    if (!/aiPendingActions|ai_pending_actions/.test(t)) return [];
    const hits: string[] = [];
    const home = file.replaceAll("\\", "/").endsWith("agent/pending.ts");
    for (const n of names(t)) {
      for (const m of t.matchAll(new RegExp(`\\.(update|insert)\\(\\s*${n.replace("$", "\\$")}\\s*\\)`, "g"))) {
        // whatever follows, with or without .where/.returning/.onConflict: the argument of the next .set( or .values(
        const rest = t.slice(m.index! + m[0].length);
        const w = /^\s*\.(set|values)\(/.exec(rest);
        if (!w) { hits.push(`${file}: ${m[1]}(${n}) with no .set/.values after it`); continue; }
        const args = balanced(rest, w[0].length - 1);
        if (/["'`](running|confirmed)["'`]/.test(args)) hits.push(`${file}: literal status in ${args.slice(0, 60)}`);
        else if (/\bstatus\b/.test(args) && !SAFE.test(args)) hits.push(`${file}: non-literal status in ${args.slice(0, 60)}`);
        if (/^\s*[A-Za-z_$][\w$]*\s*$/.test(args) && !(home && args.trim() === "to")) hits.push(`${file}: statuses passed as a variable (${args.trim()})`);
        if (/\.\.\./.test(args)) hits.push(`${file}: spread into the status update`);
      }
    }
    // raw SQL: an update that sets a running/confirmed status, an insert without a column list (positional), or an insert that names those statuses
    for (const m of t.matchAll(/update\s+ai_pending_actions\s+set([\s\S]*?)(?:where|returning|`\))/gi)) if (/status\s*=\s*(?!case)[^,]*\b(running|confirmed)\b|\b(running|confirmed)\b[^,]*then/i.test(m[1])) hits.push(`${file}: raw SQL sets running/confirmed`);
    for (const m of t.matchAll(/insert\s+into\s+ai_pending_actions\s*([\s\S]*?)(?:returning|`\)|;|`)/gi)) {
      if (!/^\(/.test(m[1].trim())) hits.push(`${file}: raw insert with positional columns`);
      else if (/\b(running|confirmed)\b/i.test(m[1])) hits.push(`${file}: raw insert names running/confirmed`);
    }
    return hits;
  };
  it("the scan itself catches aliases, missing trailing calls and positional raw SQL", () => {
    expect(hitsIn("a.ts", `import { aiPendingActions as pa } from "x"; await db.update(pa).set({ status: "confirmed" });`)).not.toEqual([]);
    expect(hitsIn("a.ts", `const T = aiPendingActions; await tx.insert(T).values({ status: "running" }).onConflictDoNothing();`)).not.toEqual([]);
    expect(hitsIn("a.ts", `await db.update(aiPendingActions).set({ status })`)).not.toEqual([]);
    expect(hitsIn("a.ts", "await db.execute(sql`insert into ai_pending_actions values (1, 'running')`)")).not.toEqual([]);
    expect(hitsIn("a.ts", "await db.execute(sql`insert into ai_pending_actions (id, status) values (1, 'running')`)")).not.toEqual([]);
    expect(hitsIn("a.ts", "await db.execute(sql`update ai_pending_actions set status = 'confirmed' where id = 1`)")).not.toEqual([]);
    expect(hitsIn("a.ts", `await db.update(aiPendingActions).set({ status: "cancelled" }).where(x);`)).toEqual([]);
  });
  it("no code in src writes status running or confirmed to ai_pending_actions except advanceCard", () => {
    const hits = walk("src").flatMap((f) => hitsIn(f, readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
});

