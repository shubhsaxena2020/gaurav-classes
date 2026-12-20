/**
 * From an upload to the EXISTING import review (WP-12). Two deterministic server functions, neither of which is a harness tool, so no model and
 * no run can call them: `dryRunMapped` (writes nothing) and `stageMappedImport` (writes the normal import review rows and nothing else; applying
 * the import is still the existing admin Confirm on /imports/<id>). Both take the mapping a PERSON chose. Staging is idempotent per
 * (file text version, kind, branch, mapping): a double click, a retry or another tab returns the same import and never a second copy.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DB } from "@/db";
import { branches, importJobs } from "@/db/schema";
import { harnessUploadStages } from "@/db/harness/memory";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { isUuid } from "@/server/access";
import { authorizeEffect, type Authority } from "../core/contract";
import { evaluateImport, createImport } from "@/server/imports";
import { isImportKind, type ImportKind } from "@/server/import-kinds";
import type { Scope } from "@/server/scope";
import { canonicalCsv, mappingProblem, parseCsv, type Mapping } from "./map";
import { getUpload, readyForUse, uploadAllowed, type UploadRow } from "./uploads";

export type DryRun = { kind: ImportKind; rows: number; new: number; update: number; exists: number; error: number; notes: string[]; errorColumns: { column: string; count: number }[]; errorKinds: { reason: string; count: number }[]; samples: { line: number; column: string }[] };
export type StageFail = { ok: false; reason: string };

/** Quotes, numbers and long tokens are masked so a message can say what is wrong without repeating what the file contains. */
export const maskReason = (r: string): string => r.replace(/"[^"]*"|“[^”]*”/g, "…").replace(/\d[\d,.:/-]*/g, "N").replace(/\s+/g, " ").trim().slice(0, 160);

async function prepare(db: DB, scope: Scope, auth: Authority | null, input: { uploadId: string; kind: string; branchId: string; mapping: Mapping; now: Date }): Promise<{ ok: true; upload: UploadRow; kind: ImportKind; csv: string; lineMap: Map<number, number> } | StageFail> {
  if (!uploadAllowed(auth) || !authorizeEffect(auth, "imports.manage") || (scope.role !== "super_admin" && scope.role !== "branch_admin")) return { ok: false, reason: "Only an admin can prepare an import." };
  if (!isImportKind(input.kind)) return { ok: false, reason: "Pick what you are importing." };
  if (!isUuid(input.branchId)) return { ok: false, reason: "Pick the branch to import into." };
  const upload = await getUpload(db, auth, input.uploadId, input.now);
  if (!upload) return { ok: false, reason: "That file was not found. It may have expired; upload it again." };
  if (upload.kind !== "csv" && upload.kind !== "xlsx") return { ok: false, reason: "Only CSV and Excel files can be imported." };
  if (!readyForUse(upload)) return { ok: false, reason: "Check the text against the file and confirm it first." };
  const parsed = parseCsv(upload.text);
  const bad = mappingProblem(input.kind, input.mapping, parsed.header.length);
  if (bad) return { ok: false, reason: bad };
  const c = canonicalCsv(input.kind, parsed, input.mapping);
  if ("problem" in c) return { ok: false, reason: c.problem };
  return { ok: true, upload, kind: input.kind, csv: c.csv, lineMap: c.lineMap };
}

