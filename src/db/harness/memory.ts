/** WP-12 tables. Mirrors drizzle/0032_h12_memory.sql (the SQL file is what is applied). The generated `tsv` columns are read through raw SQL only. */
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

const tz = (name: string) => timestamp(name, { withTimezone: true });

export const harnessMemory = pgTable(
  "harness_memory",
  {
    id: text("id").primaryKey(),
    scope: text("scope").notNull(),
    ownerActor: uuid("owner_actor").notNull(),
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    valueSha256: text("value_sha256").notNull(),
    status: text("status").notNull().default("active"),
    actionId: text("action_id").unique(),
    sourceRunId: text("source_run_id"),
    createdAt: tz("created_at").notNull().defaultNow(),
    expiresAt: tz("expires_at").notNull(),
    retiredAt: tz("retired_at"),
    retiredBy: uuid("retired_by"),
    supersededBy: text("superseded_by"),
  },
  (t) => [index("harness_memory_owner_idx").on(t.ownerActor, t.status), index("harness_memory_expiry_idx").on(t.expiresAt)],
);

export const harnessUploads = pgTable(
  "harness_uploads",
  {
    id: text("id").primaryKey(),
    ownerActor: uuid("owner_actor").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    bytes: integer("bytes").notNull(),
    sha256: text("sha256").notNull(),
    text: text("text").notNull(),
    textVersion: integer("text_version").notNull().default(1),
    needsReview: boolean("needs_review").notNull().default(false),
    reviewedVersion: integer("reviewed_version"),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: tz("reviewed_at"),
    pages: integer("pages").notNull().default(1),
    warnings: jsonb("warnings").notNull().default([]),
    createdAt: tz("created_at").notNull().defaultNow(),
    expiresAt: tz("expires_at").notNull(),
  },
  (t) => [index("harness_uploads_owner_idx").on(t.ownerActor, t.createdAt), index("harness_uploads_expiry_idx").on(t.expiresAt)],
);

export const harnessUploadStages = pgTable(
  "harness_upload_stages",
  {
    stageKey: text("stage_key").primaryKey(),
    uploadId: text("upload_id").notNull(),
    importId: uuid("import_id"),
    createdBy: uuid("created_by").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [index("harness_upload_stages_upload_idx").on(t.uploadId)],
);
