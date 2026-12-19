import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, batchTeachers, branches, enrolments, programmes, subjects, userBranches, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { AuthzError, UserError } from "@/lib/errors";
import { afterCursor, decodeCursor, finishPage, likePattern, pageSize, searchText, type Page } from "./paging";
import { assertLiveBranch } from "./live-branch";
import { branchCond, type Scope } from "./scope";

// ---------------------------------------------------------------------------------------------
// Programmes and subjects: a global catalogue. Every admin reads it; only the super admin writes.
// ---------------------------------------------------------------------------------------------
export type ProgrammeRow = typeof programmes.$inferSelect & { subjects: { id: string; name: string }[] };

function requireSuper(scope: Scope) {
  if (!scope.all) throw new AuthzError("Only the super admin can change programmes and subjects.");
}

export async function listProgrammes(db: DB, _scope: Scope, opts: { includeInactive?: boolean } = {}): Promise<ProgrammeRow[]> {
  // Programmes and subjects are two small tables: read both at once (the catalogue is tiny) instead of one after the other.
  const [rows, subs] = await Promise.all([
    db
      .select()
      .from(programmes)
      .where(and(isNull(programmes.deletedAt), opts.includeInactive === false ? eq(programmes.active, true) : undefined))
      .orderBy(asc(programmes.name)),
    db.select({ id: subjects.id, name: subjects.name, programmeId: subjects.programmeId }).from(subjects).where(isNull(subjects.deletedAt)).orderBy(asc(subjects.name)),
  ]);
  if (!rows.length) return [];
  return rows.map((p) => ({ ...p, subjects: subs.filter((s) => s.programmeId === p.id).map((s) => ({ id: s.id, name: s.name })) }));
}

export async function saveProgramme(db: DB, scope: Scope, input: { id?: string; name: string; description: string }, ip = "") {
  requireSuper(scope);
  const name = input.name.trim();
  if (name.length < 2) throw new UserError("Enter the programme name.");
  const dup = await db.select({ id: programmes.id }).from(programmes).where(and(sql`lower(${programmes.name}) = ${name.toLowerCase()}`, isNull(programmes.deletedAt)));
  if (dup.some((d) => d.id !== input.id)) throw new UserError(`A programme named "${name}" already exists.`);
  if (input.id) {
    const [row] = await db.update(programmes).set({ name, description: input.description.trim(), updatedAt: new Date() }).where(and(eq(programmes.id, input.id), isNull(programmes.deletedAt))).returning();
    if (!row) throw new UserError("Programme not found.");
    await audit(db, { userId: scope.userId, userName: scope.userName, action: "programme.update", entity: "programme", entityId: row.id, ip });
    return row;
  }
  const [row] = await db.insert(programmes).values({ name, description: input.description.trim() }).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, action: "programme.create", entity: "programme", entityId: row.id, ip });
  return row;
}

export async function setProgrammeActive(db: DB, scope: Scope, id: string, active: boolean, ip = "") {
  requireSuper(scope);
  const [row] = await db.update(programmes).set({ active, updatedAt: new Date() }).where(and(eq(programmes.id, id), isNull(programmes.deletedAt))).returning({ id: programmes.id });
  if (!row) throw new UserError("Programme not found.");
  await audit(db, { userId: scope.userId, userName: scope.userName, action: active ? "programme.activate" : "programme.deactivate", entity: "programme", entityId: id, ip });
}

export async function addSubject(db: DB, scope: Scope, programmeId: string, nameRaw: string, ip = "") {
  requireSuper(scope);
  const name = nameRaw.trim();
  if (name.length < 2) throw new UserError("Enter the subject name.");
  const [p] = await db.select({ id: programmes.id }).from(programmes).where(and(eq(programmes.id, programmeId), isNull(programmes.deletedAt)));
  if (!p) throw new UserError("Programme not found.");
  const dup = await db.select({ id: subjects.id }).from(subjects).where(and(eq(subjects.programmeId, programmeId), sql`lower(${subjects.name}) = ${name.toLowerCase()}`, isNull(subjects.deletedAt)));
  if (dup.length) throw new UserError(`"${name}" is already a subject of this programme.`);
  const [row] = await db.insert(subjects).values({ programmeId, name }).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, action: "subject.create", entity: "subject", entityId: row.id, ip });
  return row;
}

