/** WP-07 paper studio on the in-process test database (never a real project): blueprint-driven draft, key separation, all-or-nothing save, release gate. */
import { describe, it, expect, beforeAll } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";
import { generateTest } from "@/server/ai/testgen/generate";
import { getReviewTest, markReviewed } from "@/server/ai/testgen/review";
import { setTestPublished } from "@/server/tests";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import type { ChatLlm } from "@/server/ai/agent/llm";
import { Blueprint, blueprintToParams } from "@/server/harness/studio/blueprint";
import { paperReleaseStatus } from "@/server/harness/studio/release";
import paperStatus from "@/server/harness/tools/paper-status.tool";
import paperBlueprint from "@/server/harness/tools/paper-blueprint.tool";

let db: DB;
let owner: Scope;
const BATCH = DEMO_IDS.batchKdBank;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}

/** The scripted model, recording every message it is sent; optionally failing on the nth generate call. */
function spy(failGenerateOn?: number) {
  const seen: { task: string; text: string }[] = [];
  let gen = 0;
  const inner = scriptedLlm();
  const llm: ChatLlm = {
    name: "scripted",
    model: "scripted-v1",
    async chat(messages, opts) {
      const sys = messages[0]?.role === "system" ? messages[0].content : "";
      const task = sys.split("\n")[0];
      seen.push({ task, text: messages.map((m) => ("content" in m ? String(m.content) : "")).join("\n") });
      if (task === "TASK:GENERATE_QUESTIONS" && ++gen === failGenerateOn) throw new Error("model unavailable");
      return inner.chat(messages, opts);
    },
  };
  return { llm, seen };
}

const n = async (t: Parameters<DB["select"]>[0] extends never ? never : Parameters<ReturnType<DB["select"]>["from"]>[0]) => (await db.select({ n: sql<number>`count(*)::int` }).from(t))[0].n;
const counts = async () => ({ tests: await n(s.tests), testQuestions: await n(s.testQuestions), questions: await n(s.questions), meta: await n(s.aiQuestionMeta), runs: await n(s.aiGenerationRuns) });

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  for (const b of [DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]) {
    await setSwitch(db, owner, b, "assistant", true);
    await setSwitch(db, owner, b, "test_generator", true);
  }
});

const bp = (count: number) => Blueprint.parse({ batchId: BATCH, exam: "SSC CGL Tier 1", title: "Weekly quant", sections: [{ name: "Quant", subject: "Quantitative Aptitude", count }], mix: { easy: 30, medium: 40, hard: 30 }, marks: 2, negative: 0.5 });

describe("blueprint-driven draft with a second solver", () => {
  let testId: string;
  const first = spy();
  const second = spy();

  it("builds a full draft that meets the blueprint, never publishes, and a second solver adds its own flags", async () => {
    // The second solver is the first one's twin but always picks the first option, so it disagrees on most questions.
    const picky: ChatLlm = { ...second.llm, async chat(m, o) { const r = await second.llm.chat(m, o); return { ...r, content: r.content ? JSON.stringify((JSON.parse(r.content) as { id: string }[]).map((x) => ({ id: x.id, choice: 0, value: null, ambiguous: false, multiple_correct: false }))) : r.content }; } };
    const r = await generateTest({ db, scope: owner, ip: "", llm: first.llm, solver2: picky }, blueprintToParams(bp(16)));
    testId = r.testId;
    expect(r.stats.accepted).toBe(16);
    const t = await getReviewTest(db, owner, testId);
    expect(t.test.status).toBe("draft");
    expect(t.rows).toHaveLength(16);
    expect(t.rows[0].marks).toBe(200);
    expect(t.rows[0].negative).toBe(50);
    expect(t.rows.some((q) => q.flagReasons.some((f) => f.startsWith("solver 2:")))).toBe(true);
  });

  it("no solver or generator message carries a generated key or explanation", async () => {
    const t = await getReviewTest(db, owner, testId);
    const solverTexts = [...first.seen, ...second.seen].filter((m) => m.task === "TASK:SOLVE_QUESTIONS");
    expect(solverTexts.length).toBeGreaterThan(0);
    for (const m of solverTexts) {
      expect(m.text).not.toMatch(/"answer"|"explanation"|numeric_answer|"calc"/);
      for (const q of t.rows) expect(m.text).not.toContain(q.explanation);
    }
  });

  it("release is blocked while flagged questions are unreviewed, and the status tool reports counts only", async () => {
    const st = await paperReleaseStatus(db, owner, testId);
    expect(st.flagged).toBeGreaterThan(0);
    expect(st.releasable).toBe(false);
    await expect(setTestPublished(db, owner, testId, true)).rejects.toThrow(/AI-flagged/);
    const ctx = { db, scope: owner } as never;
    const out = await paperStatus.run(ctx, { testId }) as { ok: boolean; unreviewed: number };
    expect(out.ok).toBe(true);
    expect(out.unreviewed).toBe(st.unreviewed);
    expect(JSON.stringify(out)).not.toMatch(/explanation|options|body|answer/);
    const t = await getReviewTest(db, owner, testId);
    for (const q of t.rows.filter((x) => x.flagged)) await markReviewed(db, owner, testId, q.id);
    expect((await paperReleaseStatus(db, owner, testId)).releasable).toBe(true);
  });

  it("paper_status refuses another user's test id without leaking", async () => {
    const stranger = await scopeFor(DEMO_IDS.teacherMath);
    const out = await paperStatus.run({ db, scope: stranger } as never, { testId }) as { ok: boolean; reason?: string };
    expect(out).toEqual({ ok: false, reason: "Test not found or not yours to manage." });
  });
});

describe("paper_blueprint tool", () => {
  it("plans without touching the database or a model", async () => {
    const before = await counts();
    const out = await paperBlueprint.run({ db, scope: owner, userText: "" } as never, { batch: "kakadeo", exam: "SSC", sections: [{ name: "Quant", subject: "", count: 10, topics: [] }], mix: { easy: 30, medium: 40, hard: 30 }, marks: 1, negative: 0, instructions: "" } as never) as { ok: boolean; total?: number; reason?: string };
    expect(await counts()).toEqual(before);
    expect(out.ok === true ? out.total : out.reason).toBeDefined();
  });
});

describe("all or nothing", () => {
  it("when the 3rd chunk fails, no test, question, flag or run row is left behind", async () => {
    const before = await counts();
    const { llm } = spy(3);
    await expect(generateTest({ db, scope: owner, ip: "", llm }, blueprintToParams(bp(20)))).rejects.toThrow(/no test was saved/);
    expect(await counts()).toEqual(before);
  });

  it("the same failure WITHOUT requireFull still saves the shorter draft (the old behaviour is unchanged)", async () => {
    const { llm } = spy(3);
    const p = blueprintToParams(bp(20));
    const r = await generateTest({ db, scope: owner, ip: "", llm }, { ...p, requireFull: false, title: "partial ok" });
    expect(r.stats.accepted).toBeLessThan(20);
    const [t] = await db.select().from(s.tests).where(eq(s.tests.id, r.testId));
    expect(t.status).toBe("draft");
  });
});
