import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { demoExecutorEnabled, demoFixtureVerified } from "@/server/harness/workspace/demo-executor";
import { harnessEnabled } from "@/server/harness/core/enabled";
import { executorAvailable, registerStepExecutor } from "@/server/harness/runtime/wiring";
import { launchSkill } from "@/server/harness/workspace/launch";
import { envHarnessEnabled } from "@/server/harness/artifacts/acl";
import { HarnessHomeStrip } from "@/components/harness/workspace/home-strip";
import { launchSkillAction, workspaceSnapshotAction } from "@/actions/harness";
import * as runs from "@/app/api/harness/runs/route";
import * as gate from "@/app/api/harness/runs/gate/route";
import * as poll from "@/app/api/harness/runs/poll/route";
import * as advance from "@/app/api/harness/runs/[id]/advance/route";
import * as cancel from "@/app/api/harness/runs/[id]/cancel/route";
import * as resume from "@/app/api/harness/runs/[id]/resume/route";
import * as artifact from "@/app/api/harness/artifacts/[id]/route";
import WorkspacePage from "@/app/(app)/harness/page";

// Release 1: the harness is DORMANT in production. With the default environment every entry point refuses, before any session or database work.
const KEYS = ["HARNESS_ENABLED", "HARNESS_DEMO_EXECUTOR", "HARNESS_DEMO_LOCAL", "DATABASE_URL", "POSTGRES_URL"] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterAll(() => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

const req = (path: string, method = "POST") =>
  new NextRequest(`http://localhost/api/harness/${path}`, { method, headers: { origin: "http://localhost", "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe("harness is dormant with the default environment", () => {
  it("the master switch is off unless HARNESS_ENABLED is exactly 1", () => {
    expect(harnessEnabled()).toBe(false);
    for (const v of ["0", "", "true", "yes", "on", "2", " 1"]) expect(harnessEnabled({ HARNESS_ENABLED: v })).toBe(false);
    expect(harnessEnabled({ HARNESS_ENABLED: "1" })).toBe(true);
    expect(envHarnessEnabled({} as never)).toBe(false);
  });

  it("every harness API route answers 404 and does no work", async () => {
    const answers = [
      await runs.POST(req("runs")),
      await gate.POST(req("runs/gate")),
      await poll.POST(req("runs/poll")),
      await advance.POST(req("runs/run_x/advance"), params("run_x")),
      await cancel.POST(req("runs/run_x/cancel"), params("run_x")),
      await resume.POST(req("runs/run_x/resume"), params("run_x")),
      await artifact.GET(req("artifacts/art_x", "GET"), params("art_x")),
    ];
    expect(answers.map((r) => r.status)).toEqual([404, 404, 404, 404, 404, 404, 404]);
  });

  it("the server actions refuse", async () => {
    expect(await launchSkillAction("any-skill", {})).toMatchObject({ ok: false });
    expect(await workspaceSnapshotAction()).toBeNull();
    expect(await launchSkill("00000000-0000-0000-0000-000000000000", "any-skill", {})).toMatchObject({ ok: false, status: 503 });
  });

  it("the workspace page is a 404 and the home strip and nav entry are hidden", async () => {
    await expect(WorkspacePage({ searchParams: Promise.resolve({}) })).rejects.toThrow();
    expect(executorAvailable()).toBe(false);
    expect(HarnessHomeStrip({ role: "super_admin" })).toBeNull();
  });

  it("a registered executor alone does not wake it; the demo executor needs two flags, a gc_demo* loopback database and the fixture marker", async () => {
    registerStepExecutor(async () => ({ status: "error", code: "tool_failed", message: "x", retryable: false }));
    try {
      expect(executorAvailable()).toBe(false);
    } finally {
      registerStepExecutor(undefined as never);
    }
    const url = "postgres://u:p@127.0.0.1:5432/gc_demo_x";
    expect(demoExecutorEnabled({})).toBe(false);
    expect(demoExecutorEnabled({ HARNESS_DEMO_EXECUTOR: "1", DATABASE_URL: url })).toBe(false);
    expect(demoExecutorEnabled({ HARNESS_DEMO_EXECUTOR: "1", HARNESS_DEMO_LOCAL: "1", DATABASE_URL: "postgres://u:p@127.0.0.1:5432/gaurav" })).toBe(false);
    expect(demoExecutorEnabled({ HARNESS_DEMO_EXECUTOR: "1", HARNESS_DEMO_LOCAL: "1", DATABASE_URL: "postgres://u:p@db.example.com:5432/gc_demo_x" })).toBe(false);
    expect(demoExecutorEnabled({ HARNESS_DEMO_EXECUTOR: "1", HARNESS_DEMO_LOCAL: "1", DATABASE_URL: url, VERCEL: "1" })).toBe(false);
    // Without the marker on the connected database the demo is not ready, whatever the flags say.
    const unmarked = { execute: async () => [{ c: null }] } as never;
    const wrongMark = { execute: async () => [{ c: "something-else" }] } as never;
    expect(await demoFixtureVerified(unmarked)).toBe(false);
    expect(await demoFixtureVerified(wrongMark)).toBe(false);
    expect(await demoFixtureVerified({ execute: async () => [{ c: "gc-harness-demo-fixture" }] } as never)).toBe(true);
  });

  it("even with the master switch on, nothing runs without an executor or a marked demo database", async () => {
    process.env.HARNESS_ENABLED = "1";
    try {
      expect(executorAvailable()).toBe(false);
      expect(await launchSkill("00000000-0000-0000-0000-000000000000", "any-skill", {})).toMatchObject({ ok: false, status: 503 });
    } finally {
      delete process.env.HARNESS_ENABLED;
    }
  });
});
