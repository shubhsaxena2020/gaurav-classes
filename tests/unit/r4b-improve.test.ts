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
import { refreshReport } from "@/server/ai/agent/reports";
import { todayIST } from "@/lib/money";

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

describe("multiple changes per message, and structured outcomes", () => {
  it("asks a teacher for a batch before offering a branch-wide confirmation", async () => {
    const scope = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
    const llm = stub(call("post_notice", { title: "Holiday", body: "No class today", target: "branch" }));
    const r = await runTurn({ db, scope, ip: "", llm }, "Post a branch notice");
    expect(r.outcome).toBe("clarification");
    expect(r.cards.some(c => c.type === "preview")).toBe(false);
  });

  it("shows the selected branch and staff recipients before posting", async () => {
    const llm = stub(call("post_notice", { title: "Holiday", body: "No class today", target: "branch", branch: "Geeta Nagar" }));
    const r = await runTurn({ db, scope: owner, ip: "", llm }, "Post a notice in Geeta Nagar");
    const card = r.cards.find(c => c.type === "preview");
    expect(card?.preview.lines.find(line => line.label === "To")?.value).toMatch(/Geeta Nagar.*reception/);
  });

  it("rejects an oversized message before planning a truncated request", async () => {
    const calls = { n: 0 };
    const r = await runTurn({ db, scope: adminGeeta, ip: "", calls, llm: stub({ content: "OK", toolCalls: [] }) }, "x".repeat(12001));
    expect(r.text).toContain("12,000");
    expect(calls.n).toBe(0);
  });

  it("waits for clarification before preparing a guessed notice", async () => {
    const before = await previews();
    const llm = stub({ content: null, toolCalls: [
      ...call("post_notice", { title: "Schedule", body: "No class today", target: "branch" }).toolCalls,
      ...call("ask_user", { question: "Which batch?" }).toolCalls,
    ] });
    const r = await runTurn({ db, scope: adminGeeta, ip: "", llm }, "Post a notice about class");
    expect(r.outcome).toBe("clarification");
    expect(await previews()).toBe(before);
  });

  it("offers one confirmation when a model repeats the same notice", async () => {
    const before = await previews();
    const notice = { title: "Schedule", body: "No class today", target: "branch" };
    const llm = stub({ content: null, toolCalls: [
      ...call("post_notice", notice).toolCalls,
      ...call("post_notice", { ...notice, branch: "Geeta Nagar" }).toolCalls,
    ] });
    const r = await runTurn({ db, scope: adminGeeta, ip: "", llm }, "Post one notice");
    expect(r.cards.filter(c => c.type === "preview")).toHaveLength(1);
    expect(await previews()).toBe(before + 1);
  });

  it("six proposals produce at most five distinct confirmations", async () => {
    const llm = stub(
      { content: null, toolCalls: Array.from({ length: 6 }, (_, i) => call("post_notice", { title: "Notice " + i, body: "Notice body", target: "branch", branch: "Geeta Nagar" }).toolCalls[0]) },
    );
    const before = await previews();
    const r = await runTurn({ db, scope: adminGeeta, ip: "", llm, branchNames: "Geeta Nagar" }, "post six notices");
    expect(r.cards.filter((c) => c.type === "preview"), r.text).toHaveLength(5);
    expect(await previews()).toBe(before + 5);
    expect(r.outcome).toBe("preview");
  });

  it("reaching for a tool the account does not hold is a denied outcome", async () => {
    const teacher = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherMath))!);
    const r = await runTurn({ db, scope: teacher, ip: "", llm: stub(call("record_fee", { student: "x", amountRupees: 5, mode: "cash" }), { content: "This account cannot record fees.", toolCalls: [] }), branchNames: "Geeta Nagar" }, "fee please");
    expect(r.outcome).toBe("denied");
  });

  it("a plain read is an answer", async () => {
    const r = await runTurn({ db, scope: adminGeeta, ip: "", llm: stub(call("query_data", { dataset: "batches", show: true }), { content: "Here they are.", toolCalls: [] }), branchNames: "Geeta Nagar" }, "my batches");
    expect(r.outcome).toBe("answer");
  });
});

