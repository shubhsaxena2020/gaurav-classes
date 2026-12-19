/** WP-03 tables. The matching additive SQL is drizzle/harness/h03_artifacts.sql (coordinator integrates the journal). */
import { bigint, boolean, customType, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/** Postgres bytea as a Node Buffer (postgres.js returns Buffer, PGlite returns Uint8Array). */
const bytea = customType<{ data: Buffer; driverData: Uint8Array }>({
  dataType: () => "bytea",
  toDriver: (v) => v,
  fromDriver: (v) => Buffer.from(v),
});

/**
 * Release 1 keeps artifact bytes IN this table (<= LIMITS.artifactBytes each), so there is no object store, no storage privacy to prove,
 * and no uncertain write: a file exists if and only if its row committed. Status is `ready` or `deleted` (a tombstone with no content).
 */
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
    /** The file itself. Empty on a tombstone. */
    content: bytea("content").notNull(),
    /** ready -> deleted. Bytes count against the budget until `deleted`. */
    status: text("status").notNull().default("ready"),
    /** Typed source binding: `tests.manage` is the only source permission, `paper` or `key` the only content kinds. */
    sourcePerm: text("source_perm").notNull().default(""),
    contentKind: text("content_kind").notNull().default("paper"),
    /** The test this file was built from and the digest of its projection (rows + status), rechecked at every save and download. */
    sourceKind: text("source_kind"),
    sourceId: text("source_id"),
    sourceStamp: text("source_stamp"),
    /** Stable key for one effect (run + input digest): a retry returns the same artifact instead of charging again. */
    effectKey: text("effect_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("harness_artifacts_owner_idx").on(t.ownerActorId, t.status), index("harness_artifacts_purge_idx").on(t.status, t.expiresAt), uniqueIndex("harness_artifacts_effect_key").on(t.effectKey)],
);

/** Row 'global': the retained counter. Rows 'm:YYYY-MM': one per accounting month (month_bytes against cap_bytes). Separate counters. */
export const harnessArtifactBudget = pgTable("harness_artifact_budget", {
  id: text("id").primaryKey(),
  retainedBytes: bigint("retained_bytes", { mode: "number" }).notNull().default(0),
  capBytes: bigint("cap_bytes", { mode: "number" }).notNull(),
  monthKey: text("month_key").notNull().default(""),
  monthBytes: bigint("month_bytes", { mode: "number" }).notNull().default(0),
  monthCapBytes: bigint("month_cap_bytes", { mode: "number" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
