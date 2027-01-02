import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterCursor, decodeCursor, finishPage, pageSize, studentSearchCond, type Page } from "./paging";
import type { DB } from "@/db";
import { parentLinks, auditLog, batches, branches, enrolments, programmes, registrationRequests, students, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { can } from "@/lib/permissions";
import { AuthzError, UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";
import { todayIST } from "@/lib/money";
import { applyFeePlanTx, type FeeAssignment } from "./fees";
import { assertLiveBranch } from "./live-branch";
import { branchCond, type Scope } from "./scope";

export type StudentInput = {
  branchId: string;
  name: string;
  phone: string;
  guardianName: string;
  guardianPhone: string;
  className: string;
  school: string;
};

export type StudentRow = typeof students.$inferSelect & { branchName: string; activeEnrolments: number; /** created_at at full microsecond precision, as text: the keyset cursor for "newest first" (a JS Date would lose digits and skip rows). */ createdKey: string };

/** Thrown when another student in the caller's scope already uses this phone number. The UI shows the matches and lets the admin confirm. */
export class DuplicatePhoneError extends UserError {
  constructor(public matches: { id: string; name: string; branchName: string }[]) {
    super("A student with this phone number already exists.");
  }
}

/** Students in the caller's scope that share `phone`. Never looks outside the caller's branches. */
export async function findDuplicatePhone(db: DB, scope: Scope, phone: string, exceptId?: string) {
  const rows = await db
    .select({ id: students.id, name: students.name, branchName: branches.name })
    .from(students)
    .innerJoin(branches, eq(branches.id, students.branchId))
    .where(and(eq(students.phone, phone), isNull(students.deletedAt), branchCond(scope, students.branchId)));
  return rows.filter((r) => r.id !== exceptId);
}

/** "new" = newest first (the default for the staff list: a student just added is on page 1); "az" = A to Z ignoring case. */
export type StudentSort = "new" | "az";

type StudentListOpts = { sort?: StudentSort; q?: string; branchId?: string; batchId?: string; /** Only students with no active enrolment in this batch (the "enrol a student" picker). */ notInBatchId?: string; includeInactive?: boolean };

async function studentRows(db: DB, scope: Scope, opts: StudentListOpts, cursor: ReturnType<typeof decodeCursor>, limit: number): Promise<StudentRow[]> {
  const newest = (opts.sort ?? "az") === "new";
  const lname = sql`lower(${students.name})`;
  const rows = await db
    .select({
      s: students,
      branchName: branches.name,
      activeEnrolments: sql<number>`(select count(*)::int from ${enrolments} e where e.student_id = ${students.id} and e.status = 'active')`,
      createdKey: sql<string>`${students.createdAt}::text`,
    })
    .from(students)
    .innerJoin(branches, eq(branches.id, students.branchId))
    .where(
      and(
        isNull(students.deletedAt),
        branchCond(scope, students.branchId),
        opts.branchId ? eq(students.branchId, opts.branchId) : undefined,
        opts.includeInactive ? undefined : eq(students.active, true),
        studentSearchCond(opts.q),
        opts.batchId ? sql`exists (select 1 from ${enrolments} e where e.student_id = ${students.id} and e.batch_id = ${opts.batchId} and e.status = 'active')` : undefined,
        opts.notInBatchId ? sql`not exists (select 1 from ${enrolments} e where e.student_id = ${students.id} and e.batch_id = ${opts.notInBatchId} and e.status = 'active')` : undefined,
        newest ? afterCursor([sql`${students.createdAt}`, sql`${students.id}`], cursor, "desc", ["timestamptz", "uuid"]) : afterCursor([lname, sql`${students.id}`], cursor),
      ),
    )
    .orderBy(...(newest ? [desc(students.createdAt), desc(students.id)] : [asc(lname), asc(students.id)]))
    .limit(limit);
  return rows.map((r) => ({ ...r.s, branchName: r.branchName, activeEnrolments: r.activeEnrolments, createdKey: r.createdKey }));
}

/** One page of students (newest first by default, or A to Z ignoring case), id as tie-breaker, with an opaque cursor for the next page. */
export async function pageStudents(db: DB, scope: Scope, opts: StudentListOpts & { cursor?: string; size?: number } = {}): Promise<Page<StudentRow>> {
  const size = pageSize(opts.size);
  const sort = opts.sort ?? "new";
  const rows = await studentRows(db, scope, { ...opts, sort }, decodeCursor(opts.cursor, 2), size + 1);
  return finishPage(rows, size, (r) => [sort === "new" ? r.createdKey : r.name.toLowerCase(), r.id]);
}

/** The newest students that were NOT created from a public admission request (added by staff, or imported): the "Recently added by staff" strip on /admissions. */
export async function recentStaffAdded(db: DB, scope: Scope, limit = 10) {
  return db
    .select({ id: students.id, name: students.name, phone: students.phone, className: students.className, createdAt: students.createdAt, branchName: branches.name })
    .from(students)
    .innerJoin(branches, eq(branches.id, students.branchId))
    .where(and(isNull(students.deletedAt), branchCond(scope, students.branchId), sql`not exists (select 1 from ${registrationRequests} r where r.student_id = ${students.id})`))
    .orderBy(desc(students.createdAt), desc(students.id))
    .limit(Math.min(limit, 20));
}

/** Up to `limit` students (for callers that need a plain list, such as tests); screens use pageStudents. */
export async function listStudents(db: DB, scope: Scope, opts: StudentListOpts & { limit?: number } = {}): Promise<StudentRow[]> {
  return studentRows(db, scope, opts, null, Math.min(opts.limit ?? 300, 1000));
}

/** Null (never the row) when the student is outside the caller scope. */
/** Only managers may see linked logins. Restrict them to this same visible student. */
export async function studentProfile(db: DB, scope: Scope, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const manage = can(scope.role, "students.manage");
  const [profile] = await db.select({
    id: students.id, branchId: students.branchId, name: students.name, phone: students.phone,
    guardianName: students.guardianName, guardianPhone: students.guardianPhone,
    className: students.className, school: students.school, active: students.active,
    login: manage ? sql<{ phone: string; locked: boolean } | null>`(select json_build_object(
      'phone', u.phone, 'locked', coalesce(u.locked_until > now(), false)) from ${users} u
      where u.id=${students.userId} and u.deleted_at is null)` : sql<null>`null`,
    parents: manage ? sql<{ userId: string; name: string; phone: string }[]>`coalesce((select json_agg(
      json_build_object('userId',u.id,'name',u.name,'phone',u.phone) order by u.name)
      from ${parentLinks} p join ${users} u on u.id=p.parent_user_id
      where p.student_id=${students.id} and p.branch_id=${students.branchId} and u.deleted_at is null), '[]')`
      : sql<never[]>`'[]'::json`,
  }).from(students).where(and(eq(students.id, id), isNull(students.deletedAt), branchCond(scope, students.branchId)));
  return profile ?? null;
}

export async function getStudent(db: DB, scope: Scope, id: string): Promise<StudentRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return (await studentsById(db,scope,[id]))[0] ?? null;
}

export async function studentsById(db:DB,scope:Scope,ids:string[]):Promise<StudentRow[]> {
  const rows = await db
    .select({
      s: students,
      branchName: branches.name,
      activeEnrolments: sql<number>`(select count(*)::int from ${enrolments} e where e.student_id = ${students.id} and e.status = 'active')`,
      createdKey: sql<string>`${students.createdAt}::text`,
    })
    .from(students)
    .innerJoin(branches, eq(branches.id, students.branchId))
    .where(and(inArray(students.id,ids), isNull(students.deletedAt), branchCond(scope, students.branchId)));
  return rows.map(r => ({ ...r.s, branchName:r.branchName, activeEnrolments:r.activeEnrolments, createdKey:r.createdKey }));
}

export function clean(input: StudentInput) {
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
  return { name, phone, guardianPhone, guardianName: input.guardianName.trim(), className: input.className.trim(), school: input.school.trim() };
}

/**
 * Creates a student. When the phone number is already used by a student the caller can see, it throws
 * DuplicatePhoneError (a warning, not a hard block) unless `confirmDuplicate` is true.
 */
export async function createStudent(db: DB, scope: Scope, input: StudentInput, opts: { confirmDuplicate?: boolean; ip?: string } = {}) {
  await assertLiveBranch(db, scope, input.branchId);
  const c = clean(input);
  if (!opts.confirmDuplicate) {
    const dups = await findDuplicatePhone(db, scope, c.phone);
    if (dups.length) throw new DuplicatePhoneError(dups);
  }
  const [row] = await db.insert(students).values({ branchId: input.branchId, ...c }).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "student.create", entity: "student", entityId: row.id, details: { duplicateConfirmed: !!opts.confirmDuplicate }, ip: opts.ip });
  return row;
}