it("restricts a two-batch student's progress and refreshed attendance to the teacher's own class", async () => {
  const scope = makeScope((await loadAuthedUser(db, DEMO_IDS.teacherPhysics))!);
  const branchId = DEMO_IDS.geeta;
  const [student] = await db.insert(s.students).values({ branchId, name: "Two Batches", phone: "9000070707" }).returning();
  const studentId = student.id;
  const batchId = DEMO_IDS.batchGnMaths10;
  const both = [DEMO_IDS.batchGnScience12, batchId].map(id => ({ branchId, studentId, batchId: id }));
  await db.insert(s.enrolments).values(both.map(row => ({ ...row, joinedOn: todayIST() })));
  // The live report reads counted sheets, the saved progress card reads the monthly summary.
  await db.insert(s.attendanceSheets).values(both.map(row => ({ branchId, batchId: row.batchId, sheetDate: todayIST(), rosterSize: 1 }))).onConflictDoNothing();
  await db.execute(sql`insert into attendance_exceptions(sheet_id, student_id, code)
    select id, ${studentId}, 'absent' from attendance_sheets where batch_id=${batchId} and sheet_date=${todayIST()} and counts`);
  await db.insert(s.attendanceMonthly).values(both.map((row, i) => ({ ...row, month: todayIST().slice(0, 7), classes: 1, absent: i, present: 1 - i })));
  const startsAt = new Date(Date.now() - 7200000), endsAt = new Date(Date.now() - 3600000);
  const [test] = await db.insert(s.tests).values({ batchId, branchId, title: "Maths only", status: "published", startsAt, endsAt, durationMin: 60, resultsPublishedAt: endsAt }).returning();
  await db.insert(s.testQuestions).values({ testId: test.id, branchId, ord: 1, type: "numeric", body: "One plus one", answer: { value: 2 }, marks: 100 });
  await db.insert(s.attempts).values({ testId: test.id, ...both[1], startedAt: startsAt, deadlineAt: endsAt, submittedAt: endsAt, scoreHundredths: 0 });
  const source = { tool: "student_progress", args: { student: studentId } };
  const report = (scope: Scope) => refreshReport({ db, scope, ip: "", now: new Date() }, source);
  const all = await report(adminGeeta);
  expect(all.type === "report" && all.sections[0].rows?.[0][0]).toBe("Maths only");
  const card = (await runTurn({ db, scope, ip: "", llm: stub(call("person_report", { name: student.name, kind: "student" }), { content: "Here", toolCalls: [] }) }, "Show progress")).cards[0];
  expect(card.type).toBe("report");
  if (card.type !== "report") throw Error("Missing learner report");
  expect(JSON.stringify(card)).not.toContain("Maths only");
  expect(card.sections.find(section => section.heading === "Test results")?.rows).toEqual([]);
  expect(card.stats).toContainEqual({ label: "Latest attendance", value: "100%" });
  const result = await report(scope);
  expect(result.type === "report" && result.sections[0].rows).toEqual([]);
  expect(result.type === "report" && result.sections[2].chart?.series[0].values).toEqual([100]);
});

describe("the versioned prompt config", () => {
  it("the shipped config adds nothing unexpected, and overrides are applied on top of it", () => {
    const c = applyOverrides(AGENT_CONFIG, { promptRules: ["Extra rule."], toolDescriptions: { fee_dues: "New text" }, loop: { maxSteps: 3, maxToolCallsPerStep: 2 } });
    expect(c.loop.maxSteps).toBe(3);
    expect(systemPrompt("super_admin", "Owner", "Geeta Nagar, Kalyanpur", new Date(), c)).toMatch(/Extra rule\./);
    expect(applyOverrides(AGENT_CONFIG, undefined)).toBe(AGENT_CONFIG);
  });

  it("a single-branch account is told never to ask which branch", () => {
    expect(systemPrompt("branch_admin", "Admin", "Geeta Nagar", new Date())).toMatch(/exactly one branch \(Geeta Nagar\)/);
    expect(systemPrompt("super_admin", "Owner", "Geeta Nagar, Kalyanpur", new Date())).not.toMatch(/exactly one branch/);
  });
});
