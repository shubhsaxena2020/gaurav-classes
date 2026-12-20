/** WP-11 schedule tables. Mirrors drizzle/0030_h11_schedules.sql (the SQL file is what is applied). */
import { date, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

const tz = (name: string) => timestamp(name, { withTimezone: true });

export const harnessSchedules = pgTable(
  "harness_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id").notNull(),
    name: text("name").notNull(),
    template: text("template").notNull(),
    rule: jsonb("rule").notNull(),
    status: text("status").notNull().default("active"),
    pauseReason: text("pause_reason"),
    budget: jsonb("budget").notNull().default({}),
    monthlyRunCap: integer("monthly_run_cap").notNull().default(31),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    backoffUntil: date("backoff_until", { mode: "string" }),
    createdDay: date("created_day", { mode: "string" }).notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [index("harness_schedules_owner_idx").on(t.ownerId), index("harness_schedules_status_idx").on(t.status)],
);

export const harnessScheduleRuns = pgTable(
  "harness_schedule_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scheduleId: uuid("schedule_id").notNull(),
    slotDate: date("slot_date", { mode: "string" }).notNull(),
    runId: text("run_id"),
    state: text("state").notNull().default("claimed"),
    stopReason: text("stop_reason"),
    summary: jsonb("summary"),
    notifiedAt: tz("notified_at"),
    createdAt: tz("created_at").notNull().defaultNow(),
    finishedAt: tz("finished_at"),
  },
  (t) => [unique().on(t.scheduleId, t.slotDate), index("harness_schedule_runs_open_idx").on(t.state)],
);