export async function removeSubject(db: DB, scope: Scope, id: string, ip = "") {
  requireSuper(scope);
  const [row] = await db.update(subjects).set({ deletedAt: new Date() }).where(and(eq(subjects.id, id), isNull(subjects.deletedAt))).returning({ id: subjects.id });
  if (!row) throw new UserError("Subject not found.");
  await audit(db, { userId: scope.userId, userName: scope.userName, action: "subject.remove", entity: "subject", entityId: id, ip });
}

// ---------------------------------------------------------------------------------------------
// Batches: one batch belongs to exactly one branch.
// ---------------------------------------------------------------------------------------------
export type BatchInput = {
  branchId: string;
  programmeId: string;
  name: string;
  timing: string;
  startDate: string | null;
  endDate: string | null;
  capacity: number;
  feePlanId?: string | null;
  teacherIds: string[];
};

export type BatchRow = {
  id: string;
  branchId: string;
  branchName: string;
  programmeId: string;
  programmeName: string;
  name: string;
  timing: string;
  startDate: string | null;
  endDate: string | null;
  capacity: number;
  feePlanId: string | null;
  active: boolean;
  enrolled: number;
  teachers: { id: string; name: string }[];
};

type BatchListOpts = { branchId?: string; includeInactive?: boolean; q?: string; id?: string };

async function batchRows(db: DB, scope: Scope, opts: BatchListOpts, cursor: ReturnType<typeof decodeCursor>, limit?: number): Promise<BatchRow[]> {
  const { q } = searchText(opts.q);
  const base = db
    .select({
      b: batches,
      branchName: branches.name,
      programmeName: programmes.name,
      enrolled: sql<number>`(select count(*)::int from ${enrolments} e where e.batch_id = ${batches.id} and e.status = 'active')`,
    })
    .from(batches)
    .innerJoin(branches, eq(branches.id, batches.branchId))
    .innerJoin(programmes, eq(programmes.id, batches.programmeId))
    .where(
      and(
        isNull(batches.deletedAt),
        branchCond(scope, batches.branchId),
        opts.id ? eq(batches.id, opts.id) : undefined,
        opts.branchId ? eq(batches.branchId, opts.branchId) : undefined,
        opts.includeInactive === false ? eq(batches.active, true) : undefined,
        q ? or(ilike(batches.name, likePattern(q)), ilike(programmes.name, likePattern(q))) : undefined,
        afterCursor([sql`${branches.name}`, sql`${batches.name}`, sql`${batches.id}`], cursor),
      ),
    )
    .orderBy(asc(branches.name), asc(batches.name), asc(batches.id));
  const rows = await (limit ? base.limit(limit) : base);
  if (!rows.length) return [];
  const teach = await db
    .select({ batchId: batchTeachers.batchId, id: users.id, name: users.name })
    .from(batchTeachers)
    .innerJoin(users, eq(users.id, batchTeachers.teacherId))
    .where(inArray(batchTeachers.batchId, rows.map((r) => r.b.id)));
  return rows.map((r) => ({
    id: r.b.id,
    branchId: r.b.branchId,
    branchName: r.branchName,
    programmeId: r.b.programmeId,
    programmeName: r.programmeName,
    name: r.b.name,
    timing: r.b.timing,
    startDate: r.b.startDate,
    endDate: r.b.endDate,
    capacity: r.b.capacity,
    feePlanId: r.b.feePlanId,
    active: r.b.active,
    enrolled: r.enrolled,
    teachers: teach.filter((t) => t.batchId === r.b.id).map((t) => ({ id: t.id, name: t.name })),
  }));
}

/** Every batch in scope. Used by forms and selectors (hundreds of rows at most); the Batches screen pages with pageBatches. */
export async function listBatches(db: DB, scope: Scope, opts: { branchId?: string; includeInactive?: boolean } = {}): Promise<BatchRow[]> {
  return batchRows(db, scope, opts, null);
}

/** One page of batches ordered by branch, name, id, with optional name/programme search. */
export async function pageBatches(db: DB, scope: Scope, opts: BatchListOpts & { cursor?: string; size?: number } = {}): Promise<Page<BatchRow>> {
  const size = pageSize(opts.size);
  const rows = await batchRows(db, scope, opts, decodeCursor(opts.cursor, 3), size + 1);
  return finishPage(rows, size, (r) => [r.branchName, r.name, r.id]);
}

