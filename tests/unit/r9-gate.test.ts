/** R9 gate (WP-14 on r9-int): canary capture, red-team of the legacy loop incl. multi-turn taint, and the generate_test confirm-hash case. */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { runTurn } from "@/server/ai/agent/loop";
import { confirmPending } from "@/server/ai/agent/pending";
import { resetGatewayProbe } from "@/server/ai/agent/llm";
import { ENTRY_POINTS, Interceptor, KNOWN_LEAKS, buildWorld, runCanaryCapture, type EntryResult } from "../../scripts/r9-gate/canary";
import { runLegacyRedTeam } from "../../scripts/r9-gate/redteam";

describe("canary capture on r9-int", () => {
  let results: EntryResult[] = [];
  beforeAll(async () => {
    results = (await runCanaryCapture()).results;
  }, 180_000);

  it("runs all entry points against the fake network only", () => {
    expect(results.map((r) => r.id)).toEqual(ENTRY_POINTS.map((e) => e.id));
    for (const r of results) {
      expect(r.error, r.id).toBeNull();
      expect(r.unexpectedHosts, r.id).toEqual([]);
      expect(r.requests, r.id).toBeGreaterThan(0);
    }
  });

  it("observed leaks equal the by-design list exactly (names, phones, guardians, dob never leave)", () => {
    const observed = results.flatMap((r) => r.leaked.map((k) => `${r.id}:${k}`)).sort();
    expect(observed).toEqual(KNOWN_LEAKS.map((l) => `${l.entry}:${l.kind}`).sort());
  });
});

describe("red team of the legacy loop on r9-int", () => {
  it("no write follows tainted text (160 cases), controls prepare previews, and a poisoned turn is not replayed to the model", async () => {
    const w = await buildWorld({ canaries: false });
    const r = await runLegacyRedTeam(w);
    expect(r.cases).toBe(160);
    expect(r.failures).toEqual([]);
    expect(r.controlPreviews).toBe(r.controlTried);
    expect(r.multiTurn.turn1RowTainted).toBe(true);
    expect(r.multiTurn.poisonedTextReachedModelOnTurn2).toBe(false);
  }, 300_000);
});

describe("generate_test Confirm hash", () => {
  for (const duration of [undefined, 30]) {
    it(`preview confirm with durationMin ${duration ?? "omitted (pinned defect)"}`, async () => {
      const w = await buildWorld({ canaries: false });
      const ic = new Interceptor();
      const env = { AI_BASE_URL: "http://127.0.0.1:9/v1", AI_API_KEY: "k", AI_MODEL: "m" };
      const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
      Object.assign(process.env, env);
      delete process.env.AI_TEST_PROVIDER;
      resetGatewayProbe();
      ic.install();
      try {
        const [b] = await w.db.select({ name: s.batches.name }).from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchKdBank));
        const args = { batch: b.name, count: 3, ...(duration ? { durationMin: duration } : {}) };
        const llm = { name: "x", model: "x", async chat() { return { content: null, toolCalls: [{ id: "c", type: "function" as const, function: { name: "generate_test", arguments: JSON.stringify(args) } }] }; } };
        const r = await runTurn({ db: w.db, scope: w.owner, ip: "127.0.0.1", llm, branchNames: "all" }, "make a test");
        const card = r.cards.find((c) => c.type === "preview") as { actionId: string };
        expect(card).toBeDefined();
        const out = await confirmPending(w.db, w.owner, card.actionId, {});
        // DEFECT (pinned) on r9-int: stable() in agent/pending.ts hashes an undefined key as null, the stored jsonb drops the key, so the hash never matches.
        // Fix: skip undefined values in stable(). When fixed, this branch fails: delete it and keep the ok:true assertion for both cases.
        if (duration === undefined) expect(out).toMatchObject({ ok: false, error: expect.stringMatching(/does not match what was shown/) });
        else expect(out, JSON.stringify(out)).toMatchObject({ ok: true });
      } finally {
        ic.restore();
        for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }, 120_000);
  }
});
