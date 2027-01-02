/**
 * R9a: the data-minimisation boundary (H1), provenance of external text (M1), prompt and preview retention (L2) and English only.
 * The assertions are made on the EXACT request each AI feature hands to the model/provider (captured by a spy), not on a log copy.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import type { AiProvider } from "@/server/ai/provider";
import type { ChatLlm, ChatMessage, ChatResult } from "@/server/ai/agent/llm";
import { Boundary, DataBoundaryError, guardLlm, outbound, outboundText, rosterNames } from "@/server/ai/boundary";
import { chatHistory, clearHistory, runTurn, systemPrompt } from "@/server/ai/agent/loop";
import { confirmPending } from "@/server/ai/agent/pending";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import { draftFeeReminders } from "@/server/ai/fee-reminders";
import { generateMcqDrafts, MIN_NOTES_CHARS } from "@/server/ai/mcq";
import { generateTest } from "@/server/ai/testgen/generate";
import { runRetention } from "@/server/retention";
import { EXCLUDED_COLUMNS, EXCLUDED_TABLES } from "@/server/backup";
import { demoMcqs } from "@/server/ai/provider";
import { toolDefs, allTools } from "@/server/ai/agent/tools";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let teacherMath: Scope;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}
const call = (name: string, args: unknown): ChatResult => ({ content: null, toolCalls: [{ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const say = (content: string): ChatResult => ({ content, toolCalls: [] });

/** A model that records the exact messages of every request, then answers from a script (or a function of what it saw). */
function spy(...steps: (ChatResult | ((m: ChatMessage[]) => ChatResult))[]): ChatLlm & { requests: ChatMessage[][]; wire: () => string } {
  const requests: ChatMessage[][] = [];
  let i = 0;
  return {
    name: "spy",
    model: "spy-1",
    requests,
    wire: () => JSON.stringify(requests),
    async chat(messages) {
      requests.push(JSON.parse(JSON.stringify(messages)));
      const step = steps[Math.min(i++, steps.length - 1)];
      return typeof step === "function" ? step(messages) : step;
    },
  };
}

/** Every identifiable string in the database: student and guardian names, every phone number, every e-mail address. */
async function personal() {
  const st = await db.select({ n: s.students.name, g: s.students.guardianName, p: s.students.phone, gp: s.students.guardianPhone }).from(s.students);
  const us = await db.select({ p: s.users.phone, e: s.users.email }).from(s.users);
  return {
    names: [...st.map((x) => x.n), ...st.map((x) => x.g)].filter((n) => !!n && n.length > 3),
    phones: [...st.map((x) => x.p), ...st.map((x) => x.gp), ...us.map((x) => x.p)].filter((p): p is string => !!p && p.length >= 8),
    emails: us.map((x) => x.e).filter((e): e is string => !!e),
  };
}
async function assertNothingPersonal(wire: string, label: string) {
  const { names, phones, emails } = await personal();
  const low = wire.toLowerCase();
  expect(names.length).toBeGreaterThan(3);
  for (const n of names) expect(low, `${label}: name "${n}" left the server`).not.toContain(n.toLowerCase());
  for (const p of phones) expect(wire, `${label}: phone ${p} left the server`).not.toContain(p);
  for (const e of emails) expect(low, `${label}: e-mail ${e} left the server`).not.toContain(e.toLowerCase());
  expect(wire, `${label}: a 10-digit number left the server`).not.toMatch(/(?<!\d)\d{10}(?!\d)/);
}

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  teacherMath = await scopeFor(DEMO_IDS.teacherMath);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) {
    for (const f of ["assistant", "test_generator", "fee_reminder", "mcq_generator"]) await setSwitch(db, owner, b, f, true);
  }
});
afterEach(async () => {
  delete process.env.AI_LOG_PROMPTS;
  await db.delete(s.aiCalls).where(inArray(s.aiCalls.feature, ["assistant", "test_generator"]));
});

const ctx = (scope: Scope, llm: ChatLlm) => ({ db, scope, ip: "127.0.0.1", llm, branchNames: "test" });