export async function updateStudent(db: DB, scope: Scope, id: string, input: StudentInput, opts: { confirmDuplicate?: boolean; ip?: string } = {}) {
  const existing = await getStudent(db, scope, id);
  if (!existing) throw new UserError("Student not found.");
  if (input.branchId !== existing.branchId) throw new UserError("A student cannot move to another branch.");
  const c = clean(input);
  if (!opts.confirmDuplicate && c.phone !== existing.phone) {
    const dups = await findDuplicatePhone(db, scope, c.phone, id);
    if (dups.length) throw new DuplicatePhoneError(dups);
  }
  // The student's sign-in uses the student's own mobile number, so the two change together (or not at all).
  if (existing.userId && c.phone !== existing.phone) {
    const [clash] = await db.select({ id: users.id }).from(users).where(and(eq(users.phone, c.phone), isNull(users.deletedAt)));
    if (clash && clash.id !== existing.userId) throw new UserError("That mobile number already belongs to another account, so it cannot be this student's sign-in number.");
    await db.update(users).set({ phone: c.phone, updatedAt: new Date() }).where(eq(users.id, existing.userId));
  }
  const [row] = await db.update(students).set({ ...c, updatedAt: new Date() }).where(eq(students.id, id)).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "student.update", entity: "student", entityId: id, ip: opts.ip });
  return row;
}