/** Parse, map and check every row against the same rules as the forms. WRITES NOTHING. */
export async function dryRunMapped(db: DB, scope: Scope, auth: Authority | null, input: { uploadId: string; kind: string; branchId: string; mapping: Mapping; now: Date }): Promise<{ ok: true; result: DryRun } | StageFail> {
  const p = await prepare(db, scope, auth, input);
  if (!p.ok) return p;
  try {
    const ev = await evaluateImport(db, scope, { kind: p.kind, branchId: input.branchId, fileName: p.upload.name, bytes: new TextEncoder().encode(p.csv) });
    const cols = new Map<string, number>();
    const kinds = new Map<string, number>();
    const samples: { line: number; column: string }[] = [];
    for (const r of ev.staged) {
      if (r.status !== "error") continue;
      for (const e of r.errors) {
        cols.set(e.column, (cols.get(e.column) ?? 0) + 1);
        const m = maskReason(e.reason);
        kinds.set(m, (kinds.get(m) ?? 0) + 1);
      }
      if (samples.length < 10) samples.push({ line: p.lineMap.get(r.line) ?? r.line, column: r.errors[0]?.column ?? "" });
    }
    const top = <T,>(m: Map<string, number>, f: (k: string, n: number) => T) => [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 8).map(([k, n]) => f(k, n));
    return { ok: true, result: { kind: p.kind, rows: ev.staged.length, new: ev.summary.new, update: ev.summary.update, exists: ev.summary.exists, error: ev.summary.error, notes: ev.summary.notes.map(maskReason).slice(0, 6), errorColumns: top(cols, (column, count) => ({ column: column.slice(0, 40), count })), errorKinds: top(kinds, (reason, count) => ({ reason, count })), samples } };
  } catch (e) {
    if (e instanceof UserError) return { ok: false, reason: e.message };
    throw e;
  }
}

export const stageKeyOf = (u: Pick<UploadRow, "sha256" | "textVersion">, kind: string, branchId: string, mapping: Mapping): string =>
  createHash("sha256").update(JSON.stringify([u.sha256, u.textVersion, kind, branchId, Object.keys(mapping).sort().map((k) => [k, mapping[k]])])).digest("hex");

/** Stage the mapped file as a normal import in "review". Idempotent. Nothing is imported until an admin confirms it on the import page. */
export async function stageMappedImport(db: DB, scope: Scope, auth: Authority | null, input: { uploadId: string; kind: string; branchId: string; mapping: Mapping; now: Date; ip?: string }): Promise<{ ok: true; importId: string; reused: boolean } | StageFail> {
  const p = await prepare(db, scope, auth, input);
  if (!p.ok) return p;
  const key = stageKeyOf(p.upload, p.kind, input.branchId, input.mapping);
  const [live] = await db.select({ id: branches.id }).from(branches).where(eq(branches.id, input.branchId));
  if (!live) return { ok: false, reason: "That branch was not found." };
  try {
    return await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as DB;
      const claimed = await tx.insert(harnessUploadStages).values({ stageKey: key, uploadId: p.upload.id, createdBy: scope.userId }).onConflictDoNothing().returning({ k: harnessUploadStages.stageKey });
      if (!claimed.length) {
        const [s] = await tx.select().from(harnessUploadStages).where(eq(harnessUploadStages.stageKey, key));
        if (s?.importId) {
          const [j] = await tx.select({ id: importJobs.id, status: importJobs.status }).from(importJobs).where(and(eq(importJobs.id, s.importId), inArray(importJobs.status, ["review", "running", "done"])));
          if (j) return { ok: true as const, importId: j.id, reused: true };
        }
        // the earlier import was cancelled or failed: stage again under the same key
      }
      const { id } = await createImport(tx, scope, { kind: p.kind, branchId: input.branchId, fileName: p.upload.name, bytes: new TextEncoder().encode(p.csv), ip: input.ip });
      await tx.update(harnessUploadStages).set({ importId: id }).where(eq(harnessUploadStages.stageKey, key));
      await audit(tx, { userId: scope.userId, userName: scope.userName, branchId: input.branchId, action: "harness.import.stage", entity: "import", entityId: id, details: { kind: p.kind, upload: p.upload.id, version: p.upload.textVersion, rows: p.lineMap.size }, ip: input.ip });
      return { ok: true as const, importId: id, reused: false };
    });
  } catch (e) {
    if (e instanceof UserError) return { ok: false, reason: e.message };
    throw e;
  }
}


/** The single live centre branch for this person: their only branch, or the only live branch when they cover all. Null when it is not unambiguous. */
export async function centreBranchId(db: DB, scope: Scope): Promise<string | null> {
  const live = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.active, true), isNull(branches.deletedAt)));
  const mine = live.filter((b) => scope.all || scope.branchIds.includes(b.id));
  return mine.length === 1 ? mine[0].id : null;
}
