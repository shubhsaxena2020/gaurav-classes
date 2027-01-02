import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, branches, enrolments, programmes, registrationRequests, students } from "@/db/schema";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { todayIST } from "@/lib/money";
import { branchCond, type Scope } from "./scope";

// ---------------------------------------------------------------------------------------------
// Public side (no signed-in user): what the request form may show and accept.
// ---------------------------------------------------------------------------------------------
export async function listPublicBranches(db: DB) {
  return db.select({ id: branches.id, name: branches.name }).from(branches).where(and(eq(branches.active, true), isNull(branches.deletedAt))).orderBy(asc(branches.name));
}

export async function listPublicBatches(db: DB) {
  return db
    .select({ id: batches.id, branchId: batches.branchId, name: batches.name, programmeName: programmes.name, timing: batches.timing })
    .from(batches)
    .innerJoin(programmes, eq(programmes.id, batches.programmeId))
    .innerJoin(branches, eq(branches.id, batches.branchId))
    .where(and(eq(batches.active, true), isNull(batches.deletedAt), eq(branches.active, true), eq(programmes.active, true)))
    .orderBy(asc(programmes.name), asc(batches.name));
}

export type RequestInput = {
  source?: "Admission chat" | "Website form";
  branchId: string;
  batchId: string | null;
  name: string;
  phone: string;
  guardianName: string;
  guardianPhone: string;
  className: string;
  school: string;
  message: string;
};

