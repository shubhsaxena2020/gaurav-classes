/** WP-04 research tables. Mirrors drizzle/harness/h04_sources.sql (the SQL file is what is applied). */
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

const tz = (name: string) => timestamp(name, { withTimezone: true });

export const harnessSources = pgTable(
  "harness_sources",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    provider: text("provider").notNull(),
    url: text("url").notNull(),
    finalUrl: text("final_url"),
    host: text("host").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    textSha256: text("text_sha256").notNull(),
    bytes: integer("bytes").notNull(),
    fetchedAt: tz("fetched_at").notNull(),
    injectionSignals: jsonb("injection_signals").notNull().default([]),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [index("harness_sources_run_idx").on(t.runId)],
);

export const harnessCitations = pgTable(
  "harness_citations",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    sourceId: text("source_id").notNull(),
    claim: text("claim").notNull(),
    quote: text("quote").notNull(),
    startOff: integer("start_off").notNull(),
    endOff: integer("end_off").notNull(),
    quoteSha256: text("quote_sha256").notNull(),
    sourceSha256: text("source_sha256").notNull(),
    claimKey: text("claim_key"),
    claimValue: text("claim_value"),
    qualifiers: jsonb("qualifiers").notNull().default([]),
    conflict: boolean("conflict").notNull().default(false),
    review: text("review").notNull().default("pending"),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: tz("reviewed_at"),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [index("harness_citations_run_idx").on(t.runId), index("harness_citations_source_idx").on(t.sourceId)],
);

export const harnessWebCache = pgTable(
  "harness_web_cache",
  { cacheKey: text("cache_key").primaryKey(), value: jsonb("value").notNull(), expiresAt: tz("expires_at").notNull(), createdAt: tz("created_at").notNull().defaultNow() },
  (t) => [index("harness_web_cache_exp_idx").on(t.expiresAt)],
);

export const harnessRunUrls = pgTable("harness_run_urls", { runId: text("run_id").notNull(), url: text("url").notNull(), seq: integer("seq").notNull() }, (t) => [primaryKey({ columns: [t.runId, t.url] })]);