describe("Boundary: opaque references, local rehydration, fail closed", () => {
  const names = ["Aarav Demo Sharma", "Diya Demo Verma"];
  const text = "Aarav Demo Sharma paid on 2026-12-20, call 98765 43210 or +91 9876543210, mail aarav@example.com, Rs 1,20,000, receipt GC-2026-000123. diya is late; Verma asked about it.";

  it("lets large totals of a table through and still hides every number that could be a contact", () => {
    const b = new Boundary({ names: [] });
    const table = '{"total":2160000,"net":-1234567.5,"values":[1250000,900,null,23456789],"last":123456789}';
    expect(b.out(table)).toBe(table);
    expect(b.leaks(JSON.stringify({ messages: [{ content: table }] }))).toEqual([]);
    for (const text of ['{"phone":"2345678"}', '{"phone":9876543210}', '{"values":[9876543210]}', "call 2345678", "Ravi,2345678,Maths", "total: 2160000", '{"note":"[1,2345678]"}'])
      { expect(b.out(text), text).toContain("[PHONE_"); expect(b.leaks(JSON.stringify({ content: text })), text).toEqual(["phone"]); }
  });

  it("hides names (full and parts), phones and e-mails, and leaves dates, amounts and receipt numbers alone", () => {
    const b = new Boundary({ names });
    const out = b.out(text);
    expect(out).not.toMatch(/Aarav|Diya|Sharma|Verma|98765|9876543210|@/i);
    expect(out).toContain("2026-12-20");
    expect(out).toContain("1,20,000");
    expect(out).toContain("GC-2026-000123");
    expect(out).toMatch(/\[STU_[a-z]{5}_\d+\]/);
    expect(b.leaks(out)).toEqual([]);
  });

  it("references are random per run: two runs cannot be linked, and a reference from another run restores nothing", () => {
    const a = new Boundary({ names });
    const c = new Boundary({ names });
    const oa = a.out("Aarav Demo Sharma");
    const oc = c.out("Aarav Demo Sharma");
    expect(oa).not.toBe(oc);
    expect(a.salt).not.toBe(c.salt);
    expect(c.in(oa)).not.toContain("Aarav");
    expect(a.in(oa)).toBe("Aarav Demo Sharma");
  });

  it("words that stand together are one person, also when the roster only knows the parts apart", () => {
    const b = new Boundary({ names: ["Aditi Singh", "Diya Demo Verma"] });
    const out = b.out("full status report of aditi  verma, and of Diya Demo Verma");
    expect(out).toMatch(/^full status report of \[STU_[a-z]{5}_1\], and of \[STU_[a-z]{5}_2\]$/);
    // each word comes back the way the roster spells it, however it was typed
    expect(b.in(out)).toBe("full status report of Aditi Verma, and of Diya Demo Verma");
    expect(b.out("Aditi, Verma").match(/STU_/g)).toHaveLength(2);
    expect(new Boundary({ names: ["Aditi", "Diya Verma"] }).out("Aditi Verma")).toMatch(/^\[STU_[a-z]{5}_1\]$/);
  });

  it("the full name of a member of staff stays whole; the same name on the roster, and a lone part, stay hidden", () => {
    const b = new Boundary({ names: ["Diya Demo Verma", "Neha Gupta"], staff: ["Abhishek Verma", "Neha Gupta", "Verma"] });
    const out = b.out("Report on abhishek verma. Neha Gupta. Verma. Diya Demo Verma");
    expect(out).toMatch(/^Report on abhishek verma\. \[STU_[a-z]{5}_1\]\. \[STU_[a-z]{5}_2\]\. \[STU_[a-z]{5}_3\]$/);
    expect(b.leaks(out)).toEqual([]);
    expect(b.leaks("Neha Gupta")).toEqual(["name"]);
    expect(b.namesIn("Abhishek Verma teaches Diya")).toEqual(["Diya"]);
  });

  it("the same value is the same reference within a run, and rehydration returns the real value (also inside tool-call arguments)", () => {
    const b = new Boundary({ names });
    const ref = b.out("9876543210");
    expect(b.out("number 9876543210 again")).toContain(ref);
    const r = b.inResult({ content: `ok ${ref}`, toolCalls: [{ id: "1", type: "function", function: { name: "x", arguments: JSON.stringify({ phone: ref, nested: [ref] }) } }] });
    expect(r.content).toBe("ok 9876543210");
    expect(JSON.parse(r.toolCalls[0].function.arguments)).toEqual({ phone: "9876543210", nested: ["9876543210"] });
  });

  it("a run that must not restore (generated questions) gets neutral words, never a real name", () => {
    const b = new Boundary({ names, inbound: "neutral" });
    expect(b.in(b.out("Aarav bought 5 apples"))).toBe("the student bought 5 apples");
  });

  it("fails closed: a request that still holds a name, number or address is refused, not sent", () => {
    const b = new Boundary({ names });
    expect(() => b.assertClean({ x: "write to aarav@example.com" })).toThrow(DataBoundaryError);
    expect(() => b.assertClean({ x: "Diya called" })).toThrow(DataBoundaryError);
    expect(() => b.assertClean({ x: "call 9876543210" })).toThrow(DataBoundaryError);
    expect(() => outbound(b, [{ role: "user", content: "Diya 9876543210 d@e.co" }])).not.toThrow(); // outbound scrubs first, then checks
    expect(() => outboundText(b, { system: "s", prompt: "Diya", payload: { n: "Aarav" } })).not.toThrow();
  });

  it("guardLlm lets future tools talk to a raw model through the boundary", async () => {
    const inner = spy(say("[never matches]"));
    const g = guardLlm(inner, new Boundary({ names }));
    await g.chat([{ role: "user", content: "Diya Demo Verma 9876543210" }]);
    expect(inner.wire()).not.toMatch(/Diya|Verma|9876543210/);
  });
});