/** Stores a pending request. Nothing else is created until an admin approves it. */
export async function submitRegistration(db: DB, input: RequestInput, ip = "", hideDuplicate = false) {
  const name = input.name.trim();
  if (name.length < 2) throw new UserError("Enter the student's name.");
  const phone = normalizePhone(input.phone);
  if (!phone) throw new UserError("Enter a valid 10-digit mobile number.");
  let guardianPhone = "";
  if (input.guardianPhone.trim()) {
    const g = normalizePhone(input.guardianPhone);
    if (!g) throw new UserError("The guardian's mobile number is not valid.");
    guardianPhone = g;
  }
  const [b] = await db.select({ id: branches.id }).from(branches).where(and(eq(branches.id, input.branchId), eq(branches.active, true), isNull(branches.deletedAt)));
  if (!b) throw new UserError("Admission requests are closed right now. Please call the centre.");
  if (input.batchId) {
    const [bt] = await db.select({ id: batches.id }).from(batches).where(and(eq(batches.id, input.batchId), eq(batches.branchId, b.id), eq(batches.active, true), isNull(batches.deletedAt)));
    if (!bt) throw new UserError("That batch is not open for admission.");
  }
  return db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"admission:" + phone}))`);
    const [dup] = await tx
      .select({ id: registrationRequests.id })
      .from(registrationRequests)
      .where(and(eq(registrationRequests.branchId, b.id), eq(registrationRequests.phone, phone), eq(registrationRequests.status, "pending"),
        hideDuplicate ? and(eq(registrationRequests.name, name), eq(registrationRequests.className, input.className.trim().slice(0, 40)),
          input.batchId ? eq(registrationRequests.batchId, input.batchId) : isNull(registrationRequests.batchId)) : undefined))
      .limit(1);
    if (dup && hideDuplicate) return dup;
    if (dup) throw new UserError("We already have a request from this number. The centre will contact you soon.");
    const [row] = await tx
      .insert(registrationRequests)
      .values({ source: input.source ?? "Website form", branchId: b.id, batchId: input.batchId, name, phone, guardianPhone, guardianName: input.guardianName.trim().slice(0, 80), className: input.className.trim().slice(0, 40), school: input.school.trim().slice(0, 120), message: input.message.trim().slice(0, 500) })
      .returning({ id: registrationRequests.id });
    await audit(tx, { branchId: b.id, action: "request.submit", entity: "registration_request", entityId: row.id, ip });
    return row;
  });
}

// ---------------------------------------------------------------------------------------------
// Admin inbox
// ---------------------------------------------------------------------------------------------
export type RequestRow = typeof registrationRequests.$inferSelect & {
  branchName: string;
  batchName: string | null;
  /** Students in the caller's scope that already use the same phone number. */
  duplicates: { id: string; name: string }[];
};

export async function listRequests(db: DB, scope: Scope, opts: { status?: "pending" | "approved" | "rejected"; limit?: number } = {}): Promise<RequestRow[]> {
  const rows = await db
    .select({ r: registrationRequests, branchName: branches.name, batchName: batches.name })
    .from(registrationRequests)
    .innerJoin(branches, eq(branches.id, registrationRequests.branchId))
    .leftJoin(batches, eq(batches.id, registrationRequests.batchId))
    .where(and(branchCond(scope, registrationRequests.branchId), opts.status ? eq(registrationRequests.status, opts.status) : undefined))
    .orderBy(desc(registrationRequests.createdAt))
    .limit(Math.min(opts.limit ?? 200, 500));
  // One query for every pending request's phone number (this used to run one query per row).
  const phones = [...new Set(rows.filter((r) => r.r.status === "pending").map((r) => r.r.phone))];
  const known = phones.length ? await db.select({ id: students.id, name: students.name, phone: students.phone }).from(students).where(and(inArray(students.phone, phones), isNull(students.deletedAt), branchCond(scope, students.branchId))) : [];
  return rows.map((r) => ({
    ...r.r,
    branchName: r.branchName,
    batchName: r.batchName,
    duplicates: r.r.status === "pending" ? known.filter((k) => k.phone === r.r.phone).map((k) => ({ id: k.id, name: k.name })) : [],
  }));
}

export function pendingAdmissions(db: DB, scope: Scope) {
  return db
    .select({ n: sql<number>`count(*)::int` })
    .from(registrationRequests)
    .where(and(eq(registrationRequests.status, "pending"), branchCond(scope, registrationRequests.branchId)));
}

export async function countPendingRequests(db: DB, scope: Scope): Promise<number> {
  const [r] = await pendingAdmissions(db, scope);
  return r.n;
}

/**
 * Approves a pending request atomically: creates the student (or links an existing one when the admin
 * picks `existingStudentId`) and enrols them in the requested batch. If the phone number already belongs
 * to a student the admin must either link to that student or explicitly confirm a new record.
 */
export async function approveRequest(
  db: DB,
  scope: Scope,
  id: string,
  opts: { existingStudentId?: string; confirmDuplicate?: boolean; ip?: string } = {},
) {
  return db.transaction(async (tx) => {
    const [req] = await tx
      .select()
      .from(registrationRequests)
      .where(and(eq(registrationRequests.id, id), branchCond(scope, registrationRequests.branchId)))
      .for("update");
    if (!req) throw new UserError("Request not found.");
    if (req.status !== "pending") throw new UserError("This request was already handled.");

    let studentId: string;
    if (opts.existingStudentId) {
      const [s] = await tx
        .select({ id: students.id, branchId: students.branchId })
        .from(students)
        .where(and(eq(students.id, opts.existingStudentId), isNull(students.deletedAt), branchCond(scope, students.branchId)));
      if (!s || s.branchId !== req.branchId) throw new UserError("The chosen student is not in this request's branch.");
      studentId = s.id;
    } else {
      const dups = await tx
        .select({ id: students.id })
        .from(students)
        .where(and(eq(students.phone, req.phone), isNull(students.deletedAt), branchCond(scope, students.branchId)));
      if (dups.length && !opts.confirmDuplicate) throw new UserError("A student with this phone number already exists. Link to them, or confirm a new record.");
      const [s] = await tx
        .insert(students)
        .values({ branchId: req.branchId, name: req.name, phone: req.phone, guardianName: req.guardianName, guardianPhone: req.guardianPhone, className: req.className, school: req.school })
        .returning({ id: students.id });
      studentId = s.id;
    }

    let enrolmentId: string | null = null;
    if (req.batchId) {
      const [batch] = await tx.select().from(batches).where(and(eq(batches.id, req.batchId), isNull(batches.deletedAt))).for("update");
      if (!batch || !batch.active) throw new UserError("The requested batch is closed. Reject the request or edit it first.");
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(enrolments).where(and(eq(enrolments.batchId, batch.id), eq(enrolments.status, "active")));
      if (n >= batch.capacity) throw new UserError(`The batch is full (${batch.capacity} seats).`);
      const [prior] = await tx.select().from(enrolments).where(and(eq(enrolments.studentId, studentId), eq(enrolments.batchId, batch.id)));
      if (prior?.status === "active") {
        enrolmentId = prior.id;
      } else if (prior) {
        await tx.update(enrolments).set({ status: "active", joinedOn: todayIST(), updatedAt: new Date() }).where(eq(enrolments.id, prior.id));
        enrolmentId = prior.id;
      } else {
        const [e] = await tx.insert(enrolments).values({ studentId, batchId: batch.id, branchId: batch.branchId, joinedOn: todayIST() }).returning({ id: enrolments.id });
        enrolmentId = e.id;
      }
    }
    await tx
      .update(registrationRequests)
      .set({ status: "approved", reviewedBy: scope.userId, reviewedAt: new Date(), studentId })
      .where(eq(registrationRequests.id, id));
    await audit(tx as unknown as DB, { userId: scope.userId, userName: scope.userName, branchId: req.branchId, action: "request.approve", entity: "registration_request", entityId: id, details: { studentId, enrolmentId, linkedExisting: !!opts.existingStudentId }, ip: opts.ip });
    return { studentId, enrolmentId };
  });
}

export async function rejectRequest(db: DB, scope: Scope, id: string, reason: string, ip = "") {
  const [req] = await db.select().from(registrationRequests).where(and(eq(registrationRequests.id, id), branchCond(scope, registrationRequests.branchId)));
  if (!req) throw new UserError("Request not found.");
  if (req.status !== "pending") throw new UserError("This request was already handled.");
  const [row] = await db
    .update(registrationRequests)
    .set({ status: "rejected", reviewedBy: scope.userId, reviewedAt: new Date(), rejectReason: reason.trim().slice(0, 200) })
    .where(and(eq(registrationRequests.id, id), eq(registrationRequests.status, "pending")))
    .returning({ id: registrationRequests.id });
  if (!row) throw new UserError("This request was already handled.");
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: req.branchId, action: "request.reject", entity: "registration_request", entityId: id, ip });
}
