/** WP-02 run engine tables. Mirrors drizzle/harness/h02_runs.sql (the SQL file is what is applied; tests check they agree). */
import { bigserial, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

const tz = (name: string) => timestamp(name, { withTimezone: true });

export const harnessRuns = pgTable(
  "harness_runs",
  {
    id: text("id").primaryKey(),
    actorId: uuid("actor_id").notNull(),
    purpose: text("purpose").notNull(),
    mode: text("mode").notNull().default("chat"),
    inputRefs: jsonb("input_refs").notNull().default([]),
    status: text("status").notNull(),
    stopReason: text("stop_reason"),
    plan: jsonb("plan").notNull(),
    cursor: integer("cursor").notNull().default(0),
    generation: integer("generation").notNull().default(0),
    leaseOwner: text("lease_owner"),
    leaseUntil: tz("lease_until"),
    hops: integer("hops").notNull().default(0),
    maxHops: integer("max_hops").notNull(),
    stepsLeft: integer("steps_left").notNull(),
    modelLeft: integer("model_left").notNull(),
    proLeft: integer("pro_left").notNull(),
    webLeft: integer("web_left").notNull(),
    deadlineAt: tz("deadline_at").notNull(),
    eventSeq: integer("event_seq").notNull().default(0),
    resumeCount: integer("resume_count").notNull().default(0),
    pending: jsonb("pending"),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
    finishedAt: tz("finished_at"),
  },
  (t) => [index("harness_runs_actor_status_idx").on(t.actorId, t.status), index("harness_runs_status_updated_idx").on(t.status, t.updatedAt)],
);

export const harnessSteps = pgTable(
  "harness_steps",
  {
    runId: text("run_id").notNull(),
    idx: integer("idx").notNull(),
    stepId: text("step_id").notNull(),
    state: text("state").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    gen: integer("gen").notNull().default(0),
    outcome: jsonb("outcome"),
    error: text("error"),
    startedAt: tz("started_at"),
    finishedAt: tz("finished_at"),
  },
  (t) => [primaryKey({ columns: [t.runId, t.idx] })],
);

export const harnessEvents = pgTable(
  "harness_events",
  {
    runId: text("run_id").notNull(),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    data: jsonb("data").notNull(),
    at: tz("at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq] })],
);

export const harnessEffects = pgTable(
  "harness_effects",
  {
    runId: text("run_id").notNull(),
    effectKey: text("effect_key").notNull(),
    stepIdx: integer("step_idx").notNull(),
    state: text("state").notNull(),
    attempts: integer("attempts").notNull().default(1),
    gen: integer("gen").notNull().default(0),
    result: jsonb("result"),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.effectKey] })],
);

export const harnessUsage = pgTable(
  "harness_usage",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    runId: text("run_id").notNull(),
    stepIdx: integer("step_idx").notNull(),
    kind: text("kind").notNull(),
    units: integer("units").notNull(),
    state: text("state").notNull(),
    gen: integer("gen").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
    settledAt: tz("settled_at"),
    day: text("day"),
  },
  (t) => [index("harness_usage_run_idx").on(t.runId)],
);

export const harnessBudgets = pgTable("harness_budgets", {
  scope: text("scope").primaryKey(),
  cap: integer("cap").notNull(),
  used: integer("used").notNull().default(0),
});

export const harnessGate = pgTable("harness_gate", {
  id: integer("id").primaryKey(),
  engaged: boolean("engaged").notNull().default(false),
  reason: text("reason"),
  setBy: uuid("set_by"),
  setAt: tz("set_at").notNull().defaultNow(),
});