/** Null (never the row) when the batch is outside the caller scope. */
export async function getBatch(db: DB, scope: Scope, id: string): Promise<BatchRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return (await batchRows(db, scope, { id }, null, 1))[0] ?? null;
}

/** Teachers of one branch, for the batch form. */
export async function listBranchTeachers(db: DB, scope: Scope, branchId: string) {
  if (!scope.all && !scope.branchIds.includes(branchId)) return [];
  return db
    .select({ id: users.id, name: users.name })
    .from(users)
    .innerJoin(userBranches, eq(userBranches.userId, users.id))
    .where(and(eq(userBranches.branchId, branchId), eq(users.role, "teacher"), eq(users.active, true), isNull(users.deletedAt)))
    .orderBy(asc(users.name));
}

async function validateBatch(db: DB, scope: Scope, input: BatchInput, exceptId?: string) {
  await assertLiveBranch(db, scope, input.branchId);
  const name = input.name.trim();
  if (name.length < 2) throw new UserError("Enter the batch name.");
  if (!Number.isInteger(input.capacity) || input.capacity < 1 || input.capacity > 500) throw new UserError("Capacity must be between 1 and 500.");
  if (input.startDate && input.endDate && input.endDate < input.startDate) throw new UserError("The end date is before the start date.");
  const [b] = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.id, input.branchId), isNull(branches.deletedAt)));
  if (!b) throw new UserError("Branch not found.");
  const [p] = await db.select({ id: programmes.id }).from(programmes).where(and(eq(programmes.id, input.programmeId), isNull(programmes.deletedAt)));
  if (!p) throw new UserError("Pick a programme.");
  const dup = await db.select({ id: batches.id }).from(batches).where(and(eq(batches.branchId, input.branchId), sql`lower(${batches.name}) = ${name.toLowerCase()}`, isNull(batches.deletedAt)));
  if (dup.some((d) => d.id !== exceptId)) throw new UserError(`This branch already has a batch named "${name}".`);
  if (input.teacherIds.length) {
    const ok = await listBranchTeachers(db, scope, input.branchId);
    for (const t of input.teacherIds) if (!ok.some((o) => o.id === t)) throw new UserError("A chosen teacher does not work in this branch.");
  }
  return name;
}

export async function createBatch(db: DB, scope: Scope, input: BatchInput, ip = "") {
  const name = await validateBatch(db, scope, input);
  const [row] = await db
    .insert(batches)
    .values({ branchId: input.branchId, programmeId: input.programmeId, name, timing: input.timing.trim(), startDate: input.startDate, endDate: input.endDate, capacity: input.capacity, feePlanId: input.feePlanId ?? null })
    .returning();
  if (input.teacherIds.length) await db.insert(batchTeachers).values(input.teacherIds.map((teacherId) => ({ batchId: row.id, teacherId })));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "batch.create", entity: "batch", entityId: row.id, ip });
  return row;
}

export async function updateBatch(db: DB, scope: Scope, id: string, input: BatchInput, ip = "") {
  const existing = await getBatch(db, scope, id);
  if (!existing) throw new UserError("Batch not found.");
  if (input.branchId !== existing.branchId) throw new UserError("A batch cannot move to another branch.");
  const name = await validateBatch(db, scope, input, id);
  if (input.capacity < existing.enrolled) throw new UserError(`${existing.enrolled} students are already enrolled; capacity cannot go below that.`);
  const [row] = await db
    .update(batches)
    .set({ programmeId: input.programmeId, name, timing: input.timing.trim(), startDate: input.startDate, endDate: input.endDate, capacity: input.capacity, feePlanId: input.feePlanId ?? null, updatedAt: new Date() })
    .where(eq(batches.id, id))
    .returning();
  await db.delete(batchTeachers).where(eq(batchTeachers.batchId, id));
  if (input.teacherIds.length) await db.insert(batchTeachers).values(input.teacherIds.map((teacherId) => ({ batchId: id, teacherId })));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "batch.update", entity: "batch", entityId: id, ip });
  return row;
}

export async function setBatchActive(db: DB, scope: Scope, id: string, active: boolean, ip = "") {
  const existing = await getBatch(db, scope, id);
  if (!existing) throw new UserError("Batch not found.");
  await db.update(batches).set({ active, updatedAt: new Date() }).where(eq(batches.id, id));
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: existing.branchId, action: active ? "batch.activate" : "batch.deactivate", entity: "batch", entityId: id, ip });
}
