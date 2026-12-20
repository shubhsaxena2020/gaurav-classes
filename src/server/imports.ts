import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, importJobs, importRows } from "@/db/schema";
import { audit } from "@/lib/audit";
import { CsvError, decodeFile, parseCsv } from "@/lib/csv-parse";
import { toCsv } from "@/lib/csv";
import { AuthzError, UserError } from "@/lib/errors";
import { enqueue, registerJob } from "./jobs";
import { loadAuthedUser } from "./auth-core";
import { isUuid } from "./access";
import { ImportAbort, KINDS, isImportKind, type Col, type ImportKind, type Outcome, type RawRow, type RowError, type Staged } from "./import-kinds";
import { assertLiveBranch } from "./live-branch";
import { assertBranch, branchCond, makeScope, type Scope } from "./scope";

/**
 * CSV bulk import (ERP-STUDY 4.4). The flow:
 *   1. upload     the file is read, every row is checked against the same rules as the forms, and every row is stored (with its verdict) in `import_rows`.
 *   2. dry run    the owner sees how many rows would be added, are already there, or are wrong, and downloads the error list.
 *   3. confirm    an admin of that branch confirms; a job `import.commit` is queued.
 *   4. commit     the job applies the rows in chunks (one transaction each), so a function that times out resumes where it stopped. Progress is the
 *                 count of rows still waiting. Anything that asks to be run twice (a retry, the cron, the browser driving it) is safe: a chunk takes the
 *                 import's row lock first, and a row is only ever applied while it is still `new` or `update`.
 *   5. result     created / updated / skipped (already there) / rejected (wrong in the dry run) / failed (refused at commit).
 */
export const IMPORT_MAX_BYTES = 4 * 1024 * 1024;
export const REVIEW_EXPIRY_DAYS = 7;
export const ROWS_KEEP_DAYS = 30;

export type ImportStatus = "review" | "running" | "done" | "failed" | "cancelled";
export type ImportSummary = { new: number; update: number; exists: number; error: number; notes: string[] };
export type ImportResult = { created: number; updated: number; skipped: number; rejected: number; failed: number };
export type ImportJob = typeof importJobs.$inferSelect & { branchName: string; summaryT: ImportSummary; resultT: ImportResult | null; chunks: { n: number; rows: number; ms: number }[] };

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

/** Maps the file's header to the template's column keys (by key, label or alias, ignoring case and punctuation). */
function mapHeader(header: string[], columns: Col[]) {
  const idx = new Map<string, number>();
  const ignored: string[] = [];
  header.forEach((h, i) => {
    const n = norm(h);
    if (!n) return;
    const col = columns.find((c) => [c.key, norm(c.label), ...(c.aliases ?? [])].includes(n));
    if (!col) ignored.push(h);
    else if (idx.has(col.key)) throw new CsvError(`The columns "${header[idx.get(col.key)!]}" and "${h}" both mean "${col.key}". Keep one of them.`);
    else idx.set(col.key, i);
  });
  const missing = columns.filter((c) => c.required && !idx.has(c.key)).map((c) => c.key);
  if (missing.length) throw new CsvError(`The file has no ${missing.map((m) => `"${m}"`).join(", ")} column. Download the template to see the columns this import expects.`);
  return { idx, ignored };
}

const cap = (n: number) => n.toLocaleString("en-IN");

export type CreateImportInput = { kind: string; branchId: string; fileName: string; bytes: Uint8Array; ip?: string };

export type EvaluatedImport = { kind: ImportKind; staged: Staged[]; summary: ImportSummary };

