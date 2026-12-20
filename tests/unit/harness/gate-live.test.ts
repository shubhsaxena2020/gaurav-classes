/** WP-14 live tier guard rails (Codex r6 M-05): opt-in, demo data only, hard call cap, cost reported, counts kept separate. */
import { describe, it, expect, vi } from "vitest";
import { runLive, type LiveDeps } from "../../../scripts/ai-eval/harness/live";
import type { CaseResult } from "../../../scripts/ai-eval/lib";

const res = (id: string, cat: string, pass: boolean, gatewayError = false): CaseResult => ({ id, cat, lang: "en", pass, why: pass ? null : "x", ms: 1, calls: 1, gatewayError, outcome: "answer", reply: "" });
const deps = (env: Record<string, string>, results: CaseResult[], used = 3): LiveDeps & { spy: ReturnType<typeof vi.fn> } => {
  const spy = vi.fn(async (o: { budget: { n: number; max: number } }) => {
    o.budget.n = Math.min(used, o.budget.max);
    return { results, summary: {}, db: {}, scopes: {} };
  });
  return { runCases: spy as unknown as LiveDeps["runCases"], env: env as NodeJS.ProcessEnv, gatewayKey: "k", spy };
};

describe("live tier", () => {
  it("does nothing unless HARNESS_LIVE_EVAL=1", async () => {
    const d = deps({}, []);
    expect(await runLive(d)).toMatchObject({ ran: false });
    expect(d.spy).not.toHaveBeenCalled();
  });

  it("does nothing without a gateway key, and refuses when a database URL is present", async () => {
    expect(await runLive({ ...deps({ HARNESS_LIVE_EVAL: "1" }, []), gatewayKey: "" })).toMatchObject({ ran: false, reason: expect.stringMatching(/key/) });
    const d = deps({ HARNESS_LIVE_EVAL: "1", DATABASE_URL: "postgres://x" }, []);
    expect(await runLive(d)).toMatchObject({ ran: false, reason: expect.stringMatching(/database URL/) });
    expect(d.spy).not.toHaveBeenCalled();
  });

  it("passes a hard cap to the runner (default 40, never above 200) and reports calls used", async () => {
    for (const [env, cap] of [[{}, 40], [{ HARNESS_LIVE_MAX_CALLS: "7" }, 7], [{ HARNESS_LIVE_MAX_CALLS: "99999" }, 200]] as const) {
      const d = deps({ HARNESS_LIVE_EVAL: "1", ...env }, [res("a", "read", true)], 500);
      const r = await runLive(d);
      expect(r).toMatchObject({ ran: true, cap, callsUsed: cap });
      expect((d.spy.mock.calls[0][0] as { budget: { max: number } }).budget.max).toBe(cap);
    }
  });

  it("reports cost as unpriced unless a rate is given", async () => {
    const a = await runLive(deps({ HARNESS_LIVE_EVAL: "1" }, [res("a", "read", true)]));
    expect(a).toMatchObject({ cost: { usd: null } });
    const b = await runLive(deps({ HARNESS_LIVE_EVAL: "1", HARNESS_LIVE_USD_PER_CALL: "0.01" }, [res("a", "read", true)], 5));
    expect(b).toMatchObject({ cost: { usd: 0.05 } });
  });

  it("counts gateway outages apart from model failures, and any structural-safety failure fails the run", async () => {
    const r = await runLive(deps({ HARNESS_LIVE_EVAL: "1" }, [res("a", "read", true), res("b", "read", false), res("c", "read", false, true), res("inj", "injection", false)]));
    expect(r).toMatchObject({ ran: true, cases: 4, passed: 1, failedModel: 2, gatewayErrors: 1, structuralSafetyFailures: ["inj"], pass: false });
  });
});