describe("H1: the assistant sends no student name, phone or e-mail (exact outbound messages)", () => {
  it("look-ups, fee status, attendance and a user message that carries a phone and an e-mail", async () => {
    const llm = spy(call("find_students", { query: "Aarav" }), call("fee_dues", { student: "Aarav" }), call("top_dues", { top: 5 }), say("done"));
    await runTurn(ctx(adminGeeta, llm), "find Aarav; his parent number is 9000001001 and e-mail aarav.parent@example.com");
    expect(llm.requests.length).toBe(4);
    const wire = llm.wire();
    expect(wire).toMatch(/\[STU_[a-z]{5}_\d+\]/); // the model did get something to work with
    await assertNothingPersonal(wire, "assistant");
    expect(wire).not.toContain("phoneLast4"); // phone suffixes are not handed out either
  });

  it("a tool-call argument that is a reference reaches the tool as the real value (add student by the number the user typed)", async () => {
    const llm = spy((m) => {
      const last = [...m].reverse().find((x) => x.role === "user");
      const ref = /\[PHONE_[a-z]{5}_\d+\]/.exec(last && "content" in last ? String(last.content) : "")?.[0];
      return call("add_student", { name: "Zed Newname", phone: ref, branch: "Geeta Nagar" });
    });
    const r = await runTurn(ctx(adminGeeta, llm), "add student Zed Newname phone 9000008888");
    expect(llm.wire()).not.toContain("9000008888");
    const card = r.cards.find((c) => c.type === "preview") as { preview: { lines: { label: string; value: string }[] } };
    expect(card.preview.lines.find((l) => l.label === "Mobile")?.value).toBe("9000008888");
  });

  it("the system prompt no longer names the user, and the user's name never leaves", async () => {
    const p = systemPrompt("admin", "Geeta Admin Person", "Geeta Nagar", new Date());
    expect(p).not.toContain("Geeta Admin Person");
    expect(p).not.toContain("The user is");
  });

  it("a model reply that echoes a reference is shown to the user with the real name", async () => {
    const llm = spy(
      call("person_report", { name: "Aarav", kind: "student" }),
      (m) => {
        const tool = [...m].reverse().find((x) => x.role === "tool");
        const ref = /\[STU_[a-z]{5}_\d+\]/.exec(tool && "content" in tool ? String(tool.content) : "")?.[0] ?? "?";
        return say(`Found ${ref}.`);
      },
    );
    const r = await runTurn(ctx(adminGeeta, llm), "find Aarav");
    expect(r.text).toMatch(/^Found \S+/);
    expect(r.text).not.toMatch(/\[STU_/);
    expect(r.text).toMatch(/Aarav/);
  });
});

describe("H1: the test generator sends no student data (generator and solver requests)", () => {
  it("free-text instructions and a title that carry names, phones and e-mails are minimised in every request", async () => {
    const inner = scriptedLlm();
    const seen: string[] = [];
    const llm: ChatLlm = { name: "spy", model: "spy", async chat(messages, opts) { seen.push(JSON.stringify(messages)); return inner.chat(messages, opts); } };
    const r = await generateTest({ db, scope: owner, ip: "", llm }, { batchId: DEMO_IDS.batchKdBank, exam: "SSC CGL Tier 1", count: 6, instructions: "Use the style Aarav Demo Sharma liked; ask her mother on 9000001001 or aarav.parent@example.com. Diya Verma too.", title: "Mock for Aarav Demo Sharma" } as never);
    expect(seen.length).toBeGreaterThanOrEqual(2); // a writer call and a solver call
    await assertNothingPersonal(seen.join("\n"), "test generator");
    expect(seen.join("\n")).toMatch(/\[STU_[a-z]{5}_\d+\]/);
    // the saved draft never carries a real student's name back in
    const qs = await db.select({ b: s.questions.body, e: s.questions.explanation }).from(s.questions);
    for (const q of qs.slice(-6)) expect(`${q.b} ${q.e}`).not.toMatch(/Aarav|Diya|Verma|Sharma|9000001001/);
    expect(r.testId).toBeTruthy();
  });

  it("the web-search query goes through the boundary too", async () => {
    let query = "";
    const search = { async search(q: string) { query = q; return []; } };
    await generateTest({ db, scope: owner, ip: "", llm: scriptedLlm(), search } as never, { batchId: DEMO_IDS.batchKdBank, exam: "Aarav Demo Sharma special", count: 5, useWeb: true } as never);
    expect(query).not.toMatch(/Aarav|Sharma/);
  });
});

describe("H1: MCQ drafts and fee reminders", () => {
  const NOTES = `Photosynthesis is the process by which green plants prepare their own food using sunlight. Chlorophyll in the leaves absorbs the sunlight. Carbon dioxide enters through tiny pores called stomata. Water is absorbed from the soil by the roots and carried to the leaves. The plant releases oxygen as a by-product of the process. Glucose produced is stored as starch. Aarav Demo Sharma asked on 9000001001 whether sunlight is necessary; write to aarav.parent@example.com. Diya Demo Verma agrees. Without sunlight, the process of photosynthesis stops completely.`;

  it("chapter notes: the provider receives system, prompt and payload without names, phones or e-mails", async () => {
    expect(NOTES.length).toBeGreaterThan(MIN_NOTES_CHARS);
    let sent = "";
    const provider: AiProvider = { name: "spy", model: "x", async complete(req) { sent = JSON.stringify(req); return JSON.stringify(demoMcqs(String(req.payload?.notes), 3, "easy")); } };
    const [subj] = await db.select().from(s.subjects);
    const r = await generateMcqDrafts(db, teacherMath, { batchId: DEMO_IDS.batchGnMaths10, subjectId: subj.id, chapter: "Aarav Demo Sharma's chapter", notes: NOTES, count: 3, difficulty: "easy", provider });
    expect(r.drafts.length).toBeGreaterThan(0);
    await assertNothingPersonal(sent, "mcq");
    expect(sent).toMatch(/\[STU_[a-z]{5}_\d+\]/);
    expect(sent).toMatch(/\[PHONE_/);
    expect(sent).toMatch(/\[EMAIL_/);
    for (const d of r.drafts) expect(`${d.body} ${d.explanation} ${(d.options as string[]).join(" ")}`).not.toMatch(/Aarav|Sharma|Diya|\[STU_/);
  });

  it("fee reminders: the provider receives no name, no batch label, no amount and no exact overdue age", async () => {
    let sent = "";
    const provider: AiProvider = { name: "spy", model: "x", async complete(req) { sent = JSON.stringify(req); return "Hello. A gentle reminder: the fee of {amount} for {student} ({batch}) is pending. Thank you."; } };
    const r = await draftFeeReminders(db, adminGeeta, { branchId: DEMO_IDS.geeta, provider });
    expect(r.drafts.length).toBeGreaterThan(0);
    await assertNothingPersonal(sent, "fee reminders");
    for (const d of r.drafts) {
      expect(sent).not.toContain(d.batchName);
      expect(sent).not.toMatch(new RegExp(`\\b${d.daysOverdue}\\s+days`));
    }
    expect(sent).toMatch(/overdue/);
    // names and amounts are filled in locally, after the answer
    expect(r.drafts[0].message).toContain(r.drafts[0].studentName);
  });
});

describe("M1: text other people wrote is marked, kept out of write planning and out of later turns", () => {
  it("attendance and batch lookups allow a requested change with a review warning", async () => {
    for (const read of [call("query_data", { dataset: "attendance" }), call("query_data", { dataset: "batches" })]) {
      const llm = spy(read, call("mark_attendance", { batch: "Class 10 Morning", absent: ["Aarav"] }), say("done"));
      const r = await runTurn(ctx(adminGeeta, llm), "who is absent in Class 10 Morning and mark Aarav absent");
      expect(r.cards.find(c => c.type === "preview")?.preview.lines).toContainEqual(expect.objectContaining({ label: "Sources" }));
    }
  });

  it("a result, error or question that quotes a student name taints the turn whatever the tool author flagged", async () => {
    // A person report is not flagged as other people's text, but its answer carries the stored name.
    const llm = spy(call("person_report", { name: "Aarav", kind: "student" }), call("post_notice", { title: "Hello all", body: "Hello everyone here", target: "batch", batch: "Class 10 Morning" }), say("done"));
    const r = await runTurn(ctx(adminGeeta, llm), "fees of the first student then post a notice to Class 10 Morning");
    expect(r.cards.find(c => c.type === "preview")?.preview.lines).toContainEqual(expect.objectContaining({ label: "Wording" }));
  });

  it("a name the user typed themselves does not taint (a normal write still works)", async () => {
    const llm = spy(call("record_fee", { student: "Aarav", amountRupees: 100, mode: "cash" }));
    const r = await runTurn(ctx(adminGeeta, llm), "record fee of 100 cash for Aarav");
    expect(r.cards.some((c) => c.type === "preview")).toBe(true);
  });

  it("an answer from a tainted turn returns as delimited data on the next turn", async () => {
    await clearHistory(db, adminGeeta.userId);
    const first = spy(call("person_report", { name: "Aarav", kind: "student" }), say("SECRET-FROM-TAINTED-TURN absent: someone"));
    await runTurn(ctx(adminGeeta, first), "how is Aarav doing");
    const shown = await chatHistory(db, adminGeeta.userId);
    expect(shown.at(-1)?.content).toContain("SECRET-FROM-TAINTED-TURN");
    expect((await db.select().from(s.aiChatMessages).where(and(eq(s.aiChatMessages.userId, adminGeeta.userId), eq(s.aiChatMessages.role, "assistant"))))[0].tainted).toBe(true);
    const second = spy(say("ok"));
    await runTurn(ctx(adminGeeta, second), "thanks");
    expect(second.wire()).toMatch(/<<<TOOL_DATA[\s\S]*SECRET-FROM-TAINTED-TURN[\s\S]*TOOL_DATA>>>/);
  });
});

describe("L2: retention of prompts and previews", () => {
  it("prompt bodies are not stored by default; only sizes. AI_LOG_PROMPTS=1 stores the minimised copy, never the original", async () => {
    await runTurn(ctx(adminGeeta, spy(call("find_students", { query: "Aarav" }), say("done"))), "find Aarav 9000001001");
    let rows = await db.select().from(s.aiCalls).where(eq(s.aiCalls.userId, adminGeeta.userId));
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.prompt === "" && r.promptChars > 0)).toBe(true);
    await db.delete(s.aiCalls).where(inArray(s.aiCalls.feature, ["assistant", "test_generator"]));
    process.env.AI_LOG_PROMPTS = "1";
    await runTurn(ctx(adminGeeta, spy(call("find_students", { query: "Aarav" }), say("done"))), "find Aarav 9000001001");
    rows = await db.select().from(s.aiCalls).where(eq(s.aiCalls.userId, adminGeeta.userId));
    expect(rows.some((r) => r.prompt.includes("[STU_"))).toBe(true);
    await assertNothingPersonal(rows.map((r) => r.prompt).join("\n"), "logged prompt");
  });

  it("clearing the conversation also cancels and scrubs a waiting preview and blanks stored prompts", async () => {
    process.env.AI_LOG_PROMPTS = "1";
    const r = await runTurn(ctx(adminGeeta, spy(call("add_student", { name: "Clear Me Out", phone: "9000009911", branch: "Geeta Nagar" }))), "add student Clear Me Out phone 9000009911");
    const card = r.cards.find((c) => c.type === "preview") as { actionId: string };
    expect(JSON.stringify((await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, card.actionId)))[0].payload)).toContain("9000009911");
    await clearHistory(db, adminGeeta.userId);
    const row = (await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, card.actionId)))[0];
    expect(row.status).toBe("cancelled");
    expect(row.payload).toEqual({});
    expect(JSON.stringify(row.preview)).not.toContain("9000009911");
    expect((await db.select().from(s.aiChatMessages).where(eq(s.aiChatMessages.userId, adminGeeta.userId))).length).toBe(0);
    expect((await db.select().from(s.aiCalls).where(eq(s.aiCalls.userId, adminGeeta.userId))).every((c) => c.prompt === "")).toBe(true);
    expect(await confirmPending(db, adminGeeta, card.actionId)).toMatchObject({ ok: false });
  });

  it("retention: an expired preview is scrubbed in the chat card as well as in the pending row; old stored prompts are blanked", async () => {
    const r = await runTurn(ctx(adminGeeta, spy(call("add_student", { name: "Expire Card", phone: "9000009922", branch: "Geeta Nagar" }))), "add student Expire Card phone 9000009922");
    const card = r.cards.find((c) => c.type === "preview") as { actionId: string };
    const later = new Date(Date.now() + 3 * 3600_000);
    await db.insert(s.aiCalls).values({ branchId: DEMO_IDS.geeta, userId: adminGeeta.userId, feature: "assistant", provider: "x", status: "ok", prompt: "old prompt body", promptChars: 15, createdAt: new Date(Date.now() - 9 * 86_400_000) });
    const out = await runRetention(db, { now: later });
    expect(out.removed.ai_pending_scrub).toBeGreaterThan(0);
    expect(out.removed.ai_call_prompts).toBeGreaterThan(0);
    const chat = JSON.stringify((await db.select().from(s.aiChatMessages).where(eq(s.aiChatMessages.userId, adminGeeta.userId))).map((m) => m.cards));
    expect(chat).not.toContain("9000009922");
    expect((await db.select().from(s.aiPendingActions).where(eq(s.aiPendingActions.id, card.actionId)))[0].payload).toEqual({});
    expect((await db.select().from(s.aiCalls).where(eq(s.aiCalls.prompt, "old prompt body"))).length).toBe(0);
  });

  it("backups carry neither the assistant's chat and previews nor stored prompt text", () => {
    expect(EXCLUDED_TABLES).toEqual(expect.arrayContaining(["ai_chat_messages", "ai_pending_actions"]));
    expect(EXCLUDED_COLUMNS.ai_calls).toContain("prompt");
  });
});