export type StudentEdit = { student: StudentRow; values: ReturnType<typeof clean>; active: boolean };

// Called inside the serializable confirmation that re-read and verified every preview line.
// Sign-in number changes still use updateStudent, with its duplicate and account checks.
export async function saveStudentEdits(db: DB, scope: Scope, edits: StudentEdit[], ip: string) {
  if (!can(scope.role, "students.manage") || edits.some(e => e.student.phone !== e.values.phone)) throw new AuthzError();
  const rows = edits.map(({ student, values, active }) => ({ key:student.id, name:values.name, guardianName:values.guardianName, guardianPhone:values.guardianPhone, school:values.school, className:values.className, active }));
  const changed = await db.update(students).set({
    name: sql`v.name`, guardianName: sql`v."guardianName"`, guardianPhone: sql`v."guardianPhone"`,
    school: sql`v.school`, className: sql`v."className"`, active: sql`v.active`, updatedAt: new Date(),
  }).from(sql`jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as v(key uuid, name text, "guardianName" text,
    "guardianPhone" text, school text, "className" text, active boolean)`)
    .where(and(sql`${students.id}=v.key`,branchCond(scope,students.branchId),isNull(students.deletedAt)))
    .returning({id:students.id,updatedAt:students.updatedAt});
  if (changed.length !== rows.length) throw new UserError("A student changed. Review the preview again.");
  await db.insert(auditLog).values(edits.map(({student,active})=>({
    userId:scope.userId,userName:scope.userName,branchId:student.branchId,entity:"student",entityId:student.id,ip,
    action:active===student.active?"student.update":active?"student.activate":"student.deactivate",details:{via:"ai_assistant"},
  })));
  return new Map(changed.map(row=>[row.id,row]));
}

export async function setStudentActive(db: DB, scope: Scope, id: string, active: boolean, ip = "") {
  const existing = await getStudent(db, scope, id);
  if (!existing) throw new UserError("Student not found.");
  const [saved] = await db.update(students).set({ active, updatedAt: new Date() }).where(eq(students.id, id)).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: existing.branchId, action: active ? "student.activate" : "student.deactivate", entity: "student", entityId: id, ip });
  return saved;
}

// ---------------------------------------------------------------------------------------------
// Enrolments
// ---------------------------------------------------------------------------------------------
export type EnrolmentRow = {
  id: string;
  studentId: string;
  studentName: string;
  studentPhone: string;
  batchId: string;
  batchName: string;
  programmeName: string;
  branchId: string;
  branchName: string;
  status: "active" | "completed" | "dropped";
  joinedOn: string;
  discountReason: string;
  baseFeePaise: number;
  discountPaise: number;
  gstPercent: number;
  gstPaise: number;
  totalFeePaise: number;
  feePlanId: string | null;
};

type EnrolmentListOpts = { studentId?: string; batchId?: string; status?: EnrolmentRow["status"]; q?: string };

