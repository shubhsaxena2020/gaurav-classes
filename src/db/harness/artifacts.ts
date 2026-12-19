/** WP-03 tables. The matching additive SQL is drizzle/harness/h03_artifacts.sql (coordinator integrates the journal). */
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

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
    /** Pins end here (they extend expiry, never beyond LIMITS.pinMaxDays) and count against a separate quota. */
    pinnedUntil: timestamp("pinned_until", { withTimezone: true }),
    /** Typed source binding (H3-01): the permission the reader must STILL hold, and what kind of content this is. */
    sourcePerm: text("source_perm").notNull().default(""),
    contentKind: text("content_kind").notNull().default("report"),
    /** Projection source (papers and keys): the test id and the digest of the server-built body, rechecked at every download. */
    sourceKind: text("source_kind"),
    sourceId: text("source_id"),
    sourceStamp: text("source_stamp"),
    /** Set when the upload was confirmed and the row became ready. A never-finalised row needs two delete passes before its bytes are released. */
    finalisedAt: timestamp("finalised_at", { withTimezone: true }),
    /** First delete pass of an uncertain upload; the second pass (after the settle window) is what releases the charge. */
    sweptAt: timestamp("swept_at", { withTimezone: true }),
    /** Stable key for one effect (run + input digest): a retry returns the same artifact instead of charging again (H3-08). */
    effectKey: text("effect_key"),
    /** Purge lease: only the holder of this token may complete the delete (H3-04). */
    leaseToken: text("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("harness_artifacts_owner_idx").on(t.ownerActorId, t.status), index("harness_artifacts_purge_idx").on(t.status, t.expiresAt), uniqueIndex("harness_artifacts_effect_key").on(t.effectKey)],
);

/** Row 'global': retained and egress counters. Rows 'm:YYYY-MM': one per accounting month (month_bytes against cap_bytes). Separate counters (H-10). */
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
