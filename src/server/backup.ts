import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import type { DB } from "@/db";
import * as schema from "@/db/schema";
import { toCsv } from "@/lib/csv";
import { createZip, readZip } from "@/lib/zip";

/** Columns never written to a backup (password hashes). Restored users get an unusable hash and need a password reset. */
export const EXCLUDED_COLUMNS: Record<string, string[]> = { users: ["passwordHash"], ai_calls: ["prompt"], live_presence: ["peerId", "seenAt"] };
/** Tables never written to a backup: login sessions are secrets and are meaningless after a restore. */
/** report_exports holds transient gzip files (rebuilt on request, purged after 3 days); the summary tables ARE backed up (they equal what the ledger would rebuild). */
/** R9: the assistant's chat history and previews (names, amounts, free text) are working state with their own 30-day lifecycle, not records to keep; a backup does not carry them. */
export const EXCLUDED_TABLES = ["user_sessions", "report_exports", "ai_chat_messages", "ai_pending_actions", "ai_user_state", "auth_throttle", "ai_jobs", "live_events", "live_messages", "live_google"];
/** Stored in place of a password hash on restore. It is not a valid bcrypt hash, so nobody can sign in until a reset. */
export const RESTORED_PASSWORD_HASH = "!restored-reset-required";
export const BACKUP_FORMAT = 1;

type AnyTable = PgTable;
const allTables = (): AnyTable[] => (Object.values(schema) as unknown[]).filter((v) => is(v, PgTable)) as AnyTable[];

/** Tables in an order where every table comes after the tables it references. */
export function orderedTables(): AnyTable[] {
  const tables = allTables().filter((t) => !EXCLUDED_TABLES.includes(getTableName(t)));
  const byName = new Map(tables.map((t) => [getTableName(t), t]));
  const deps = new Map<string, Set<string>>();
  for (const t of tables) {
    const d = new Set<string>();
    for (const fk of getTableConfig(t).foreignKeys) {
      const ref = getTableName(fk.reference().foreignTable);
      if (ref !== getTableName(t) && byName.has(ref)) d.add(ref);
    }
    deps.set(getTableName(t), d);
  }
  const out: AnyTable[] = [];
  const done = new Set<string>();
  while (out.length < tables.length) {
    const next = tables.find((t) => !done.has(getTableName(t)) && [...deps.get(getTableName(t))!].every((n) => done.has(n)));
    if (!next) throw new Error("Foreign keys form a cycle; backup order cannot be derived");
    done.add(getTableName(next));
    out.push(next);
  }
  return out;
}

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

function cell(v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") return JSON.stringify(v);
  return v as string | number;
}

/** One zip: data/<table>.json (used by restore), csv/<table>.csv (for people), manifest.json and README.txt. */
export async function exportBackup(db: DB, now = new Date()): Promise<{ zip: Buffer; counts: Record<string, number> }> {
  const files: { name: string; data: Buffer }[] = [];
  const counts: Record<string, number> = {};
  for (const table of orderedTables()) {
    const name = getTableName(table);
    const skip = new Set(EXCLUDED_COLUMNS[name] ?? []);
    const keys = Object.keys(getTableColumns(table)).filter((k) => !skip.has(k));
    const rows = (await db.select().from(table as never)) as Record<string, unknown>[];
    const clean = rows.map((r) => Object.fromEntries(keys.map((k) => [k, r[k] instanceof Date ? (r[k] as Date).toISOString() : (r[k] ?? null)])));
    counts[name] = clean.length;
    files.push({ name: `data/${name}.json`, data: Buffer.from(JSON.stringify(clean)) });
    files.push({ name: `csv/${name}.csv`, data: Buffer.from("﻿" + toCsv(keys, rows.map((r) => keys.map((k) => cell(r[k]))))) });
  }
  const manifest = { format: BACKUP_FORMAT, app: "gaurav-classes", createdAt: now.toISOString(), tables: counts, excluded: { tables: EXCLUDED_TABLES, columns: EXCLUDED_COLUMNS } };
  files.unshift({ name: "manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2)) });
  files.push({
    name: "README.txt",
    data: Buffer.from(
      [
        "Gaurav Classes backup",
        `Created ${now.toISOString()}`,
        "",
        "data/*.json  every table, used by the restore script (npm run db:restore).",
        "csv/*.csv    the same rows for opening in Excel or Google Sheets.",
        "",
        "Left out on purpose: password hashes and login sessions. After a restore nobody can sign in",
        "until the owner runs 'npm run admin:create' (sets the owner password) and resets the others from the Staff and Students screens.",
        "Uploaded files (notes, DPPs) live in R2 and are not part of this backup.",
        "This file holds personal data about students and parents. Keep it private.",
        "",
      ].join("\n"),
    ),
  });
  return { zip: createZip(files, now), counts };
}

export class BackupError extends Error {}

/** Writes a backup into an empty, migrated database. Refuses a database that already has users or branches. */
export async function restoreBackup(db: DB, zip: Buffer): Promise<Record<string, number>> {
  const files = new Map(readZip(zip).map((f) => [f.name, f.data]));
  const manifestRaw = files.get("manifest.json");
  if (!manifestRaw) throw new BackupError("manifest.json is missing: this is not a Gaurav Classes backup.");
  const manifest = JSON.parse(manifestRaw.toString("utf8")) as { format: number; app: string; excluded?: { tables?: string[] } };
  if (manifest.app !== "gaurav-classes" || manifest.format !== BACKUP_FORMAT) throw new BackupError("This backup was made by a different version of the app.");
  const tables = orderedTables();
  for (const t of [schema.users, schema.branches]) {
    const rows = await db.select().from(t).limit(1);
    if (rows.length) throw new BackupError("The target database already has data. Restore only into a freshly migrated, empty database.");
  }
  const counts: Record<string, number> = {};
  await db.transaction(async (tx) => {
    for (const table of tables) {
      const name = getTableName(table);
      const raw = files.get(`data/${name}.json`);
      // Earlier format-1 backups explicitly excluded presence.
      if (!raw && name === "live_presence" && manifest.excluded?.tables?.includes(name)) continue;
      if (!raw && (name === "live_wa" || name === "live_wa_consent") && !manifest.excluded?.tables?.includes("live_google")) continue;
      if (!raw) throw new BackupError(`data/${name}.json is missing from the backup.`);
      const rows = JSON.parse(raw.toString("utf8")) as Record<string, Json>[];
      const cols = getTableColumns(table);
      const settled = new Set<string>();
      const revived = rows.map((r) => {
        const o: Record<string, unknown> = {};
        for (const [k, col] of Object.entries(cols)) {
          if (k in r) o[k] = r[k] !== null && col.dataType === "date" ? new Date(r[k] as string) : r[k];
        }
        // Older backups predate the settled-reference index.
        if (name === "store_orders" && !("legacyDuplicate" in r) && r.mode === "upi" && r.status !== "New" && r.status !== "Cancelled") {
          const key = String(r.branchId) + String(r.utr).trim().toUpperCase();
          o.legacyDuplicate = !!String(r.utr).trim() && settled.has(key);
          settled.add(key);
        }
        if (name === "users") o.passwordHash = RESTORED_PASSWORD_HASH;
        if (name === "live_presence") {
          o.peerId = null;
          o.seenAt = new Date(0);
        }
        return o;
      });
      for (let i = 0; i < revived.length; i += 500) await tx.insert(table).values(revived.slice(i, i + 500) as never);
      counts[name] = rows.length;
    }
  });
  return counts;
}
