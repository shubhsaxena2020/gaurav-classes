import { describe, it, expect, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import type { ChatLlm, ChatResult } from "@/server/ai/agent/llm";
import { runTurn, systemPrompt } from "@/server/ai/agent/loop";
import { applyOverrides, AGENT_CONFIG } from "@/server/ai/agent/config";
import { rivalsOf } from "@/server/ai/agent/resolve";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;

const call = (name: string, args: unknown, id = `c${Math.random()}`): ChatResult => ({ content: null, toolCalls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const stub = (...steps: ChatResult[]): ChatLlm => {
  let i = 0;
  return { name: "stub", model: "stub", async chat() { return steps[Math.min(i++, steps.length - 1)]; } };
};
const previews = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(s.aiPendingActions))[0].n;

beforeAll(async () => {
  db = await createTestDb("multi");
  const sc = async (id: string) => makeScope((await loadAuthedUser(db, id))!);
  owner = await sc(DEMO_IDS.owner);
  adminGeeta = await sc(DEMO_IDS.adminGeeta);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) await setSwitch(db, owner, b, "assistant", true);
});

describe("never guess between matches (enforced in code)", () => {
  const batches = ["Class 10 Morning", "Class 12 Science Evening", "Class 12 Commerce A", "Bank PO Foundation"];

  it("a half-typed name that fits two rows has rivals, a full name or a unique word does not", () => {
    expect(rivalsOf("Mark Kabir absent in Class 12", "Class 12 Science Evening", batches)).toEqual(["Class 12 Commerce A"]);
    expect(rivalsOf("mark absent in Class 12 Science Evening", "Class 12 Science Evening", batches)).toEqual([]);
    expect(rivalsOf("attendance for the morning batch", "Class 10 Morning", batches)).toEqual([]);
    expect(rivalsOf("Demo student paid", "Demo Student", ["Demo Student", "Demo Student Two"])).toEqual([]);
    expect(rivalsOf("fee for Demo", "Demo Student", ["Demo Student", "Demo Student Two"])).toEqual(["Demo Student Two"]);
  });

  it("text in another script cannot be compared, so the model's pick stands", () => {
    expect(rivalsOf("कक्षा १२ में अनुपस्थित", "Class 12 Science Evening", batches)).toEqual([]);
  });

  it("the model completing 'Class 12' to one batch still ends in a numbered clarification, with no preview", async () => {
    const before = await previews();
    const r = await runTurn({ db, scope: owner, ip: "", llm: stub(call("mark_attendance", { batch: "Class 12 Science Evening", absent: ["Kabir"] })), branchNames: "x" }, "Mark Kabir absent in Class 12");
    expect(r.outcome).toBe("clarification");
    expect(r.cards.some((c) => c.type === "choices")).toBe(true);
    expect(r.cards.some((c) => c.type === "preview")).toBe(false);
    expect(await previews()).toBe(before);
  });

  it("the same call with the full batch name in the message is prepared", async () => {
    const r = await runTurn({ db, scope: owner, ip: "", llm: stub(call("mark_attendance", { batch: "Class 12 Science Evening", absent: ["Kabir"] })), branchNames: "x" }, "Mark Kabir absent in Class 12 Science Evening");
    expect(r.outcome).toBe("preview");
  });
});

describe("one change per message, and structured outcomes", () => {
  it("a second write in the same turn is refused so two confirmations never stack", async () => {
    const llm = stub(
      { content: null, toolCalls: [call("post_notice", { title: "Notice one", body: "First notice", target: "branch", branch: "Geeta Nagar" }).toolCalls[0], call("post_notice", { title: "Notice two", body: "Second notice", target: "branch", branch: "Geeta Nagar" }).toolCalls[0]] },
    );
    const before = await previews();
    const r = await runTurn({ db, scope: adminGeeta, ip: "", llm, branchNames: "Geeta Nagar" }, "post two notices");
    expect(r.cards.filter((c) => c.type === "preview"), r.text).toHaveLength(1);
    expect(await previews()).toBe(before + 1);
    expect(r.outcome).toBe("preview");
  });

  it("reaching for a tool the account does not hold is a denied outcome", async () => {
    const teacher = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
    const r = await runTurn({ db, scope: teacher, ip: "", llm: stub(call("record_fee", { student: "x", amountRupees: 5, mode: "cash" }), { content: "This account cannot record fees.", toolCalls: [] }), branchNames: "Geeta Nagar" }, "fee please");
    expect(r.outcome).toBe("denied");
  });

  it("a plain read is an answer", async () => {
    const r = await runTurn({ db, scope: adminGeeta, ip: "", llm: stub(call("list_batches", {}), { content: "Here they are.", toolCalls: [] }), branchNames: "Geeta Nagar" }, "my batches");
    expect(r.outcome).toBe("answer");
  });
});

describe("the versioned prompt config", () => {
  it("the shipped config adds nothing unexpected, and overrides are applied on top of it", () => {
    const c = applyOverrides(AGENT_CONFIG, { promptRules: ["Extra rule."], toolDescriptions: { fee_dues: "New text" }, loop: { maxSteps: 3, maxToolCallsPerStep: 2 } });
    expect(c.loop.maxSteps).toBe(3);
    expect(systemPrompt("super_admin", "Owner", "Geeta Nagar, Kalyanpur", new Date(), c)).toMatch(/Extra rule\./);
    expect(applyOverrides(AGENT_CONFIG, undefined)).toBe(AGENT_CONFIG);
  });

  it("a single-branch account is told never to ask which branch", () => {
    // The branch NAME is stored text and is no longer part of the instructions (WP-06b finding 3); it reaches the model as data.
    const one = systemPrompt("branch_admin", "Admin", "Geeta Nagar", new Date());
    expect(one).toMatch(/exactly one branch/);
    expect(one).not.toContain("Geeta Nagar");
    expect(systemPrompt("super_admin", "Owner", "Geeta Nagar, Kalyanpur", new Date())).not.toMatch(/exactly one branch/);
  });
});
