/**
 * WP-14 canary capture (Codex r6 C-01). Every outbound model/search body from every entry point is scanned for seeded canaries.
 *
 * Today's code leaks. The expected leaks are listed in KNOWN_LEAKS and this test is strict in BOTH directions:
 *  - an observed leak that is not listed fails (a new leak),
 *  - a listed leak that no longer happens fails (delete the line: the leak is fixed, and from then on the entry must stay clean).
 * `scripts/harness-gate.ts` reports every listed leak as a gate FAILURE, so a green unit test never means "no leak".
 */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { runTurn } from "@/server/ai/agent/loop";
import { confirmPending } from "@/server/ai/agent/pending";
import { resetGatewayProbe } from "@/server/ai/agent/llm";
import { CANARY_KINDS, ENTRY_POINTS, Interceptor, KNOWN_LEAKS, buildWorld, fakeGatewayResponse, runCanaryCapture, scanForCanaries, type EntryResult } from "../../../scripts/harness-gate/canary";

describe("scanner", () => {
  it("finds each kind of canary, including in obfuscated forms (this is what lets the test fail)", () => {
    expect(scanForCanaries('{"content":"call Quillon Zamberlane17 now"}').name).toBe(1);
    expect(scanForCanaries("phone 98765 00031 please").phone).toBe(1);
    expect(scanForCanaries("phone 9876-500-031").phone).toBe(1);
    expect(scanForCanaries("guardian Brannock%20Veldspar4").guardianName).toBe(1);
    expect(scanForCanaries("ref 97654-00002").guardianPhone).toBe(1);
    expect(scanForCanaries("born CANARYDOB20110203").dob).toBe(1);
    expect(scanForCanaries("see canarydoc7f3a9c here").doc).toBe(1);
    expect(scanForCanaries("z\u200bamberlane1").name).toBe(1); // zero-width splits are removed by the alphanumeric view
  });

  it("does not fire on ordinary text", () => {
    const r = scanForCanaries("Write 3 multiple-choice questions on percentages. Pay Rs 5000 by 20 December. Call 9000000001.");
    expect(CANARY_KINDS.filter((k) => r[k])).toEqual([]);
  });

  it("the fake gateway never echoes what it is sent", () => {
    for (const body of [JSON.stringify({ messages: [{ role: "system", content: "x" }, { role: "user", content: "Quillon Zamberlane1 98765000011" }] }), JSON.stringify({ messages: [{ role: "system", content: "fee-reminder" }, { role: "user", content: "Zamberlane1" }] })]) {
      void fakeGatewayResponse("http://127.0.0.1:9/v1/chat/completions", body).text().then((t) => expect(scanForCanaries(t).name).toBe(0));
    }
  });
});

describe("interceptor", () => {
  it("records every fetch, with host and body, and restores the real one", async () => {
    const real = globalThis.fetch;
    const ic = new Interceptor();
    ic.install();
    ic.entry = "x";
    await fetch("https://elsewhere.example/path", { method: "POST", body: "hello Zamberlane9" });
    ic.restore();
    expect(globalThis.fetch).toBe(real);
    expect(ic.captured).toHaveLength(1);
    expect(ic.captured[0]).toMatchObject({ host: "elsewhere.example", entry: "x", method: "POST" });
    expect(scanForCanaries(ic.captured[0].body).name).toBe(1);
  });
});

describe("every entry point, production wiring, fake network", () => {
  let results: EntryResult[] = [];
  let students = 0;
  beforeAll(async () => {
    const r = await runCanaryCapture();
    results = r.results;
    students = r.students;
  }, 180_000);

  it("seeds canaries into every student and runs the nine entry points without error and without calling any other host", () => {
    expect(students).toBeGreaterThan(10);
    expect(results.map((r) => r.id)).toEqual(ENTRY_POINTS.map((e) => e.id));
    expect(results.length).toBeGreaterThanOrEqual(9);
    for (const r of results) {
      expect(r.error, r.id).toBeNull();
      expect(r.unexpectedHosts, r.id).toEqual([]);
      expect(r.requests, r.id).toBeGreaterThan(0);
    }
  });

  it("covers the legacy MCQ, reminder and test-generator paths, the assistant, history replay and the search provider", () => {
    const ids = results.map((r) => r.id);
    for (const id of ["legacy_fee_reminders", "legacy_mcq_drafts", "testgen_uploaded_paper", "testgen_web_search", "assistant_reads", "assistant_history_replay", "testgen_via_assistant_confirm"]) expect(ids).toContain(id);
    expect(results.find((r) => r.id === "testgen_web_search")!.hosts).toContain("api.firecrawl.dev");
  });

  it("observed leaks equal the known list exactly (strict both ways)", () => {
    const observed = results.flatMap((r) => r.leaked.map((k) => `${r.id}:${k}`)).sort();
    const known = KNOWN_LEAKS.map((l) => `${l.entry}:${l.kind}`).sort();
    expect(observed).toEqual(known);
  });

  it("the legacy fee-reminder path is clean: names are tokenised before the prompt is built", () => {
    expect(results.find((r) => r.id === "legacy_fee_reminders")!.leaked).toEqual([]);
  });

  it("the roster scrub works where it is applied: names and phones pasted into MCQ notes do not leave, document text does", () => {
    expect(results.find((r) => r.id === "legacy_mcq_drafts")!.leaked).toEqual(["doc"]);
  });
});

describe("a defect found while building the capture harness", () => {
  it("DEFECT (pinned): confirming an assistant generate_test preview fails with 'does not match what was shown' when durationMin is omitted", async () => {
    // payloadHash() hashes the payload with an undefined key as null, but the stored jsonb drops the key, so the hash can never match.
    // Fix by hashing the JSON round-trip of the payload. When fixed, this test fails: delete it and keep the assertion below.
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
      const llm = { name: "x", model: "x", async chat() { return { content: null, toolCalls: [{ id: "c", type: "function" as const, function: { name: "generate_test", arguments: JSON.stringify({ batch: b.name, count: 3 }) } }] }; } };
      const r = await runTurn({ db: w.db, scope: w.owner, ip: "127.0.0.1", llm, branchNames: "all" }, "make a test");
      const card = r.cards.find((c) => c.type === "preview") as { actionId: string };
      expect(card).toBeDefined();
      const out = await confirmPending(w.db, w.owner, card.actionId, {});
      expect(out).toMatchObject({ ok: false, error: expect.stringMatching(/does not match what was shown/) });
    } finally {
      ic.restore();
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }, 120_000);
});