/** The read-only half of steps 1 and 2: parse, map the header and check every row. Writes nothing (WP-12's dry run calls this directly). */
export async function evaluateImport(db: DB, scope: Scope, input: CreateImportInput): Promise<EvaluatedImport> {
  if (!isImportKind(input.kind)) throw new UserError("Pick what you are importing.");
  const def = KINDS[input.kind];
  if (!isUuid(input.branchId)) throw new UserError("Pick the branch to import into.");
  await assertLiveBranch(db, scope, input.branchId);
  if (input.bytes.length === 0) throw new UserError("The file is empty.");
  if (input.bytes.length > IMPORT_MAX_BYTES) throw new UserError(`The file is ${(input.bytes.length / 1024 / 1024).toFixed(1)} MB. The limit is ${IMPORT_MAX_BYTES / 1024 / 1024} MB; split it into smaller files.`);
  const notes: string[] = [];
  let parsed;
  let mapped;
  try {
    const { text, note } = decodeFile(input.bytes);
    if (note) notes.push(note);
    parsed = parseCsv(text);
    mapped = mapHeader(parsed.header, def.columns);
  } catch (e) {
    if (e instanceof CsvError) throw new UserError(e.message);
    throw e;
  }
  if (!parsed.rows.length) throw new UserError("The file has a header but no rows.");
  if (parsed.rows.length > def.maxRows) throw new UserError(`The file has ${cap(parsed.rows.length)} rows. The limit for ${def.label.toLowerCase()} is ${cap(def.maxRows)} rows per file; split it and import the parts one after another.`);
  if (mapped.ignored.length) notes.push(`Ignored column${mapped.ignored.length === 1 ? "" : "s"} this import does not use: ${mapped.ignored.join(", ")}.`);
  const width = parsed.header.length;
  const early = new Map<number, RowError[]>();
  const raw: RawRow[] = parsed.rows.map((r) => {
    const v: Record<string, string> = {};
    for (const c of def.columns) v[c.key] = (r.cells[mapped.idx.get(c.key) ?? -1] ?? "").replace(/\u0000/g, "").trim();
    if (r.cells.slice(width).some((x) => x.trim())) early.set(r.line, [{ column: "(extra)", reason: `The row has more values than the header has columns (${width}). A comma inside a value needs the value in quotes.` }]);
    return { line: r.line, v };
  });
  const checked = raw.filter((r) => !early.has(r.line));
  const verdict = await def.validate(db, { scope, branchId: input.branchId }, checked);
  notes.push(...verdict.notes);
  const staged = [
    ...verdict.rows,
    ...raw.filter((r) => early.has(r.line)).map((r) => ({ line: r.line, status: "error" as const, data: r.v, errors: early.get(r.line)! })),
  ].sort((a, b) => a.line - b.line);
  const count = (s: string) => staged.filter((r) => r.status === s).length;
  const summary: ImportSummary = { new: count("new"), update: count("update"), exists: count("exists"), error: count("error"), notes };
  return { kind: input.kind, staged, summary };
}

/** Steps 1 and 2: read, validate and stage a file. Nothing but the staging tables is written. */
export async function createImport(db: DB, scope: Scope, input: CreateImportInput): Promise<{ id: string }> {
  const { staged, summary } = await evaluateImport(db, scope, input);
  const id = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const [job] = await tx
      .insert(importJobs)
      .values({ kind: input.kind, branchId: input.branchId, fileName: input.fileName.slice(0, 200), fileBytes: input.bytes.length, totalRows: staged.length, summary, createdBy: scope.userId, createdByName: scope.userName })
      .returning({ id: importJobs.id });
    for (let i = 0; i < staged.length; i += 1000) {
      await tx.insert(importRows).values(staged.slice(i, i + 1000).map((r) => ({ jobId: job.id, line: r.line, status: r.status, data: r.data, errors: r.errors })));
    }
    return job.id;
  });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: input.branchId, action: "import.upload", entity: "import", entityId: id, details: { kind: input.kind, rows: staged.length, new: summary.new, update: summary.update, exists: summary.exists, errors: summary.error, bytes: input.bytes.length }, ip: input.ip });
  return { id };
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------
const inflate = (j: typeof importJobs.$inferSelect, branchName: string): ImportJob => ({ ...j, branchName, summaryT: j.summary as ImportSummary, resultT: (j.result as ImportResult | null) ?? null, chunks: (j.chunkLog as ImportJob["chunks"]) ?? [] });

