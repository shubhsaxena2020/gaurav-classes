/** WP-03 tables. The matching additive SQL is drizzle/harness/h03_artifacts.sql (coordinator integrates the journal). */
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const harnessArtifacts = pgTable(
  "harness_artifacts",
  {
    id: text("id").primaryKey(),
    ownerActorId: uuid("owner_actor_id").notNull(),
    runId: text("run_id").notNull(),
    purpose: text("purpose").notNull(),
    sensitivity: text("sensitivity").notNull(),
    acl: jsonb("acl").notNull(),
    tainted: boolean("tainted").notNull().default(false),
    requires: jsonb("requires").notNull().default([]),
    kind: text("kind").notNull(),
    /** Display name only. The delivered object name is generic. */
    name: text("name").notNull(),
    bytes: integer("bytes").notNull(),
    sha256: text("sha256").notNull().default(""),
    bucket: text("bucket").notNull(),
    storageKey: text("storage_key").notNull(),
    /** reserved -> ready -> purge_pending -> deleted. Bytes count against the budget until `deleted`. */
    status: text("status").notNull().default("reserved"),
    pinned: boolean("pinned").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("harness_artifacts_owner_idx").on(t.ownerActorId, t.status), index("harness_artifacts_purge_idx").on(t.status, t.expiresAt)],
);

/** One row, id 'global'. Retained, monthly-generated and egress bytes are separate counters (H-10). */
export const harnessArtifactBudget = pgTable("harness_artifact_budget", {
  id: text("id").primaryKey(),
  retainedBytes: bigint("retained_bytes", { mode: "number" }).notNull().default(0),
  capBytes: bigint("cap_bytes", { mode: "number" }).notNull(),
  monthKey: text("month_key").notNull().default(""),
  monthBytes: bigint("month_bytes", { mode: "number" }).notNull().default(0),
  monthCapBytes: bigint("month_cap_bytes", { mode: "number" }).notNull(),
  egressBytes: bigint("egress_bytes", { mode: "number" }).notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