async function enrolmentRows(db: DB, scope: Scope, opts: EnrolmentListOpts, order: "recent" | "name", cursor: ReturnType<typeof decodeCursor>, limit?: number): Promise<EnrolmentRow[]> {
  const base = db
    .select({ e: enrolments, studentName: students.name, studentPhone: students.phone, batchName: batches.name, programmeName: programmes.name, branchName: branches.name })
    .from(enrolments)
    .innerJoin(students, eq(students.id, enrolments.studentId))
    .innerJoin(batches, eq(batches.id, enrolments.batchId))
    .innerJoin(programmes, eq(programmes.id, batches.programmeId))
    .innerJoin(branches, eq(branches.id, enrolments.branchId))
    .where(
      and(
        branchCond(scope, enrolments.branchId),
        opts.studentId ? eq(enrolments.studentId, opts.studentId) : undefined,
        opts.batchId ? eq(enrolments.batchId, opts.batchId) : undefined,
        opts.status ? eq(enrolments.status, opts.status) : undefined,
        studentSearchCond(opts.q),
        order === "name" ? afterCursor([sql`${students.name}`, sql`${enrolments.id}`], cursor) : undefined,
      ),
    )
    .orderBy(...(order === "name" ? [asc(students.name), asc(enrolments.id)] : [desc(enrolments.createdAt)]));
  const rows = await (limit ? base.limit(limit) : base);
  return rows.map((r) => ({
    id: r.e.id,
    studentId: r.e.studentId,
    studentName: r.studentName,
    studentPhone: r.studentPhone,
    batchId: r.e.batchId,
    batchName: r.batchName,
    programmeName: r.programmeName,
    branchId: r.e.branchId,
    branchName: r.branchName,
    status: r.e.status,
    joinedOn: r.e.joinedOn,
    discountReason: r.e.discountReason,
    baseFeePaise: r.e.baseFeePaise,
    discountPaise: r.e.discountPaise,
    gstPercent: r.e.gstPercent,
    gstPaise: r.e.gstPaise,
    totalFeePaise: r.e.totalFeePaise,
    feePlanId: r.e.feePlanId,
  }));
}

/** All enrolments of one student (a handful), newest first. A whole batch roster is paged with pageEnrolments. */
export async function listEnrolments(db: DB, scope: Scope, opts: { studentId?: string; batchId?: string; status?: EnrolmentRow["status"] } = {}): Promise<EnrolmentRow[]> {
  return enrolmentRows(db, scope, opts, "recent", null);
}

/** One page of a batch roster (or of anyone's enrolments), by student name then enrolment id, with optional name/phone search. */
export async function pageEnrolments(db: DB, scope: Scope, opts: EnrolmentListOpts & { cursor?: string; size?: number } = {}): Promise<Page<EnrolmentRow>> {
  const size = pageSize(opts.size);
  const rows = await enrolmentRows(db, scope, opts, "name", decodeCursor(opts.cursor, 2), size + 1);
  return finishPage(rows, size, (r) => [r.studentName, r.id]);
}

export type EnrolInput = { studentId: string; batchId: string; joinedOn?: string; fee?: FeeAssignment };

/**
 * Enrols a student in a batch of the same branch. The batch row is locked for the duration so two
 * admins cannot both take the last seat.
 */
export async function enrolStudent(db: DB, scope: Scope, input: EnrolInput, ip = "") {
  const student = await getStudent(db, scope, input.studentId);
  if (!student) throw new UserError("Student not found.");
  return db.transaction(async (tx) => {
    const [batch] = await tx
      .select()
      .from(batches)
      .where(and(eq(batches.id, input.batchId), isNull(batches.deletedAt), branchCond(scope, batches.branchId)))
      .for("update");
    if (!batch) throw new UserError("Batch not found.");
    if (!batch.active) throw new UserError("This batch is closed.");
    if (batch.branchId !== student.branchId) throw new UserError("The student belongs to a different branch than this batch.");
    const [existing] = await tx.select().from(enrolments).where(and(eq(enrolments.studentId, student.id), eq(enrolments.batchId, batch.id)));
    if (existing && existing.status === "active") throw new UserError("This student is already enrolled in the batch.");
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(enrolments)
      .where(and(eq(enrolments.batchId, batch.id), eq(enrolments.status, "active")));
    if (n >= batch.capacity) throw new UserError(`The batch is full (${batch.capacity} seats).`);
    const joinedOn = input.joinedOn || todayIST();
    let row;
    if (existing) {
      [row] = await tx.update(enrolments).set({ status: "active", joinedOn, updatedAt: new Date() }).where(eq(enrolments.id, existing.id)).returning();
    } else {
      [row] = await tx.insert(enrolments).values({ studentId: student.id, batchId: batch.id, branchId: batch.branchId, joinedOn }).returning();
    }
    if (input.fee) await applyFeePlanTx(tx as unknown as DB, scope, row.id, input.fee);
    await audit(tx as unknown as DB, { userId: scope.userId, userName: scope.userName, branchId: batch.branchId, action: "enrolment.create", entity: "enrolment", entityId: row.id, details: { batchId: batch.id, studentId: student.id }, ip });
    return row;
  });
}