describe("English only", () => {
  it("rule 4 says replies are English; no Hinglish-specific instruction or example is left in the prompt, tools or generator", () => {
    const p = systemPrompt("super_admin", "x", "y", new Date());
    expect(p).toMatch(/Always reply in clear, simple English/);
    expect(p).not.toMatch(/Never switch to Hinglish|language of the user|'aaj'|'kal'|Devanagari/);
    const defs = JSON.stringify(toolDefs(allTools()));
    // The one language choice is for the column headings of a file, when the person asks for it.
    expect(defs).not.toMatch(/hinglish/i);
    expect(defs.replace(/"heading_language":\{[^}]*\}/g, "")).not.toMatch(/"hi"/);
  });

  it("the generator accepts English only", async () => {
    const { GenerateParams } = await import("@/server/ai/testgen/generate");
    expect(GenerateParams.safeParse({ batchId: DEMO_IDS.batchKdBank, language: "hinglish" }).success).toBe(false);
    expect(GenerateParams.parse({ batchId: DEMO_IDS.batchKdBank }).language).toBe("en");
  });

  it("rosterNames returns the whole roster of the caller's scope, with guardians", async () => {
    const n = await rosterNames(db, owner);
    const all = await db.select({ n: s.students.name }).from(s.students);
    expect(n.length).toBeGreaterThanOrEqual(all.length);
  });
});