/** Null (never the row) when the import belongs to a branch outside the caller's reach. */
export async function getImport(db: DB, scope: Scope, id: string): Promise<ImportJob | null> {
  if (!isUuid(id)) return null;
  const [r] = await db
    .select({ j: importJobs, branchName: branches.name })
    .from(importJobs)
    .innerJoin(branches, eq(branches.id, importJobs.branchId))
    .where(and(eq(importJobs.id, id), branchCond(scope, importJobs.branchId)));
  return r ? inflate(r.j, r.branchName) : null;
}

export async function listImports(db: DB, scope: Scope, limit = 20): Promise<ImportJob[]> {
  const rows = await db
    .select({ j: importJobs, branchName: branches.name })
    .from(importJobs)
    .innerJoin(branches, eq(branches.id, importJobs.branchId))
    .where(branchCond(scope, importJobs.branchId))
    .orderBy(desc(importJobs.createdAt))
    .limit(limit);
  return rows.map((r) => inflate(r.j, r.branchName));
}

/** Rows still waiting to be applied (what the progress bar counts down). */
export async function remainingRows(db: DB, id: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(importRows).where(and(eq(importRows.jobId, id), inArray(importRows.status, ["new", "update"])));
  return r.n;
}

export type ErrorRow = { line: number; status: string; data: Record<string, unknown>; errors: RowError[] };
export async function importProblems(db: DB, scope: Scope, id: string, opts: { limit?: number } = {}): Promise<{ rows: ErrorRow[]; total: number } | null> {
  const job = await getImport(db, scope, id);
  if (!job) return null;
  const where = and(eq(importRows.jobId, id), inArray(importRows.status, ["error", "failed"]));
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(importRows).where(where);
  const q = db.select({ line: importRows.line, status: importRows.status, data: importRows.data, errors: importRows.errors }).from(importRows).where(where).orderBy(asc(importRows.line));
  const rows = (opts.limit ? await q.limit(opts.limit) : await q) as ErrorRow[];
  return { rows, total: n };
}

/** The downloadable error report: one line per problem, with the row's own values so the file can be corrected and uploaded again. */
export async function errorReportCsv(db: DB, scope: Scope, id: string): Promise<{ name: string; csv: string } | null> {
  const job = await getImport(db, scope, id);
  if (!job) return null;
  const p = await importProblems(db, scope, id);
  if (!p) return null;
  const cols = KINDS[job.kind as ImportKind].columns;
  const lines: (string | number)[][] = [];
  for (const r of p.rows) {
    const reasons = r.errors.length ? r.errors : [{ column: "", reason: "Not imported." }];
    const values = cols.map((c) => String(r.data[c.key] ?? ""));
    for (const e of reasons) lines.push([r.line, e.column, e.reason, ...values]);
  }
  return { name: `${job.kind}-import-errors.csv`, csv: "﻿" + toCsv(["row", "column", "reason", ...cols.map((c) => c.key)], lines) };
}

export function templateCsv(kind: ImportKind): string {
  const def = KINDS[kind];
  return "﻿" + toCsv(def.columns.map((c) => c.key), def.sample);
}

// ---------------------------------------------------------------------------------------------
// Confirm / cancel
// ---------------------------------------------------------------------------------------------
async function mine(db: DB, scope: Scope, id: string) {
  if (scope.role !== "super_admin" && scope.role !== "branch_admin") throw new AuthzError("Only admins can import.");
  const job = await getImport(db, scope, id);
  if (!job) throw new UserError("Import not found.");
  assertBranch(scope, job.branchId);
  return job;
}

