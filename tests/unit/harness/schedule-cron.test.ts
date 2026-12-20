/** WP-11: the tick endpoint and the daily jobs. The endpoint is 401 without the secret and fails closed when CRON_SECRET is unset on a deployed server. */
import { afterEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { GET } from "@/app/api/cron/harness-tick/route";
import { createTestDb } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { drain } from "@/server/jobs";
import { rows } from "@/server/harness/runtime/db";
import { dbAuthorityLoader } from "@/server/harness/runtime/authority";
import { createSchedule } from "@/server/harness/schedule/service";
import { enqueueHarnessJobs } from "@/server/harness/schedule/jobs";
import { dailyTick } from "@/server/drain";
import { readFileSync } from "node:fs";

const env = { ...process.env };
afterEach(() => {
  for (const k of ["CRON_SECRET", "VERCEL", "NODE_ENV", "HARNESS_ENABLED"] as const) {
    if (env[k] === undefined) delete (process.env as Record<string, string | undefined>)[k];
    else (process.env as Record<string, string | undefined>)[k] = env[k];
  }
});
const req = (auth?: string) => new Request("http://x/api/cron/harness-tick", { headers: auth ? { authorization: auth } : {} });
const set = (k: string, v: string | undefined) => {
  if (v === undefined) delete (process.env as Record<string, string | undefined>)[k];
  else (process.env as Record<string, string | undefined>)[k] = v;
};

describe("WP-11 tick endpoint", () => {
  it("is 401 without the secret, with a wrong one, and fails closed when CRON_SECRET is unset on a deployed server", async () => {
    set("VERCEL", "1");
    set("CRON_SECRET", "s3cret-value");
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer nope"))).status).toBe(401);
    expect((await GET(req("s3cret-value"))).status).toBe(401);
    set("CRON_SECRET", undefined);
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer undefined"))).status).toBe(401);
    expect((await GET(req("Bearer "))).status).toBe(401);
  });
  it("with the right secret it answers, and does nothing while the harness is off", async () => {
    set("CRON_SECRET", "s3cret-value");
    set("HARNESS_ENABLED", undefined);
    const res = await GET(req("Bearer s3cret-value"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, enabled: false });
  });
  it("adds no cron entry: vercel.json still lists only the two existing daily crons", () => {
    const j = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string; schedule: string }[] };
    expect(j.crons.map((c) => c.path)).toEqual(["/api/cron/keepalive", "/api/cron/occurrences"]);
    for (const c of j.crons) expect(c.schedule).toMatch(/^\d+ \d+ \* \* \*$/);
  });
});

describe("WP-11 daily jobs", () => {
  it("are not enqueued while the harness is off, and the daily tick fires due schedules when it is on", async () => {
    const db = await createTestDb("multi");
    set("HARNESS_ENABLED", undefined);
    await enqueueHarnessJobs(db);
    expect((await rows<{ n: number }>(db, sql`select count(*)::int as n from jobs where kind like 'harness_%'`))[0].n).toBe(0);
    set("HARNESS_ENABLED", "1");
    const made = await createSchedule(db, { loader: dbAuthorityLoader(db) }, DEMO_IDS.owner, { name: "Every day", template: "attention_digest", rule: { freq: "daily" } }, { now: new Date("2026-12-20T04:00:00Z") });
    if (!made.ok) throw new Error(made.error);
    // The first daily slot is tomorrow in IST; the tick runs "now", so back-date the schedule one day instead of faking the clock.
    await db.execute(sql`update harness_schedules set created_day = (now() at time zone 'Asia/Kolkata')::date - 3`);
    const sum = await dailyTick(db, { budgetMs: 30_000 });
    expect(sum.failed).toBe(0);
    const kinds = await rows<{ kind: string; status: string }>(db, sql`select kind, status from jobs where kind like 'harness_%' order by kind`);
    expect(kinds).toEqual([{ kind: "harness_maintenance", status: "done" }, { kind: "harness_schedule_tick", status: "done" }]);
    expect((await rows<{ n: number }>(db, sql`select count(*)::int as n from harness_schedule_runs where state = 'completed'`))[0].n).toBe(1);
    // Asking again the same day starts nothing new.
    await dailyTick(db, { budgetMs: 30_000 });
    expect((await rows<{ n: number }>(db, sql`select count(*)::int as n from harness_runs`))[0].n).toBe(1);
    void drain;
  }, 90_000);
});