/** Moving the fee account preserves its primary key, instalments, receipts and refunds.
 * Lock batches in stable order and check the original batch to reject stale forms. */
export async function moveEnrolment(db: DB, scope: Scope, input: {
  id: string; from: string; to: string; restoreJoinedOn?: string;
}, ip = "") {
  if (!can(scope.role, "students.manage")) throw new AuthzError();
  return db.transaction(async tx => {
    const sites = await tx.select().from(batches).where(and(
      inArray(batches.id,[input.from,input.to]), branchCond(scope,batches.branchId), isNull(batches.deletedAt)
    )).orderBy(batches.id).for("update");
    const target = sites.find(b => b.id === input.to);
    if (sites.length !== 2 || !target?.active || sites.some(b=>b.branchId !== target.branchId))
      throw new UserError("Choose a different open batch in the same branch.");
    const [e] = await tx.select().from(enrolments).where(and(eq(enrolments.id,input.id),
      eq(enrolments.branchId,target.branchId),eq(enrolments.batchId,input.from),eq(enrolments.status,"active"))).for("update");
    if (!e) throw new UserError("The original enrolment has changed. Check the student and try again.");
    const [roster] = await tx.select({
      taken:sql<number>`count(*) filter (where status='active')::int`,
      exists:sql<boolean>`bool_or(student_id=${e.studentId})`
    }).from(enrolments).where(eq(enrolments.batchId,target.id));
    if (roster.exists) throw new UserError("An enrolment already exists in the target batch. Review both accounts first.");
    if (roster.taken >= target.capacity) throw new UserError("The target batch is full.");
    const joinedOn = input.restoreJoinedOn ?? todayIST();
    // Preserve only this pupil's membership on saved sheets, including classes marked earlier today.
    await tx.execute(sql`update attendance_sheets set transfer_roster = transfer_roster ||
      jsonb_build_object(${e.studentId}::text,batch_id=${input.from}::uuid)
      where branch_id=${e.branchId} and not (transfer_roster ? ${e.studentId}::text)
      and ((batch_id=${input.from} and sheet_date>=${e.joinedOn}) or
           (batch_id=${input.to} and sheet_date>=${joinedOn}))`);
    const [moved] = await tx.update(enrolments).set({batchId:target.id,joinedOn,updatedAt:new Date()})
      .where(eq(enrolments.id,e.id)).returning();
    await audit(tx as unknown as DB,{userId:scope.userId,userName:scope.userName,branchId:e.branchId,
      action:"enrolment.move",entity:"enrolment",entityId:e.id,details:{studentId:e.studentId,from:e.batchId,to:target.id,joinedOn,previousJoinedOn:e.joinedOn},ip});
    return moved;
  });
}

export async function setEnrolmentStatus(db: DB, scope: Scope, id: string, status: "active" | "completed" | "dropped", ip = "", restoreJoinedOn?: string) {
  const [row] = await db.select().from(enrolments).where(and(eq(enrolments.id, id), branchCond(scope, enrolments.branchId)));
  if (!row) throw new UserError("Enrolment not found.");
  if (status === "active" && row.status !== "active") {
    const [batch] = await db.select().from(batches).where(eq(batches.id, row.batchId));
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(enrolments).where(and(eq(enrolments.batchId, row.batchId), eq(enrolments.status, "active")));
    if (n >= batch.capacity) throw new UserError("The batch is full.");
  }
  const [saved] = await db.update(enrolments).set({ status, joinedOn: restoreJoinedOn, updatedAt: new Date() }).where(eq(enrolments.id, id)).returning();
  await audit(db, { userId: scope.userId, userName: scope.userName, branchId: row.branchId, action: "enrolment.status", entity: "enrolment", entityId: id, details: { status }, ip });
  return saved;
}
