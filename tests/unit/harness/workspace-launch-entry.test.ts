/** Item 4 (r19): behavioural refusal at BOTH launch entry points (server action and HTTP route), with the executor absent and with a demo database that is not the designated fixture. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ requirePerm: async () => ({ id: "00000000-0000-4000-8000-000000000001" }), getUser: async () => null }));
vi.mock("@/app/api/harness/runs/_lib", async (orig) => ({ ...(await orig<typeof import("@/app/api/harness/runs/_lib")>()), guard: async () => ({ userId: "00000000-0000-4000-8000-000000000001" }) }));
// A database that is local and named gc_demo*, but carries no fixture marker.
vi.mock("@/db", () => ({ getDb: async () => ({ execute: async () => [{ c: null }] }) }));

const KEYS = ["HARNESS_ENABLED", "HARNESS_DEMO_EXECUTOR", "HARNESS_DEMO_LOCAL", "DATABASE_URL", "POSTGRES_URL", "VERCEL", "VERCEL_ENV", "VERCEL_URL"];
const saved: Record<string, string | undefined> = {};
beforeEach(() => KEYS.forEach((k) => ((saved[k] = process.env[k]), delete process.env[k])));
afterEach(() => KEYS.forEach((k) => (saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]))));

const post = async () => {
  const { POST } = await import("@/app/api/harness/runs/route");
  const req = new Request("http://localhost/api/harness/runs", { method: "POST", body: JSON.stringify({ skillId: "needs_attention", values: {} }), headers: { "content-type": "application/json" } });
  return POST(req as never);
};
const act = async () => (await import("@/actions/harness")).launchSkillAction("needs_attention", {});

describe("item 4: launch refusal at both entry points", () => {
  it("no executor at all: the route answers 503 and the action returns an error, nothing starts", async () => {
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false });
    expect(await act()).toMatchObject({ ok: false, error: expect.stringContaining("not available") });
  });
  it("demo flags and a gc_demo local URL but NO fixture marker on the database: both entry points still refuse", async () => {
    Object.assign(process.env, { HARNESS_ENABLED: "1", HARNESS_DEMO_EXECUTOR: "1", HARNESS_DEMO_LOCAL: "1", DATABASE_URL: "postgres://u:p@127.0.0.1:5432/gc_demo_fake" });
    const res = await post();
    expect(res.status).toBe(503);
    expect(await act()).toMatchObject({ ok: false, error: expect.stringContaining("not available") });
  });
});