/** Step 3. A timetable file with any wrong row cannot be confirmed (it is never applied in part). Other kinds apply the good rows and skip the wrong ones. */
export async function confirmImport(db: DB, scope: Scope, id: string, ip = ""): Promise<ImportJob> {
  const job = await mine(db, scope, id);
  if (job.status !== "review") throw new UserError(job.status === "running" ? "This import is already running." : "This import was already handled.");
  const def = KINDS[job.kind as ImportKind];
  const s = job.summaryT;
  if (def.strict && s.error > 0) throw new UserError(`${s.error} row${s.error === 1 ? " has" : "s have"} a problem. A timetable is imported all or nothing, so fix the rows in the error report and upload the file again.`);
  const todo = s.new + s.update;
  if (todo === 0) throw new UserError("There is nothing new to import.");
  await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as DB;
    const [row] = await tx
      .update(importJobs)
      .set({ status: "running", confirmedBy: scope.userId, confirmedAt: new Date(), toApply: todo })
      .where(and(eq(importJobs.id, id), eq(importJobs.status, "review")))
      .returning({ id: importJobs.id });
    if (!row) throw new UserError("This import was already handled.");
    await enqueue(tx, { kind: "import.commit", key: `import:${id}`, payload: { importId: id }, maxAttempts: 5 });
  });
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: job.branchId, action: "import.confirm", entity: "import", entityId: id, details: { kind: job.kind, toApply: todo, skippedBad: s.error }, ip });
  return (await getImport(db, scope, id))!;
}

export async function cancelImport(db: DB, scope: Scope, id: string, ip = "") {
  const job = await mine(db, scope, id);
  const [row] = await db
    .update(importJobs)
    .set({ status: "cancelled", finishedAt: new Date() })
    .where(and(eq(importJobs.id, id), eq(importJobs.status, "review")))
    .returning({ id: importJobs.id });
  if (!row) throw new UserError("Only an import that has not started can be cancelled.");
  await db.delete(importRows).where(eq(importRows.jobId, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: job.branchId, action: "import.cancel", entity: "import", entityId: id, details: { kind: job.kind }, ip });
}

// ---------------------------------------------------------------------------------------------
// Commit
// ---------------------------------------------------------------------------------------------
export type ChunkState = "progress" | "finished" | "busy" | "stopped";

const STATUSES: Outcome["status"][] = ["created", "updated", "exists", "failed"];

async function failImport(db: DB, id: string, message: string) {
  const [j] = await db.update(importJobs).set({ status: "failed", error: message.slice(0, 400), finishedAt: new Date() }).where(and(eq(importJobs.id, id), eq(importJobs.status, "running"))).returning({ branchId: importJobs.branchId, kind: importJobs.kind });
  if (j) await audit(db, { branchId: j.branchId, action: "import.fail", entity: "import", entityId: id, details: { kind: j.kind, reason: message.slice(0, 200) } });
}

/**
 * Applies the next chunk of a confirmed import in ONE transaction. The import row is locked first (`for update skip locked`), so a second caller
 * (the browser, the cron, a retry) gets "busy" instead of working on the same rows. When no row is waiting any more the import is finished.
 */
export async function runImportChunk(db: DB, id: string): Promise<{ state: ChunkState; remaining: number; rows: number; ms: number }> {
  const t0 = performance.now();
  try {
    const r = await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DB;
      const [job] = await tx.select().from(importJobs).where(and(eq(importJobs.id, id), eq(importJobs.status, "running"))).for("update", { skipLocked: true });
      if (!job) {
        const [any] = await tx.select({ status: importJobs.status }).from(importJobs).where(eq(importJobs.id, id));
        return { state: (any?.status === "running" ? "busy" : "stopped") as ChunkState, remaining: 0, rows: 0 };
      }
      const def = KINDS[job.kind as ImportKind];
      const who = job.confirmedBy ? await loadAuthedUser(tx, job.confirmedBy) : null;
      if (!who || (who.role !== "super_admin" && who.role !== "branch_admin")) throw new ImportAbort("The person who confirmed this import is no longer an active admin. Nothing more was imported.");
      const scope = makeScope(who);
      assertBranch(scope, job.branchId);
      const waiting = await tx
        .select({ line: importRows.line, data: importRows.data })
        .from(importRows)
        .where(and(eq(importRows.jobId, id), inArray(importRows.status, ["new", "update"])))
        .orderBy(asc(importRows.line))
        .limit(Math.min(def.chunk, 100_000));
      let outcomes: Outcome[] = [];
      if (waiting.length) outcomes = await def.apply(tx, { scope, branchId: job.branchId }, waiting.map((w) => ({ line: w.line, data: w.data as Record<string, unknown> })));
      for (const status of STATUSES) {
        const lines = outcomes.filter((o) => o.status === status).map((o) => o.line);
        for (let i = 0; i < lines.length; i += 5000) {
          await tx.update(importRows).set({ status }).where(and(eq(importRows.jobId, id), inArray(importRows.line, lines.slice(i, i + 5000))));
        }
      }
      for (const o of outcomes.filter((x) => x.status === "failed")) await tx.update(importRows).set({ errors: [{ column: "", reason: o.error ?? "Refused when the import ran." }] }).where(and(eq(importRows.jobId, id), eq(importRows.line, o.line)));
      const remaining = await remainingRows(tx, id);
      const ms = Math.round(performance.now() - t0);
      const log = [...((job.chunkLog as { n: number; rows: number; ms: number }[]) ?? []), { n: ((job.chunkLog as unknown[]) ?? []).length + 1, rows: waiting.length, ms }];
      if (remaining > 0) {
        await tx.update(importJobs).set({ chunkLog: log }).where(eq(importJobs.id, id));
        return { state: "progress" as ChunkState, remaining, rows: waiting.length };
      }
      const counts = new Map((await tx.select({ s: importRows.status, n: sql<number>`count(*)::int` }).from(importRows).where(eq(importRows.jobId, id)).groupBy(importRows.status)).map((c) => [c.s, c.n]));
      const result: ImportResult = { created: counts.get("created") ?? 0, updated: counts.get("updated") ?? 0, skipped: counts.get("exists") ?? 0, rejected: counts.get("error") ?? 0, failed: counts.get("failed") ?? 0 };
      await tx.update(importJobs).set({ status: "done", result, chunkLog: log, finishedAt: new Date() }).where(eq(importJobs.id, id));
      await audit(tx, { userId: who.id, userName: who.name, branchId: job.branchId, action: "import.done", entity: "import", entityId: id, details: { kind: job.kind, ...result, chunks: log.length } });
      return { state: "finished" as ChunkState, remaining: 0, rows: waiting.length };
    });
    return { ...r, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    if (e instanceof ImportAbort) {
      await failImport(db, id, e.message);
      return { state: "stopped", remaining: 0, rows: 0, ms: Math.round(performance.now() - t0) };
    }
    throw e;
  }
}

/** Runs chunks until the time budget is used up, the import is finished or another caller holds it. */
export async function runImportFor(db: DB, id: string, budgetMs: number): Promise<{ state: ChunkState; remaining: number }> {
  const end = Date.now() + budgetMs;
  for (;;) {
    const t = Date.now();
    const r = await runImportChunk(db, id);
    if (r.state !== "progress") return r;
    // Stop before the next chunk could overrun: assume it takes about as long as this one.
    if (Date.now() + (Date.now() - t) * 1.5 >= end) return r;
  }
}

registerJob("import.commit", async (db, job, ctx) => {
  const id = String(job.payload.importId ?? "");
  if (!isUuid(id)) return;
  try {
    const r = await runImportFor(db, id, Math.max(1000, ctx.deadline - Date.now() - 4000));
    if (r.state === "progress") return { again: 1 };
    if (r.state === "busy") return { again: 3 };
    return { result: { state: r.state } };
  } catch (e) {
    // The queue retries a thrown job; on its last attempt the import is marked failed so it does not look as if it were still running.
    if (job.attempts >= job.maxAttempts) await failImport(db, id, `The import stopped after ${job.attempts} attempts: ${String((e as Error)?.message ?? e)}`);
    throw e;
  }
});
