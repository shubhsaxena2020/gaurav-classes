import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, customType, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uuid, uniqueIndex } from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["super_admin", "branch_admin", "teacher", "student", "parent"]);

const ts = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const agentWork = pgTable("agent_work", {
  id: uuid("id").primaryKey().defaultRandom(),
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  userId: uuid("user_id").references(() => users.id),
  kind: text("kind").notNull(),
  ref: text("ref").notNull(),
  data: jsonb("data").notNull(),
  createdAt: ts(),
}, t => [unique().on(t.branchId, t.kind, t.ref), index("agent_work_user_idx").on(t.userId, t.kind, t.createdAt)]);

export const branches = pgTable(
  "branches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    code: text("code").notNull(),
    address: text("address").notNull().default(""),
    phone: text("phone").notNull().default(""),
    receiptPrefix: text("receipt_prefix").notNull().default(""),
    /** UPI address the QR on receipts and the collect screen points at (per branch). */
    upiVpa: text("upi_vpa").notNull().default(""),
    upiName: text("upi_name").notNull().default(""),
    gstin: text("gstin").notNull().default(""),
    active: boolean("active").notNull().default(true),
    createdAt: ts(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("branches_code_uq").on(t.code)],
);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    role: roleEnum("role").notNull(),
    name: text("name").notNull(),
    phone: text("phone").notNull(),
    email: text("email"),
    passwordHash: text("password_hash").notNull(),
    active: boolean("active").notNull().default(true),
    failedLogins: integer("failed_logins").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    sessionVersion: integer("session_version").notNull().default(1),
    locale: text("locale").notNull().default("en"),
    createdAt: ts(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("users_phone_uq").on(t.phone), uniqueIndex("users_email_uq").on(t.email)],
);

/** Which branches a user belongs to / may act in. Super admins have no rows (they see all). */
export const userBranches = pgTable(
  "user_branches",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.branchId] }), index("user_branches_branch_idx").on(t.branchId)],
);

export const userSessions = pgTable("user_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  ip: text("ip").notNull().default(""),
  userAgent: text("user_agent").notNull().default(""),
  createdAt: ts(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id"),
    userName: text("user_name").notNull().default(""),
    /** Branch the event belongs to (null = global). Branch admins only see their own branches' rows. */
    branchId: uuid("branch_id"),
    action: text("action").notNull(),
    entity: text("entity").notNull().default(""),
    entityId: text("entity_id").notNull().default(""),
    details: jsonb("details").notNull().default({}),
    ip: text("ip").notNull().default(""),
    createdAt: ts(),
  },
  (t) => [index("audit_created_idx").on(t.createdAt), index("audit_branch_idx").on(t.branchId)],
);

// ---------------------------------------------------------------------------------------------
// Phase 2: academic structure, students, admissions
// ---------------------------------------------------------------------------------------------
const updated = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const deleted = () => timestamp("deleted_at", { withTimezone: true });

/** Programmes and subjects are a global catalogue (super admin writes, every admin reads). */
export const programmes = pgTable(
  "programmes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    active: boolean("active").notNull().default(true),
    createdAt: ts(),
    updatedAt: updated(),
    deletedAt: deleted(),
  },
  (t) => [uniqueIndex("programmes_name_uq").on(t.name)],
);

export const subjects = pgTable(
  "subjects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    programmeId: uuid("programme_id").notNull().references(() => programmes.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: ts(),
    deletedAt: deleted(),
  },
  (t) => [uniqueIndex("subjects_programme_name_uq").on(t.programmeId, t.name)],
);

export const batches = pgTable(
  "batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    programmeId: uuid("programme_id").notNull().references(() => programmes.id),
    name: text("name").notNull(),
    timing: text("timing").notNull().default(""),
    startDate: date("start_date", { mode: "string" }),
    endDate: date("end_date", { mode: "string" }),
    capacity: integer("capacity").notNull().default(40),
    /** Optional default fee plan, pre-selected when enrolling (phase 3). */
    feePlanId: uuid("fee_plan_id").references(() => feePlans.id),
    active: boolean("active").notNull().default(true),
    createdAt: ts(),
    updatedAt: updated(),
    deletedAt: deleted(),
  },
  (t) => [index("batches_branch_idx").on(t.branchId), uniqueIndex("batches_branch_name_uq").on(t.branchId, t.name), index("batches_name_trgm_idx").using("gin", sql`${t.name} gin_trgm_ops`)],
);

export const batchTeachers = pgTable(
  "batch_teachers",
  {
    batchId: uuid("batch_id").notNull().references(() => batches.id, { onDelete: "cascade" }),
    teacherId: uuid("teacher_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.batchId, t.teacherId] })],
);

/** A learner. `userId` is only set once the student gets a portal login. */
export const students = pgTable(
  "students",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    name: text("name").notNull(),
    phone: text("phone").notNull(),
    guardianName: text("guardian_name").notNull().default(""),
    guardianPhone: text("guardian_phone").notNull().default(""),
    className: text("class_name").notNull().default(""),
    school: text("school").notNull().default(""),
    userId: uuid("user_id").references(() => users.id),
    active: boolean("active").notNull().default(true),
    createdAt: ts(),
    updatedAt: updated(),
    deletedAt: deleted(),
  },
  (t) => [
    index("students_branch_idx").on(t.branchId),
    index("students_phone_idx").on(t.phone),
    // Phase A (scale): keyset order for the students list, and trigram indexes so "%text%" search does not scan the table.
    index("students_branch_name_idx").on(t.branchId, t.name, t.id).where(sql`${t.deletedAt} is null`),
    index("students_name_idx").on(t.name, t.id).where(sql`${t.deletedAt} is null`),
    // R4a: the staff list is newest first (default) or A-Z ignoring case; both keyset orders are served by these two partial indexes.
    index("students_created_idx").on(sql`${t.createdAt} desc`, sql`${t.id} desc`).where(sql`${t.deletedAt} is null`),
    index("students_lname_idx").on(sql`lower(${t.name})`, t.id).where(sql`${t.deletedAt} is null`),
    index("students_name_trgm_idx").using("gin", sql`${t.name} gin_trgm_ops`),
    index("students_phone_trgm_idx").using("gin", sql`${t.phone} gin_trgm_ops`),
    index("students_guardian_phone_trgm_idx").using("gin", sql`${t.guardianPhone} gin_trgm_ops`),
  ],
);

export const enrolmentStatusEnum = pgEnum("enrolment_status", ["active", "completed", "dropped"]);

export const enrolments = pgTable(
  "enrolments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    studentId: uuid("student_id").notNull().references(() => students.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    /** Denormalised from the batch so every scoped query can filter on one column. */
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    status: enrolmentStatusEnum("status").notNull().default("active"),
    joinedOn: date("joined_on", { mode: "string" }).notNull(),
    discountReason: text("discount_reason").notNull().default(""),
    // Phase 3 fee snapshot (all amounts in paise).
    feePlanId: uuid("fee_plan_id").references(() => feePlans.id),
    baseFeePaise: integer("base_fee_paise").notNull().default(0),
    discountPaise: integer("discount_paise").notNull().default(0),
    gstPercent: integer("gst_percent").notNull().default(0),
    gstPaise: integer("gst_paise").notNull().default(0),
    totalFeePaise: integer("total_fee_paise").notNull().default(0),
    createdAt: ts(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("enrolments_student_batch_uq").on(t.studentId, t.batchId), index("enrolments_branch_idx").on(t.branchId), index("enrolments_batch_idx").on(t.batchId), index("enrolments_batch_status_idx").on(t.batchId, t.status), index("enrolments_branch_status_idx").on(t.branchId, t.status)],
);

export const requestStatusEnum = pgEnum("request_status", ["pending", "approved", "rejected"]);

/** Public "request admission" form submissions. They create nothing until an admin approves. */
export const registrationRequests = pgTable(
  "registration_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").references(() => batches.id),
    name: text("name").notNull(),
    phone: text("phone").notNull(),
    guardianName: text("guardian_name").notNull().default(""),
    guardianPhone: text("guardian_phone").notNull().default(""),
    className: text("class_name").notNull().default(""),
    school: text("school").notNull().default(""),
    message: text("message").notNull().default(""),
    source: text("source"),
    status: requestStatusEnum("status").notNull().default("pending"),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectReason: text("reject_reason").notNull().default(""),
    studentId: uuid("student_id"),
    createdAt: ts(),
  },
  (t) => [index("requests_branch_status_idx").on(t.branchId, t.status)],
);

// ---------------------------------------------------------------------------------------------
// Phase 3: fees, payments, receipts, refunds, daily cash close. Amounts are integer paise.
// ---------------------------------------------------------------------------------------------
export const paymentModeEnum = pgEnum("payment_mode", ["cash", "upi", "bank", "cheque"]);

export const expenses = pgTable("expenses", {
  id: uuid("id").primaryKey().defaultRandom(),
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  recordedBy: uuid("recorded_by").notNull().references(() => users.id),
  spentOn: date("spent_on").notNull(),
  purpose: text("purpose").notNull(),
  amountPaise: integer("amount_paise").notNull(),
  createdAt: ts(),
});

export const offlineMarks = pgTable("offline_marks", {
  id: uuid("id").primaryKey().defaultRandom(),
  batchId: uuid("batch_id").notNull().references(() => batches.id),
  studentId: uuid("student_id").notNull().references(() => students.id),
  recordedBy: uuid("recorded_by").notNull().references(() => users.id),
  takenOn: date("taken_on").notNull(),
  test: text("test").notNull(),
  score: integer("score").notNull(),
  maximum: integer("maximum").notNull(),
  createdAt: ts(),
}, t => [unique().on(t.batchId, t.studentId, t.takenOn, t.test)]);

export const feePlans = pgTable(
  "fee_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    name: text("name").notNull(),
    totalPaise: integer("total_paise").notNull(),
    /** GST percent charged on top of the fee. 0 = off (the default). */
    gstPercent: integer("gst_percent").notNull().default(0),
    instalments: integer("instalments").notNull().default(1),
    firstDueDays: integer("first_due_days").notNull().default(0),
    gapDays: integer("gap_days").notNull().default(30),
    active: boolean("active").notNull().default(true),
    createdAt: ts(),
    updatedAt: updated(),
    deletedAt: deleted(),
  },
  (t) => [index("fee_plans_branch_idx").on(t.branchId)],
);

export const feeInstalments = pgTable(
  "fee_instalments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    enrolmentId: uuid("enrolment_id").notNull().references(() => enrolments.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    seq: integer("seq").notNull(),
    dueOn: date("due_on", { mode: "string" }).notNull(),
    amountPaise: integer("amount_paise").notNull(),
  },
  (t) => [uniqueIndex("fee_instalments_enrolment_seq_uq").on(t.enrolmentId, t.seq), index("fee_instalments_branch_due_idx").on(t.branchId, t.dueOn)],
);

/** Per-branch gap-free counters (receipt numbers). The upsert row-lock serialises concurrent writers. */
export const branchCounters = pgTable(
  "branch_counters",
  {
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    kind: text("kind").notNull(),
    value: integer("value").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.kind] })],
);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    enrolmentId: uuid("enrolment_id").notNull().references(() => enrolments.id),
    studentId: uuid("student_id").notNull().references(() => students.id),
    amountPaise: integer("amount_paise").notNull(),
    mode: paymentModeEnum("mode").notNull(),
    /** UPI UTR, cheque number or bank reference. */
    reference: text("reference").notNull().default(""),
    receivedOn: date("received_on", { mode: "string" }).notNull(),
    receiptNo: integer("receipt_no").notNull(),
    note: text("note").notNull().default(""),
    receivedBy: uuid("received_by"),
    receivedByName: text("received_by_name").notNull().default(""),
    /** Per-form token: the same form submitted twice (Back button, double tap) records one payment. Null for older rows. */
    idempotencyKey: text("idempotency_key"),
    /**
     * R9: the receipt identity exactly as it was first issued (issuing branch, prefix, number, printed label). Never changes: a later prefix edit or the R7
     * merge renumbering moves receipt_no and the live label, not this. Empty only on a row inserted by something that bypasses the trigger (none do).
     */
    issuedBranchId: uuid("issued_branch_id"),
    issuedPrefix: text("issued_prefix").notNull().default(""),
    issuedNo: integer("issued_no"),
    issuedLabel: text("issued_label").notNull().default(""),
    /** R9: the enrolment fee and what was still due right after this receipt, as they stood when it was issued (null on rows from before R9). */
    issuedFeePaise: integer("issued_fee_paise"),
    issuedBalancePaise: integer("issued_balance_paise"),
    createdAt: ts(),
  },
  (t) => [
    index("payments_issued_label_idx").on(t.issuedLabel).where(sql`${t.issuedLabel} <> ''`),
    uniqueIndex("payments_idempotency_uq").on(t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
    index("payments_student_date_idx").on(t.studentId, t.receivedOn, t.receiptNo),
    index("payments_date_receipt_idx").on(t.receivedOn, t.receiptNo, t.id),
    index("payments_branch_date_receipt_idx").on(t.branchId, t.receivedOn, t.receiptNo, t.id),
    uniqueIndex("payments_branch_receipt_uq").on(t.branchId, t.receiptNo),
    index("payments_enrolment_idx").on(t.enrolmentId),
    index("payments_branch_date_idx").on(t.branchId, t.receivedOn),
  ],
);

export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    paymentId: uuid("payment_id").notNull().references(() => payments.id),
    enrolmentId: uuid("enrolment_id").notNull().references(() => enrolments.id),
    amountPaise: integer("amount_paise").notNull(),
    mode: paymentModeEnum("mode").notNull(),
    reason: text("reason").notNull(),
    refundedOn: date("refunded_on", { mode: "string" }).notNull(),
    refundedBy: uuid("refunded_by"),
    refundedByName: text("refunded_by_name").notNull().default(""),
    /** R9: one token per rendered refund form; the same form sent again returns this refund instead of recording another. */
    idempotencyKey: text("idempotency_key"),
    createdAt: ts(),
  },
  (t) => [uniqueIndex("refunds_idempotency_uq").on(t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`), index("refunds_payment_idx").on(t.paymentId), index("refunds_enrolment_idx").on(t.enrolmentId), index("refunds_date_idx").on(t.refundedOn), index("refunds_branch_date_idx").on(t.branchId, t.refundedOn)],
);

export const cashCloses = pgTable(
  "cash_closes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    closeDate: date("close_date", { mode: "string" }).notNull(),
    expectedPaise: integer("expected_paise").notNull(),
    countedPaise: integer("counted_paise").notNull(),
    note: text("note").notNull().default(""),
    closedBy: uuid("closed_by"),
    closedByName: text("closed_by_name").notNull().default(""),
    /** R9: centre = the whole centre's day; legacy_branch / legacy_merged = closed before the R7 merge for one former branch / the sum of two. They still lock the day. */
    coverage: text("coverage").notNull().default("centre"),
    coverageBranchId: uuid("coverage_branch_id"),
    createdAt: ts(),
  },
  (t) => [uniqueIndex("cash_closes_branch_date_uq").on(t.branchId, t.closeDate)],
);

// ---------------------------------------------------------------------------------------------
// Phase 4: attendance and timetable. Every row carries branch_id so scoped queries filter on one column.
// ---------------------------------------------------------------------------------------------
export const attendanceStatusEnum = pgEnum("attendance_status", ["present", "absent", "late"]);

/** One marked class: a batch on a date. The (batch, date) pair is unique, so re-marking replaces the earlier sheet. */
export const attendanceSessions = pgTable(
  "attendance_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    sessionDate: date("session_date", { mode: "string" }).notNull(),
    markedBy: uuid("marked_by"),
    markedByName: text("marked_by_name").notNull().default(""),
    createdAt: ts(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("attendance_sessions_batch_date_uq").on(t.batchId, t.sessionDate), index("attendance_sessions_branch_date_idx").on(t.branchId, t.sessionDate)],
);

export const attendanceMarks = pgTable(
  "attendance_marks",
  {
    sessionId: uuid("session_id").notNull().references(() => attendanceSessions.id, { onDelete: "cascade" }),
    studentId: uuid("student_id").notNull().references(() => students.id),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    status: attendanceStatusEnum("status").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.studentId] }), index("attendance_marks_student_idx").on(t.studentId), index("attendance_marks_branch_idx").on(t.branchId)],
);

/** Weekly recurring class. weekday 1 = Monday ... 7 = Sunday; times are minutes after midnight. */
export const timetableSlots = pgTable(
  "timetable_slots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    weekday: integer("weekday").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }),
    startMin: integer("start_min").notNull(),
    endMin: integer("end_min").notNull(),
    room: text("room").notNull().default(""),
    teacherId: uuid("teacher_id").references(() => users.id),
    subject: text("subject").notNull().default(""),
    createdAt: ts(),
    deletedAt: deleted(),
  },
  (t) => [index("timetable_slots_branch_idx").on(t.branchId), index("timetable_slots_batch_idx").on(t.batchId), index("timetable_slots_teacher_idx").on(t.teacherId, t.weekday)],
);

// ---------------------------------------------------------------------------------------------
// Phase 5: content library. A student sees an item only through an active enrolment in its batch.
// ---------------------------------------------------------------------------------------------
export const contentTypeEnum = pgEnum("content_type", ["video", "notes", "dpp", "link"]);
export const contentStatusEnum = pgEnum("content_status", ["draft", "published"]);
export const accessKindEnum = pgEnum("access_kind", ["view", "download"]);

export const chapters = pgTable(
  "chapters",
  {
    subject: text("subject").notNull().default(""),
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    title: text("title").notNull(),
    ord: integer("ord").notNull().default(0),
    createdAt: ts(),
    deletedAt: deleted(),
  },
  (t) => [index("chapters_batch_idx").on(t.batchId), index("chapters_branch_idx").on(t.branchId)],
);

export const contentItems = pgTable(
  "content_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    chapterId: uuid("chapter_id").notNull().references(() => chapters.id),
    type: contentTypeEnum("type").notNull(),
    title: text("title").notNull(),
    lang: text("lang").notNull().default("en"),
    /** Draft items are staff-only. Published items with a future publish_at are "scheduled" and still hidden from students. */
    status: contentStatusEnum("status").notNull().default("draft"),
    publishAt: timestamp("publish_at", { withTimezone: true }),
    /** youtube (storage_ref = video id) | r2 (object key) | demo (key in the demo file store) | link (storage_ref = https url) */
    storageKind: text("storage_kind").notNull(),
    storageRef: text("storage_ref").notNull(),
    sizeBytes: integer("size_bytes").notNull().default(0),
    allowDownload: boolean("allow_download").notNull().default(false),
    ord: integer("ord").notNull().default(0),
    createdBy: uuid("created_by"),
    createdAt: ts(),
    updatedAt: updated(),
    deletedAt: deleted(),
  },
  (t) => [index("content_items_batch_idx").on(t.batchId, t.status), index("content_items_chapter_idx").on(t.chapterId), index("content_items_branch_idx").on(t.branchId)],
);

export const contentProgress = pgTable(
  "content_progress",
  {
    studentId: uuid("student_id").notNull().references(() => students.id),
    itemId: uuid("item_id").notNull().references(() => contentItems.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    seconds: integer("seconds").notNull().default(0),
    completed: boolean("completed").notNull().default(false),
    updatedAt: updated(),
  },
  (t) => [primaryKey({ columns: [t.studentId, t.itemId] }), index("content_progress_branch_idx").on(t.branchId)],
);

/** Who opened or downloaded what. Holds ids only (no names, no raw IP). */
export const contentAccessLog = pgTable(
  "content_access_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    itemId: uuid("item_id").notNull().references(() => contentItems.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    kind: accessKindEnum("kind").notNull(),
    ipHash: text("ip_hash").notNull().default(""),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("content_access_item_idx").on(t.itemId, t.at), index("content_access_branch_idx").on(t.branchId)],
);

// ---------------------------------------------------------------------------------------------
// Phase 6: question bank, tests, attempts. Marks are stored in hundredths (4 marks = 400) so
// fractional negative marking such as 0.25 or 1/3 rounded to 0.33 stays exact integer maths.
// Phase 7: parent links.
// ---------------------------------------------------------------------------------------------
export const questionTypeEnum = pgEnum("question_type", ["mcq_single", "mcq_multi", "numeric"]);
export const difficultyEnum = pgEnum("difficulty", ["easy", "medium", "hard"]);
export const testStatusEnum = pgEnum("test_status", ["draft", "published"]);

/** Question bank, per branch, filed under a subject and a free-text chapter. `answer`: {options:[i,...]} or {value,tolerance}. */
export const questions = pgTable(
  "questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    subjectId: uuid("subject_id").notNull().references(() => subjects.id),
    chapter: text("chapter").notNull().default(""),
    type: questionTypeEnum("type").notNull(),
    body: text("body").notNull(),
    options: jsonb("options").notNull().default([]),
    answer: jsonb("answer").notNull(),
    explanation: text("explanation").notNull().default(""),
    difficulty: difficultyEnum("difficulty").notNull().default("medium"),
    createdBy: uuid("created_by"),
    createdAt: ts(),
    updatedAt: updated(),
    deletedAt: deleted(),
  },
  (t) => [index("questions_branch_subject_idx").on(t.branchId, t.subjectId)],
);

export const tests = pgTable(
  "tests",
  {
    rehearsalOf: uuid("rehearsal_of"),
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    title: text("title").notNull(),
    status: testStatusEnum("status").notNull().default("draft"),
    /** Attempts may start inside [starts_at, ends_at). Each attempt also has its own duration. */
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    durationMin: integer("duration_min").notNull(),
    /** Answers, scores and ranks stay hidden from students until this is set (only after the window closes). */
    resultsPublishedAt: timestamp("results_published_at", { withTimezone: true }),
    createdBy: uuid("created_by"),
    createdAt: ts(),
    updatedAt: updated(),
    deletedAt: deleted(),
  },
  (t) => [index("tests_batch_idx").on(t.batchId), index("tests_branch_idx").on(t.branchId)],
);

/** A question as it was when added to a test: a snapshot, so later bank edits never change an existing test or its scores. */
export const testQuestions = pgTable(
  "test_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    testId: uuid("test_id").notNull().references(() => tests.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    ord: integer("ord").notNull(),
    questionId: uuid("question_id"),
    subjectName: text("subject_name").notNull().default(""),
    chapter: text("chapter").notNull().default(""),
    type: questionTypeEnum("type").notNull(),
    body: text("body").notNull(),
    options: jsonb("options").notNull().default([]),
    answer: jsonb("answer").notNull(),
    explanation: text("explanation").notNull().default(""),
    marks: integer("marks").notNull(),
    negative: integer("negative").notNull().default(0),
    /** R9: the AI generator's check doubted this question, so this snapshot needs a person's approval before the test is published. */
    aiFlagged: boolean("ai_flagged").notNull().default(false),
    /** R9: digest of the exact content (type, body, options, answer, explanation) a person approved. Any later change makes it stale. */
    reviewedDigest: text("reviewed_digest"),
  },
  (t) => [index("test_questions_test_idx").on(t.testId, t.ord), index("test_questions_branch_idx").on(t.branchId)],
);

export const attempts = pgTable(
  "attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    testId: uuid("test_id").notNull().references(() => tests.id, { onDelete: "cascade" }),
    studentId: uuid("student_id").notNull().references(() => students.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    /** min(started_at + duration, test window end). Enforced by the server on every save and submit. */
    deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    autoSubmitted: boolean("auto_submitted").notNull().default(false),
    elapsedMs: jsonb("elapsed_ms").$type<Record<string, number>>().notNull().default({}),
    scoreHundredths: integer("score_hundredths"),
    correct: integer("correct"),
    wrong: integer("wrong"),
    skipped: integer("skipped"),
  },
  // One attempt per student per test: a submitted attempt can never be reopened or restarted.
  (t) => [uniqueIndex("attempts_test_student_uq").on(t.testId, t.studentId), index("attempts_branch_idx").on(t.branchId), index("attempts_student_idx").on(t.studentId)],
);

// A practice run belongs to one official attempt. Only official attempts feed ranks and reports.
export const practiceRuns = pgTable("practice_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  attemptId: uuid("attempt_id").notNull().references(() => attempts.id, { onDelete: "cascade" }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  deadlineAt: timestamp("deadline_at", { withTimezone: true }).notNull(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  questionIds: jsonb("question_ids").$type<string[]>(),
  responses: jsonb("responses").$type<Record<string, unknown>>().notNull().default({}),
  elapsedMs: jsonb("elapsed_ms").$type<Record<string, number>>().notNull().default({}),
}, t => [
  index("practice_history_idx").on(t.attemptId, t.startedAt),
  uniqueIndex("practice_open_uq").on(t.attemptId).where(sql`${t.submittedAt} is null`),
]);

export const boardReviews = pgTable("board_reviews", {
  batchId: uuid("batch_id").primaryKey().references(() => batches.id, { onDelete: "cascade" }),
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  testQuestionId: uuid("test_question_id").notNull().references(() => testQuestions.id, { onDelete: "cascade" }),
});

export const attemptAnswers = pgTable(
  "attempt_answers",
  {
    attemptId: uuid("attempt_id").notNull().references(() => attempts.id, { onDelete: "cascade" }),
    testQuestionId: uuid("test_question_id").notNull().references(() => testQuestions.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    /** {options:[i,...]} for multiple choice, {value:"3.5"} for numeric. */
    response: jsonb("response").notNull(),
    updatedAt: updated(),
  },
  (t) => [primaryKey({ columns: [t.attemptId, t.testQuestionId] }), index("attempt_answers_branch_idx").on(t.branchId)],
);

/** Which students a parent login may see. The branch is the student's, so scoped queries filter on one column. */
export const parentLinks = pgTable(
  "parent_links",
  {
    parentUserId: uuid("parent_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    studentId: uuid("student_id").notNull().references(() => students.id),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    createdAt: ts(),
  },
  (t) => [primaryKey({ columns: [t.parentUserId, t.studentId] }), index("parent_links_student_idx").on(t.studentId), index("parent_links_branch_idx").on(t.branchId)],
);

// ---------------------------------------------------------------------------------------------
// Phase 8: announcements, student notes. Phase 9: AI switches, call log, generated question drafts.
// ---------------------------------------------------------------------------------------------
export const noteStatusEnum = pgEnum("note_status", ["private", "pending", "shared", "rejected"]);
export const draftStatusEnum = pgEnum("draft_status", ["draft", "approved", "rejected"]);

export const announcementCategoryEnum = pgEnum("announcement_category", ["general", "exam", "fee", "holiday", "event"]);

/**
 * Scope is derived: batch_id set = one batch; else branch_id set = one branch; both null = all branches (super admin only).
 * A batch announcement always carries its batch's branch so every scoped query can filter on one column.
 */
export const announcements = pgTable(
  "announcements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").references(() => branches.id),
    batchId: uuid("batch_id").references(() => batches.id),
    title: text("title").notNull(),
    body: text("body").notNull(),
    pinned: boolean("pinned").notNull().default(false),
    /** Phase J: what kind of notice this is (a filter and a badge). */
    category: announcementCategoryEnum("category").notNull().default("general"),
    /** Phase J: a course (programme) target. Set with no batch = every active student of that programme (in branch_id when set, else every branch). */
    programmeId: uuid("programme_id").references(() => programmes.id),
    /** Phase J: which logins it is for. A notice for parents only does not reach the student's own login, and the other way round. */
    forStudents: boolean("for_students").notNull().default(true),
    forParents: boolean("for_parents").notNull().default(true),
    forTeachers: boolean("for_teachers").notNull().default(true),
    /** Phase J: after this moment the notice drops off every list. Null = never. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /**
     * R9: a branch notice written before the R7 merge keeps the audience it was sent to. Families see it only if they hold a notification row for it
     * (those rows are the original recipients); with none it is staff only until an admin republishes it. frozen_branch_id = the branch it was posted to.
     */
    audienceFrozen: boolean("audience_frozen").notNull().default(false),
    frozenBranchId: uuid("frozen_branch_id"),
    createdBy: uuid("created_by"),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: ts(),
    deletedAt: deleted(),
  },
  (t) => [index("announcements_branch_idx").on(t.branchId), index("announcements_batch_idx").on(t.batchId), index("announcements_programme_idx").on(t.programmeId).where(sql`${t.programmeId} is not null`)],
);

/** A student's own note. Private to its owner until the teacher approves it for the batch. */
export const studentNotes = pgTable(
  "student_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    studentId: uuid("student_id").notNull().references(() => students.id),
    title: text("title").notNull(),
    /** pdf | png | jpg, decided from the file's own bytes, never from its name. */
    fileType: text("file_type").notNull(),
    storageKind: text("storage_kind").notNull(),
    storageRef: text("storage_ref").notNull(),
    sizeBytes: integer("size_bytes").notNull().default(0),
    status: noteStatusEnum("status").notNull().default("private"),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: ts(),
    deletedAt: deleted(),
  },
  (t) => [index("student_notes_student_idx").on(t.studentId), index("student_notes_batch_idx").on(t.batchId, t.status), index("student_notes_branch_idx").on(t.branchId)],
);

/** Per-branch AI switches. No row = off. */
export const aiSwitches = pgTable(
  "ai_switches",
  {
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    feature: text("feature").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    updatedBy: uuid("updated_by"),
    updatedAt: updated(),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.feature] })],
);

/** Every AI request. `prompt` is the pseudonymised text that was actually sent (no names, phones or emails). */
export const aiCalls = pgTable(
  "ai_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    userId: uuid("user_id"),
    feature: text("feature").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull().default(""),
    status: text("status").notNull(),
    prompt: text("prompt").notNull().default(""),
    promptChars: integer("prompt_chars").notNull().default(0),
    responseChars: integer("response_chars").notNull().default(0),
    latencyMs: integer("latency_ms").notNull().default(0),
    error: text("error").notNull().default(""),
    createdAt: ts(),
  },
  (t) => [index("ai_calls_branch_idx").on(t.branchId, t.createdAt), index("ai_calls_user_idx").on(t.userId, t.createdAt)],
);

/** Questions written by the AI. They only reach the question bank when a teacher approves them. */
export const aiQuestionDrafts = pgTable(
  "ai_question_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    subjectId: uuid("subject_id").notNull().references(() => subjects.id),
    chapter: text("chapter").notNull().default(""),
    type: questionTypeEnum("type").notNull(),
    body: text("body").notNull(),
    options: jsonb("options").notNull().default([]),
    answer: jsonb("answer").notNull(),
    explanation: text("explanation").notNull().default(""),
    difficulty: difficultyEnum("difficulty").notNull().default("medium"),
    status: draftStatusEnum("status").notNull().default("draft"),
    aiCallId: uuid("ai_call_id").references(() => aiCalls.id),
    createdBy: uuid("created_by"),
    reviewedBy: uuid("reviewed_by"),
    questionId: uuid("question_id").references(() => questions.id),
    createdAt: ts(),
    updatedAt: updated(),
  },
  (t) => [index("ai_question_drafts_branch_idx").on(t.branchId, t.status), index("ai_question_drafts_batch_idx").on(t.batchId)],
);

// ---------------------------------------------------------------------------------------------
// Phase B: occurrences + exceptions. timetable_slots stays the weekly template and is never edited for a one-off change.
// An occurrence is one class on one date; the student view, attendance and (later) notifications read occurrences.
// ---------------------------------------------------------------------------------------------
export const occurrenceStatusEnum = pgEnum("occurrence_status", ["scheduled", "cancelled", "rescheduled", "extra", "completed"]);
export const occurrenceSourceEnum = pgEnum("occurrence_source", ["template", "exception"]);
export const exceptionKindEnum = pgEnum("exception_kind", ["cancel", "reschedule", "extra", "substitute", "room_change"]);
export const exceptionStatusEnum = pgEnum("exception_status", ["published", "reverted"]);

export const timetableOccurrences = pgTable(
  "timetable_occurrences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The weekly slot this came from; null for extra classes and for the new half of a reschedule. */
    slotId: uuid("slot_id").references(() => timetableSlots.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    date: date("date", { mode: "string" }).notNull(),
    startMin: integer("start_min").notNull(),
    endMin: integer("end_min").notNull(),
    room: text("room").notNull().default(""),
    teacherId: uuid("teacher_id").references(() => users.id),
    subject: text("subject").notNull().default(""),
    /** cancelled = called off; rescheduled = moved away (see movedToId on the exception); extra = added one-off; completed = attendance was saved. */
    status: occurrenceStatusEnum("status").notNull().default("scheduled"),
    source: occurrenceSourceEnum("source").notNull().default("template"),
    /** The exception that created this occurrence or last changed it. */
    exceptionId: uuid("exception_id"),
    /** For the new half of a reschedule: the occurrence it moved from. */
    movedFromId: uuid("moved_from_id"),
    /** Bumped by every change, so a stale message or a revert can tell it is out of date. */
    version: integer("version").notNull().default(1),
    /** Phase D: false for an extra class the owner chose to keep out of the attendance percentage (its sheet is still kept). */
    countsForAttendance: boolean("counts_for_attendance").notNull().default(true),
    createdAt: ts(),
    updatedAt: updated(),
  },
  (t) => [
    uniqueIndex("occurrences_slot_date_uq").on(t.slotId, t.date).where(sql`${t.slotId} is not null`),
    index("occurrences_date_status_idx").on(t.date, t.status),
    index("occurrences_batch_date_idx").on(t.batchId, t.date),
    index("occurrences_teacher_date_idx").on(t.teacherId, t.date),
    index("occurrences_branch_date_idx").on(t.branchId, t.date),
  ],
);

export const timetableExceptions = pgTable(
  "timetable_exceptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    kind: exceptionKindEnum("kind").notNull(),
    status: exceptionStatusEnum("status").notNull().default("published"),
    /** The occurrence that was changed (for an extra class, the new occurrence). */
    occurrenceId: uuid("occurrence_id").notNull(),
    /** The occurrence that was created (reschedule, extra). */
    resultOccurrenceId: uuid("result_occurrence_id"),
    reasonCode: text("reason_code").notNull().default(""),
    note: text("note").notNull().default(""),
    /** The target as it was before the change: used to revert and for the audit trail. */
    before: jsonb("before").notNull().default({}),
    newDate: date("new_date", { mode: "string" }),
    newStartMin: integer("new_start_min"),
    newEndMin: integer("new_end_min"),
    newRoom: text("new_room"),
    newTeacherId: uuid("new_teacher_id"),
    /** Versions right after this change; a revert is only allowed while the occurrences are still at these versions. */
    targetVersion: integer("target_version").notNull().default(1),
    resultVersion: integer("result_version"),
    createdBy: uuid("created_by"),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: ts(),
    revertedBy: uuid("reverted_by"),
    revertedByName: text("reverted_by_name").notNull().default(""),
    revertedAt: timestamp("reverted_at", { withTimezone: true }),
    /** Phase C: set when this exception is one of many created by a closure or a bulk change; undoing the group undoes all of them. */
    closureId: uuid("closure_id"),
    bulkId: uuid("bulk_id"),
  },
  (t) => [
    index("exceptions_branch_created_idx").on(t.branchId, t.createdAt),
    index("exceptions_occurrence_idx").on(t.occurrenceId),
    index("exceptions_closure_idx").on(t.closureId).where(sql`${t.closureId} is not null`),
    index("exceptions_bulk_idx").on(t.bulkId).where(sql`${t.bulkId} is not null`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Phase C: closures (holiday calendar) and bulk changes. Both act through the phase B exception machinery: one exception per affected class,
// grouped by closure_id / bulk_id so the whole group is undone in one step.
// ---------------------------------------------------------------------------------------------
export const closureKindEnum = pgEnum("closure_kind", ["holiday", "exam", "weather", "event"]);
export const bulkKindEnum = pgEnum("bulk_kind", ["shift", "teacher_swap"]);

/** A day or range of days with no classes. branch_id null = every branch. Classes generated later inside the range are born cancelled. */
export const closures = pgTable(
  "closures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").references(() => branches.id),
    dateFrom: date("date_from", { mode: "string" }).notNull(),
    dateTo: date("date_to", { mode: "string" }).notNull(),
    title: text("title").notNull(),
    kind: closureKindEnum("kind").notNull().default("holiday"),
    note: text("note").notNull().default(""),
    status: exceptionStatusEnum("status").notNull().default("published"),
    createdBy: uuid("created_by"),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: ts(),
    revertedBy: uuid("reverted_by"),
    revertedByName: text("reverted_by_name").notNull().default(""),
    revertedAt: timestamp("reverted_at", { withTimezone: true }),
  },
  (t) => [index("closures_dates_idx").on(t.dateFrom, t.dateTo).where(sql`${t.status} = 'published'`), index("closures_branch_created_idx").on(t.branchId, t.createdAt)],
);

/** One bulk shift or teacher swap in one branch: the parameters, what it did, and who undid it. */
export const bulkChanges = pgTable(
  "bulk_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    kind: bulkKindEnum("kind").notNull(),
    status: exceptionStatusEnum("status").notNull().default("published"),
    params: jsonb("params").notNull().default({}),
    summary: text("summary").notNull().default(""),
    classCount: integer("class_count").notNull().default(0),
    skippedCount: integer("skipped_count").notNull().default(0),
    reasonCode: text("reason_code").notNull().default(""),
    note: text("note").notNull().default(""),
    createdBy: uuid("created_by"),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: ts(),
    revertedBy: uuid("reverted_by"),
    revertedByName: text("reverted_by_name").notNull().default(""),
    revertedAt: timestamp("reverted_at", { withTimezone: true }),
  },
  (t) => [index("bulk_changes_branch_created_idx").on(t.branchId, t.createdAt)],
);

// ---------------------------------------------------------------------------------------------
// Phase D: session-level attendance. attendance_sessions / attendance_marks above are the old per-batch-and-day tables: they stay readable
// (the migration copies them forward) but nothing writes to them any more.
// ---------------------------------------------------------------------------------------------
/** Present is never stored: a student with no row on a sheet was present. */
export const attendanceCodeEnum = pgEnum("attendance_code", ["absent", "late", "leave", "medical"]);

/** One marked class. Attached to a timetable occurrence; a batch with no class on that date gets an unscheduled sheet (occurrence_id null). */
export const attendanceSheets = pgTable(
  "attendance_sheets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    occurrenceId: uuid("occurrence_id").references(() => timetableOccurrences.id),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    sheetDate: date("sheet_date", { mode: "string" }).notNull(),
    /** Copied from the occurrence when the sheet is saved: false keeps the class out of the percentage and the summary. */
    counts: boolean("counts").notNull().default(true),
    /** How many students were on the roster when the sheet was saved (the absentees are the only per-student rows). */
    purchaseIds: jsonb("purchase_ids").$type<string[]>().notNull().default([]),
    transferRoster: jsonb("transfer_roster").$type<Record<string,boolean>>().notNull().default({}),
    rosterSize: integer("roster_size").notNull().default(0),
    markedBy: uuid("marked_by"),
    markedByName: text("marked_by_name").notNull().default(""),
    createdAt: ts(),
    updatedAt: updated(),
  },
  (t) => [
    uniqueIndex("attendance_sheets_occurrence_uq").on(t.occurrenceId).where(sql`${t.occurrenceId} is not null`),
    uniqueIndex("attendance_sheets_unscheduled_uq").on(t.batchId, t.sheetDate).where(sql`${t.occurrenceId} is null`),
    index("attendance_sheets_counted_date_idx").on(t.sheetDate, t.batchId).where(sql`${t.counts}`),
    index("attendance_sheets_batch_date_idx").on(t.batchId, t.sheetDate),
    index("attendance_sheets_branch_date_idx").on(t.branchId, t.sheetDate),
    // Phase J: the 48-hour feedback window looks at a batch's recently saved sheets.
    index("attendance_sheets_batch_created_idx").on(t.batchId, t.createdAt),
  ],
);

/** Exceptions only: one row per student who was not simply present. The row count of a sheet tracks absentees, not the roster. */
export const attendanceExceptions = pgTable(
  "attendance_exceptions",
  {
    sheetId: uuid("sheet_id").notNull().references(() => attendanceSheets.id, { onDelete: "cascade" }),
    studentId: uuid("student_id").notNull().references(() => students.id),
    code: attendanceCodeEnum("code").notNull(),
  },
  (t) => [primaryKey({ columns: [t.sheetId, t.studentId] }), index("attendance_exceptions_student_idx").on(t.studentId)],
);

/** Monthly summary per batch and student, rebuilt for that batch and month inside the transaction that saves a sheet. `month` is YYYY-MM. */
export const attendanceMonthly = pgTable(
  "attendance_monthly",
  {
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    studentId: uuid("student_id").notNull().references(() => students.id),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    month: text("month").notNull(),
    /** Countable classes this student was on the roster for (the denominator before any rule). */
    classes: integer("classes").notNull().default(0),
    present: integer("present").notNull().default(0),
    late: integer("late").notNull().default(0),
    absent: integer("absent").notNull().default(0),
    leave: integer("leave").notNull().default(0),
    medical: integer("medical").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.batchId, t.studentId, t.month] }), index("attendance_monthly_student_idx").on(t.studentId, t.month), index("attendance_monthly_branch_idx").on(t.branchId, t.month)],
);

// ---------------------------------------------------------------------------------------------
// Phase E: notification centre. One event per published change (or announcement); one recipient row per student, linked parent and teacher,
// inserted set-based in the same transaction as the change. In-app inbox, unread counts and the staff WhatsApp "not yet informed" list read these.
// ---------------------------------------------------------------------------------------------
export const notificationKindEnum = pgEnum("notification_kind", ["class_cancelled", "class_moved", "class_extra", "class_substitute", "class_room", "class_restored", "announcement", "request_new", "request_decided", "homework_reminder", "class_started", "class_planned"]);
export const notificationRoleEnum = pgEnum("notification_role", ["student", "parent", "teacher", "admin"]);

export const notificationEvents = pgTable(
  "notification_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: notificationKindEnum("kind").notNull(),
    liveClassId: uuid("live_class_id"),
    /** Null only for an announcement to every branch. */
    branchId: uuid("branch_id").references(() => branches.id),
    batchId: uuid("batch_id").references(() => batches.id),
    exceptionId: uuid("exception_id").references(() => timetableExceptions.id),
    announcementId: uuid("announcement_id").references(() => announcements.id),
    /** The changed class and, for a move, the new one. Plain ids (an undone move deletes its new class), used for the "New" badge on schedule items. */
    occurrenceId: uuid("occurrence_id"),
    resultOccurrenceId: uuid("result_occurrence_id"),
    /** Date of the affected class (same-day changes come first); null for an announcement. */
    startsOn: date("starts_on", { mode: "string" }),
    /** Version of the occurrence after the change, so a stale message cannot be mistaken for a newer one. */
    version: integer("version").notNull().default(1),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    createdBy: uuid("created_by"),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: ts(),
    /** Phase C: the closure or bulk change this notice is about. The "New" badge on a class finds its notice through these. */
    closureId: uuid("closure_id"),
    bulkId: uuid("bulk_id"),
  },
  (t) => [uniqueIndex("live_notice_once").on(t.liveClassId, t.kind), index("notification_events_branch_created_idx").on(t.branchId, t.createdAt, t.id), index("notification_events_batch_idx").on(t.batchId), index("notification_events_announcement_idx").on(t.announcementId).where(sql`${t.announcementId} is not null`)],
);

/**
 * student rows = the family-level row (one per affected student, with or without a login); it carries the WhatsApp sent state.
 * parent rows = one per parent link; teacher rows = one per teacher. user_id is null only for a student without a login.
 */
export const notificationRecipients = pgTable(
  "notification_recipients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id").notNull().references(() => notificationEvents.id, { onDelete: "cascade" }),
    role: notificationRoleEnum("role").notNull(),
    // user_id, student_id and branch_id deliberately have no foreign keys: every row is copied by one INSERT ... SELECT from those very tables, users and
    // students are only ever soft-deleted, and the per-row FK checks measured about half of the fan-out time at 10,000 students (see docs/SCALE-E.md).
    userId: uuid("user_id"),
    studentId: uuid("student_id"),
    /** The student's branch (the teacher's for a teacher row), so scoped queries filter on one column. */
    branchId: uuid("branch_id").notNull(),
    createdAt: ts(),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Hides an ordinary banner for this recipient without reporting a read receipt. */
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    /** Student rows only: set when anyone in the family opened it in the app. */
    familySeenAt: timestamp("family_seen_at", { withTimezone: true }),
    /** Student rows only: a staff member tapped the WhatsApp link for this family. */
    waSentAt: timestamp("wa_sent_at", { withTimezone: true }),
    waSentBy: uuid("wa_sent_by"),
    waSentByName: text("wa_sent_by_name").notNull().default(""),
  },
  (t) => [
    // The inbox: newest first for one login, keyset-paged on (created_at, id).
    index("notification_recipients_inbox_idx").on(t.userId, sql`${t.createdAt} desc`, sql`${t.id} desc`),
    // The unread badge only ever looks at unread rows.
    index("notification_recipients_unread_idx").on(t.userId).where(sql`${t.readAt} is null`),
    // Exactly one row per student, per (parent, student) and per teacher on an event (nulls count as equal); also what keeps a re-run idempotent,
    // and its leading event_id column serves every per-event lookup and the cascade from the event.
    unique("notification_recipients_once_uq").on(t.eventId, t.role, t.userId, t.studentId).nullsNotDistinct(),
  ],
);

// ---------------------------------------------------------------------------------------------
// Phase F: background jobs, web push, retention. `jobs` is the queue drained by /api/cron/jobs (claimed with FOR UPDATE SKIP LOCKED);
// push_subscriptions is one row per device; push_deliveries is one row per (notification group, device), which is what makes
// "one push per device per event" and "a retry never double-sends" hold.
// ---------------------------------------------------------------------------------------------
export const jobStatusEnum = pgEnum("job_status", ["queued", "running", "done", "failed"]);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    /** Idempotency key: enqueueing the same key twice keeps the first job (nulls are all distinct). */
    key: text("key"),
    payload: jsonb("payload").notNull().default({}),
    status: jobStatusEnum("status").notNull().default("queued"),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    /** Counted when a drain claims the job, so a job that keeps crashing its worker also reaches the cap. */
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockToken: uuid("lock_token"),
    lastError: text("last_error").notNull().default(""),
    /** Small summary of what the last successful run did (rows purged, pushes sent). */
    result: jsonb("result"),
    createdAt: ts(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [unique("jobs_key_uq").on(t.key), index("jobs_due_idx").on(t.status, t.runAfter), index("jobs_finished_idx").on(t.finishedAt)],
);

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    userAgent: text("user_agent").notNull().default(""),
    createdAt: ts(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    /** Pushes to this device that failed for good since the last success; a device that keeps failing is removed by the purge. */
    failures: integer("failures").notNull().default(0),
  },
  (t) => [unique("push_subscriptions_endpoint_uq").on(t.endpoint), index("push_subscriptions_user_idx").on(t.userId)],
);

export const pushDeliveries = pgTable(
  "push_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The notification group this push is for (the job key of the push job). */
    groupKey: text("group_key").notNull(),
    subscriptionId: uuid("subscription_id").notNull().references(() => pushSubscriptions.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error").notNull().default(""),
    createdAt: ts(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [unique("push_deliveries_once_uq").on(t.groupKey, t.subscriptionId), index("push_deliveries_status_idx").on(t.status, t.createdAt)],
);

// ---------------------------------------------------------------------------------------------
// Phase G: CSV bulk import. A file is staged row by row (with its dry-run verdict), confirmed by an admin, then applied in chunks by a job.
// ---------------------------------------------------------------------------------------------
export const importJobs = pgTable(
  "import_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** students | batches | enrolments | timetable */
    kind: text("kind").notNull(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    /** review (dry run done, waiting for confirm) | running | done | failed | cancelled */
    status: text("status").notNull().default("review"),
    fileName: text("file_name").notNull().default(""),
    fileBytes: integer("file_bytes").notNull().default(0),
    totalRows: integer("total_rows").notNull().default(0),
    /** Dry-run verdict: { new, update, exists, error } row counts, plus file-level notes. */
    summary: jsonb("summary").notNull().default({}),
    /** Rows the confirm asked to apply (new + update), so progress is (toApply - remaining) / toApply. */
    toApply: integer("to_apply").notNull().default(0),
    /** Final outcome: { created, updated, skipped, failed }. */
    result: jsonb("result"),
    /** Time and size of every commit chunk: [{ n, rows, ms }]. */
    chunkLog: jsonb("chunk_log").notNull().default([]),
    error: text("error").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id),
    createdByName: text("created_by_name").notNull().default(""),
    confirmedBy: uuid("confirmed_by").references(() => users.id),
    createdAt: ts(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("import_jobs_branch_idx").on(t.branchId, t.createdAt), index("import_jobs_status_idx").on(t.status, t.createdAt)],
);

export const importRows = pgTable(
  "import_rows",
  {
    jobId: uuid("job_id").notNull().references(() => importJobs.id, { onDelete: "cascade" }),
    /** Spreadsheet row number (the header is row 1). */
    line: integer("line").notNull(),
    /** Dry run: new | update | exists | error. After the commit: created | updated | failed (exists stays exists). */
    status: text("status").notNull(),
    /** The cleaned values of the row by column key. */
    data: jsonb("data").notNull().default({}),
    /** [{ column, reason }] */
    errors: jsonb("errors").notNull().default([]),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.line] }), index("import_rows_status_idx").on(t.jobId, t.status, t.line)],
);

// ---------------------------------------------------------------------------------------------
// Phase H: leave, correction, certificate and grievance requests. One table for all four kinds (one inbox, one decision path, one concurrency
// guard); the columns a kind does not use stay empty. `attendance_premarks` is what an approved leave leaves behind for classes that have no sheet yet.
// ---------------------------------------------------------------------------------------------
export const serviceRequestKindEnum = pgEnum("service_request_kind", ["leave", "correction", "certificate", "grievance"]);
export const serviceRequestStatusEnum = pgEnum("service_request_status", ["pending", "approved", "rejected", "withdrawn", "closed"]);

export const serviceRequests = pgTable(
  "service_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: serviceRequestKindEnum("kind").notNull(),
    status: serviceRequestStatusEnum("status").notNull().default("pending"),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    /** The learner the request is about (a parent asks for their own linked child). */
    studentId: uuid("student_id").notNull().references(() => students.id),
    /** Correction only: the class (batch and marked sheet) the mark is on. */
    batchId: uuid("batch_id").references(() => batches.id),
    sheetId: uuid("sheet_id").references(() => attendanceSheets.id),
    requestedBy: uuid("requested_by").notNull().references(() => users.id),
    requestedByName: text("requested_by_name").notNull().default(""),
    /** leave: leave | medical. correction: the code asked for (present | absent | late | leave | medical). certificate: bonafide | attendance | fee_paid. grievance: its category. */
    subtype: text("subtype").notNull().default(""),
    /** Correction only: the mark when the request was made (present when the student had no row). */
    fromCode: text("from_code").notNull().default(""),
    /** leave: first and last day; correction: both are the class date. */
    fromDate: date("from_date", { mode: "string" }),
    toDate: date("to_date", { mode: "string" }),
    /** The reason (leave, correction), the purpose (certificate) or the complaint text (grievance). */
    reason: text("reason").notNull().default(""),
    note: text("note").notNull().default(""),
    decidedBy: uuid("decided_by"),
    decidedByName: text("decided_by_name").notNull().default(""),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** The approver's note, or a grievance's staff reply. */
    decisionNote: text("decision_note").notNull().default(""),
    /** What approving did (classes changed, classes left alone, ...), for the requester and the audit trail. */
    result: jsonb("result").notNull().default({}),
    createdAt: ts(),
    updatedAt: updated(),
  },
  (t) => [
    // The approval inbox: one branch, one status, newest first.
    index("service_requests_branch_status_idx").on(t.branchId, t.status, sql`${t.createdAt} desc`, sql`${t.id} desc`),
    // Waiting requests in arrival order, whichever branch asks: the owner's inbox and the badge never have to look at decided rows.
    index("service_requests_pending_idx").on(t.createdAt, t.id).where(sql`${t.status} = 'pending'`),
    index("service_requests_requester_idx").on(t.requestedBy, sql`${t.createdAt} desc`, sql`${t.id} desc`),
    index("service_requests_student_idx").on(t.studentId),
    index("service_requests_batch_idx").on(t.batchId).where(sql`${t.batchId} is not null`),
    // One open correction per student and class.
    uniqueIndex("service_requests_one_correction_uq").on(t.studentId, t.sheetId).where(sql`${t.kind} = 'correction' and ${t.status} = 'pending'`),
  ],
);

/** An approved leave for a day: the code a student is pre-marked with when a sheet for that day has not been saved yet. */
export const attendancePremarks = pgTable(
  "attendance_premarks",
  {
    studentId: uuid("student_id").notNull().references(() => students.id),
    date: date("date", { mode: "string" }).notNull(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    code: text("code").notNull(),
    requestId: uuid("request_id").notNull().references(() => serviceRequests.id),
  },
  (t) => [primaryKey({ columns: [t.studentId, t.date] }), index("attendance_premarks_request_idx").on(t.requestId)],
);

// ---------------------------------------------------------------------------------------------
// Phase I: summary tables and report exports (ERP-STUDY 4.3 / 4.6). collections_daily and test_stats are written in the SAME transaction as the
// payment, refund or attempt they summarise (src/server/summaries.ts), so reports read hundreds of rows, not the ledger. Both can be rebuilt
// from the source rows at any time (scripts/backfill-summaries.ts) and are checked against them (scripts/reconcile-summaries.ts).
// ---------------------------------------------------------------------------------------------
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => Buffer.from(v),
});

/** One row per branch, day and payment mode: receipts counted on `received_on`, refunds on `refunded_on` (the same dating the collections report always used). */
export const collectionsDaily = pgTable(
  "collections_daily",
  {
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    day: date("day", { mode: "string" }).notNull(),
    mode: paymentModeEnum("mode").notNull(),
    receipts: integer("receipts").notNull().default(0),
    receivedPaise: bigint("received_paise", { mode: "number" }).notNull().default(0),
    refunds: integer("refunds").notNull().default(0),
    refundedPaise: bigint("refunded_paise", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.day, t.mode] }), index("collections_daily_day_idx").on(t.day)],
);

/** Per test: submitted attempts, marks (hundredths) summed and highest, how many reached the pass mark, and the test's total marks. Average = score_sum / attempts. */
export const testStats = pgTable(
  "test_stats",
  {
    testId: uuid("test_id").primaryKey().references(() => tests.id, { onDelete: "cascade" }),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    attempts: integer("attempts").notNull().default(0),
    scoreSum: bigint("score_sum", { mode: "number" }).notNull().default(0),
    highest: integer("highest").notNull().default(0),
    passed: integer("passed").notNull().default(0),
    maxMarks: integer("max_marks").notNull().default(0),
  },
  (t) => [index("test_stats_batch_idx").on(t.batchId), index("test_stats_branch_idx").on(t.branchId)],
);

/** A big report export built by the jobs queue: gzip-compressed CSV kept for a few days (purged by the retention job), downloadable only by whoever asked. */
export const reportExports = pgTable(
  "report_exports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    kind: text("kind").notNull(),
    params: jsonb("params").notNull().default({}),
    filename: text("filename").notNull().default(""),
    /** queued, done or failed. */
    status: text("status").notNull().default("queued"),
    rows: integer("rows").notNull().default(0),
    bytes: integer("bytes").notNull().default(0),
    error: text("error").notNull().default(""),
    data: bytea("data"),
    /** R9: the role and branches the requester had when asking; a download needs at least that access today. */
    scopeSnapshot: jsonb("scope_snapshot"),
    createdAt: ts(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("report_exports_user_idx").on(t.userId, t.createdAt), index("report_exports_created_idx").on(t.createdAt)],
);

// ---------------------------------------------------------------------------------------------
// Phase J: session feedback and the syllabus plan.
// ---------------------------------------------------------------------------------------------
/**
 * One rating of one saved attendance sheet by one student who attended it (present or late), 1 to 5 plus an optional short comment. student_id exists
 * only to make "once per class" a unique constraint; no teacher or admin query ever selects it. The teacher and subject are copied from the class at the
 * time, so a later substitution or rename does not move old ratings.
 */
export const sessionFeedback = pgTable(
  "session_feedback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sheetId: uuid("sheet_id").notNull().references(() => attendanceSheets.id, { onDelete: "cascade" }),
    studentId: uuid("student_id").notNull().references(() => students.id),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    teacherId: uuid("teacher_id"),
    subject: text("subject").notNull().default(""),
    rating: integer("rating").notNull(),
    comment: text("comment").notNull().default(""),
    createdAt: ts(),
  },
  (t) => [
    unique("session_feedback_once_uq").on(t.sheetId, t.studentId),
    index("session_feedback_teacher_idx").on(t.teacherId, t.createdAt),
    index("session_feedback_batch_idx").on(t.batchId, t.createdAt),
    index("session_feedback_branch_idx").on(t.branchId, t.createdAt),
  ],
);

/** A unit of a batch's syllabus for one subject with a target date. Covered units carry who marked them and, optionally, the class they were taught in. */
export const syllabusUnits = pgTable(
  "syllabus_units",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    subject: text("subject").notNull().default(""),
    title: text("title").notNull(),
    position: integer("position").notNull().default(0),
    targetDate: date("target_date", { mode: "string" }).notNull(),
    coveredAt: timestamp("covered_at", { withTimezone: true }),
    coveredBy: uuid("covered_by"),
    coveredByName: text("covered_by_name").notNull().default(""),
    /** The class it was taught in (a plain id: an undone move deletes its new class). */
    coveredOccurrenceId: uuid("covered_occurrence_id"),
    createdBy: uuid("created_by"),
    createdAt: ts(),
    deletedAt: deleted(),
  },
  (t) => [index("syllabus_units_batch_idx").on(t.batchId, t.subject, t.position), index("syllabus_units_branch_idx").on(t.branchId)],
);

// ---------------------------------------------------------------------------------------------
// R3: contacts, teacher remarks, homework, wins wall, document locker (all additive)
// ---------------------------------------------------------------------------------------------

/** One helpline card per branch: office phone, WhatsApp, e-mail, opening hours and a map link. */
export const branchContacts = pgTable("branch_contacts", {
  branchId: uuid("branch_id").primaryKey().references(() => branches.id),
  officePhone: text("office_phone").notNull().default(""),
  whatsapp: text("whatsapp").notNull().default(""),
  email: text("email").notNull().default(""),
  timings: text("timings").notNull().default(""),
  mapUrl: text("map_url").notNull().default(""),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Key people shown on the contact card, by role (front desk, accounts, coordinator...). */
export const branchKeyContacts = pgTable(
  "branch_key_contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    role: text("role").notNull(),
    name: text("name").notNull(),
    phone: text("phone").notNull().default(""),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("branch_key_contacts_branch_idx").on(t.branchId, t.position)],
);

/** A short remark from a teacher about a student. Seen by the author, the student's parent and the branch admins; never by the student. */
export const teacherRemarks = pgTable(
  "teacher_remarks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    studentId: uuid("student_id").notNull().references(() => students.id),
    teacherId: uuid("teacher_id").notNull(),
    teacherName: text("teacher_name").notNull().default(""),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** R6: set when the author edits the remark (the audit log holds who and when, never the text). */
    editedAt: timestamp("edited_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("teacher_remarks_created_idx").on(t.createdAt.desc(), t.id.desc()).where(sql`${t.deletedAt} is null`), index("teacher_remarks_student_idx").on(t.studentId, t.createdAt), index("teacher_remarks_teacher_idx").on(t.teacherId, t.createdAt), index("teacher_remarks_branch_idx").on(t.branchId, t.createdAt)],
);

/** Homework or a DPP with a due date, assigned to one batch. */
export const homework = pgTable(
  "homework",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    subject: text("subject").notNull().default(""),
    title: text("title").notNull(),
    details: text("details").notNull().default(""),
    dueOn: date("due_on", { mode: "string" }).notNull(),
    linkUrl: text("link_url").notNull().default(""),
    /** R6: submissions (marking done) close on their own the day after `dueOn`. */
    lockAfterDue: boolean("lock_after_due").notNull().default(false),
    /** R6: a teacher closed submissions by hand (and can reopen them). */
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    /** R6: the due-date reminder has gone out (once per homework). */
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    createdBy: uuid("created_by").notNull(),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("homework_due_idx").on(t.dueOn.desc(), t.id.desc()).where(sql`${t.deletedAt} is null`), index("homework_batch_due_idx").on(t.batchId, t.dueOn), index("homework_branch_idx").on(t.branchId, t.createdAt)],
);

/** A student marking a homework done. One row per student and homework. */
export const homeworkDone = pgTable(
  "homework_done",
  {
    homeworkId: uuid("homework_id").notNull().references(() => homework.id, { onDelete: "cascade" }),
    studentId: uuid("student_id").notNull().references(() => students.id),
    doneAt: timestamp("done_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.homeworkId, t.studentId] }), index("homework_done_student_idx").on(t.studentId)],
);

/** The wins wall: an achievement an admin posts. The student's name is shown only if `showName` (consent) is set. */
export const wins = pgTable(
  "wins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Null = the whole centre. */
    branchId: uuid("branch_id").references(() => branches.id),
    studentName: text("student_name").notNull(),
    showName: boolean("show_name").notNull().default(false),
    exam: text("exam").notNull(),
    result: text("result").notNull(),
    showPublic: boolean("show_public").notNull().default(false),
    /** R6: optional photo, held in the file store (never in this table). Empty = no photo. */
    photoStorageKind: text("photo_storage_kind").notNull().default(""),
    photoStorageKey: text("photo_storage_key").notNull().default(""),
    photoContentType: text("photo_content_type").notNull().default(""),
    /** R9: a private win written before the R7 merge is staff only until an admin republishes it (nothing records which families saw it). */
    audienceFrozen: boolean("audience_frozen").notNull().default(false),
    frozenBranchId: uuid("frozen_branch_id"),
    createdBy: uuid("created_by").notNull(),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("wins_branch_created_idx").on(t.branchId, t.createdAt)],
);

export const documentStatusEnum = pgEnum("document_status", ["pending", "verified", "rejected"]);

/** A document a student or parent uploaded (ID proof, marksheet...). The bytes live in the file store, never in this table. */
export const studentDocuments = pgTable(
  "student_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    studentId: uuid("student_id").notNull().references(() => students.id),
    category: text("category").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKind: text("storage_kind").notNull(),
    storageKey: text("storage_key").notNull(),
    status: documentStatusEnum("status").notNull().default("pending"),
    uploadedBy: uuid("uploaded_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [index("student_documents_student_idx").on(t.studentId, t.createdAt), index("student_documents_branch_idx").on(t.branchId, t.createdAt)],
);

// ---------------------------------------------------------------------------------------------
// R4b: AI assistant (chat + confirm-before-write) and the AI test-paper generator. All additive.
// ---------------------------------------------------------------------------------------------
/** A past paper, notes file or web page the generator may learn from. `text` is what was extracted (never invented). */
export const aiSourceDocs = pgTable(
  "ai_source_docs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    title: text("title").notNull(),
    /** past_paper | notes | web */
    kind: text("kind").notNull().default("past_paper"),
    exam: text("exam").notNull().default(""),
    year: integer("year"),
    subjectName: text("subject_name").notNull().default(""),
    filename: text("filename").notNull().default(""),
    sourceUrl: text("source_url").notNull().default(""),
    storageKind: text("storage_kind").notNull().default(""),
    storageKey: text("storage_key").notNull().default(""),
    sizeBytes: integer("size_bytes").notNull().default(0),
    pageCount: integer("page_count").notNull().default(0),
    /** pages with a text layer; a scanned page has none and is reported as such */
    textPages: integer("text_pages").notNull().default(0),
    /** ready | no_text | no_questions | failed */
    status: text("status").notNull().default("ready"),
    text: text("text").notNull().default(""),
    createdBy: uuid("created_by"),
    createdAt: ts(),
    deletedAt: deleted(),
  },
  (t) => [index("ai_source_docs_branch_idx").on(t.branchId, t.createdAt)],
);

/** Reusable, tagged questions extracted from source documents. De-duplicated per branch on a normalised fingerprint. */
export const aiBankQuestions = pgTable(
  "ai_bank_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    sourceDocId: uuid("source_doc_id").notNull().references(() => aiSourceDocs.id, { onDelete: "cascade" }),
    exam: text("exam").notNull().default(""),
    year: integer("year"),
    subjectName: text("subject_name").notNull().default(""),
    topic: text("topic").notNull().default(""),
    difficulty: text("difficulty").notNull().default("medium"),
    body: text("body").notNull(),
    options: jsonb("options").notNull().default([]),
    /** the key printed in the paper, when it had one; null when unknown */
    answerIndex: integer("answer_index"),
    page: integer("page"),
    fingerprint: text("fingerprint").notNull(),
    createdAt: ts(),
  },
  (t) => [uniqueIndex("ai_bank_questions_fp_uq").on(t.branchId, t.fingerprint), index("ai_bank_questions_doc_idx").on(t.sourceDocId)],
);

/** Provenance and review state of a bank question the generator created. */
export const aiQuestionMeta = pgTable(
  "ai_question_meta",
  {
    questionId: uuid("question_id").primaryKey().references(() => questions.id, { onDelete: "cascade" }),
    testId: uuid("test_id"),
    runId: uuid("run_id"),
    aiGenerated: boolean("ai_generated").notNull().default(true),
    /** 1 = needs a human look before use */
    flagged: boolean("flagged").notNull().default(false),
    flagReasons: jsonb("flag_reasons").notNull().default([]),
    difficultyNote: text("difficulty_note").notNull().default(""),
    sources: jsonb("sources").notNull().default([]),
    /** R9: digest of the bank row's content when a person approved it (copied onto a new test snapshot only if the content still matches). */
    reviewedDigest: text("reviewed_digest"),
    createdAt: ts(),
  },
  (t) => [index("ai_question_meta_test_idx").on(t.testId)],
);

export const aiGenerationRuns = pgTable(
  "ai_generation_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    batchId: uuid("batch_id").notNull().references(() => batches.id),
    testId: uuid("test_id"),
    userId: uuid("user_id"),
    params: jsonb("params").notNull().default({}),
    stats: jsonb("stats").notNull().default({}),
    createdAt: ts(),
  },
  (t) => [index("ai_generation_runs_branch_idx").on(t.branchId, t.createdAt)],
);

/** R9: one row per test-generation job. Reserved atomically (per-user and centre-wide budgets) before any paid or durable work; `work_id` makes a retry reuse the job. */
export const aiJobs = pgTable(
  "ai_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    branchId: uuid("branch_id").notNull().references(() => branches.id),
    userId: uuid("user_id").notNull(),
    kind: text("kind").notNull().default("generate_test"),
    workId: uuid("work_id"),
    /** running | done | failed */
    status: text("status").notNull().default("running"),
    usedWeb: boolean("used_web").notNull().default(false),
    runId: uuid("run_id"),
    testId: uuid("test_id"),
    createdAt: ts(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("ai_jobs_created_idx").on(t.createdAt), index("ai_jobs_user_idx").on(t.userId, t.createdAt), uniqueIndex("ai_jobs_work_uq").on(t.userId, t.workId)],
);

/** Chat history of the assistant, one thread per user. Pruned after the retention window. */
export const aiChatMessages = pgTable(
  "ai_chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    /** user | assistant */
    role: text("role").notNull(),
    content: text("content").notNull().default(""),
    /** result cards and preview cards shown under the message */
    cards: jsonb("cards").notNull().default([]),
    /** R9: the answer quoted text other people wrote (student names from forms or imports). It is shown to the person but never handed back to the model. */
    tainted: boolean("tainted").notNull().default(false),
    createdAt: ts(),
  },
  (t) => [index("ai_chat_messages_user_idx").on(t.userId, t.createdAt)],
);

/** A write the assistant proposed. Nothing runs until its owner confirms; the token is single-use, bound to user + payload, and expires. */
export const aiPendingActions = pgTable(
  "ai_pending_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    tool: text("tool").notNull(),
    payload: jsonb("payload").notNull(),
    payloadHash: text("payload_hash").notNull(),
    preview: jsonb("preview").notNull().default({}),
    /** pending | confirmed | cancelled | failed */
    status: text("status").notNull().default("pending"),
    result: jsonb("result").notNull().default({}),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** The access (role, branches, credential version) the card was prepared under; a change cancels it. */
    authRev: text("auth_rev").notNull().default(""),
    /** Fingerprint of the live object state the preview showed; rechecked under the write lock at Confirm. */
    binding: text("binding").notNull().default(""),
    createdAt: ts(),
  },
  (t) => [index("ai_pending_actions_user_idx").on(t.userId, t.createdAt)],
);

/** The access each user's stored assistant chat belongs to. */
export const aiUserState = pgTable("ai_user_state", {
  userId: uuid("user_id").primaryKey(),
  authRev: text("auth_rev").notNull(),
  updatedAt: updated(),
});

export const assistantPreferences = pgTable("assistant_preferences", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  facts: jsonb("facts").$type<string[]>().notNull().default([]),
});

/** Durable failed-sign-in counters per normalised account and per IP. */
export const authThrottle = pgTable("auth_throttle", {
  key: text("key").primaryKey(),
  failures: integer("failures").notNull().default(0),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull().defaultNow(),
});

// Live centre and classrooms. Only IDs travel in the centre feed.
export const liveEvents = pgTable("live_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  branchId: uuid("branch_id").references(() => branches.id),
  audience: text("audience").notNull().default("admins"),
  kind: text("kind").notNull(),
  payload: jsonb("payload").$type<{ batchId?: string; classId?: string; batch?: string; name?: string; title?: string; paise?: number; present?: number; total?: number }>().notNull().default({}),
  createdAt: ts(),
}, (t) => [index("live_events_branch_idx").on(t.branchId, t.id), index("live_events_age_idx").on(t.createdAt)]);

export const liveGoogle = pgTable("live_google", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  token: text("token").notNull(),
  youtube: boolean("youtube").notNull(),
  meet: boolean("meet").notNull(),
});

export const liveWaConsent = pgTable("live_wa_consent", {
  studentId: uuid("student_id").primaryKey().references(() => students.id, { onDelete: "cascade" }),
  phone: text("phone").notNull(),
  recordedBy: uuid("recorded_by").notNull().references(() => users.id),
  createdAt: ts(),
});

export const liveWa = pgTable("live_wa", {
  eventId: uuid("event_id").notNull().references(() => notificationEvents.id, { onDelete: "cascade" }),
  phone: text("phone").notNull(),
  status: text("status").notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
}, t => [primaryKey({ columns: [t.eventId, t.phone] })]);

export const liveClasses = pgTable("live_classes", {
  origin: text("origin").notNull().default(""),
  requestId: uuid("request_id").unique(),
  managed: boolean("managed").notNull().default(false),
  checkAfter: timestamp("check_after", { withTimezone: true }),
  meetingId: text("meeting_id").notNull().default(""),
  passcode: text("passcode").notNull().default(""),
  reusable: boolean("reusable").notNull().default(false),
  rehearsalOf: uuid("rehearsal_of"),
  id: uuid("id").primaryKey().defaultRandom(),
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  batchId: uuid("batch_id").notNull().references(() => batches.id),
  hostId: uuid("host_id").notNull().references(() => users.id),
  occurrenceId: uuid("occurrence_id").unique().references(() => timetableOccurrences.id),
  title: text("title").notNull(),
  source: text("source").$type<"board" | "youtube" | "meeting">().notNull(),
  link: text("link").notNull().default(""),
  plannedAt: timestamp("planned_at", { withTimezone: true }).notNull(),
  duration: integer("duration").notNull().default(60),
  startedAt: timestamp("started_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  recording: text("recording").notNull().default(""),
  pollId: uuid("poll_id"),
  question: text("question").notNull().default(""),
  pollOptions: jsonb("poll_options").$type<string[]>().notNull().default([]),
  correctAnswer: text("correct_answer"),
  pollClosed: boolean("poll_closed").notNull().default(false),
  cameraId: uuid("camera_id"),
  createdAt: ts(),
}, (t) => [index("live_classes_batch_idx").on(t.batchId, t.plannedAt)]);

export const livePresence = pgTable("live_presence", {
  joinedMeeting: boolean("joined_meeting").notNull().default(false),
  classId: uuid("class_id").notNull().references(() => liveClasses.id, { onDelete: "cascade" }),
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  seenAt: timestamp("seen_at", { withTimezone: true }).notNull().defaultNow(),
  elapsedMs: integer("elapsed_ms").notNull().default(0),
  muted: boolean("muted").notNull().default(false),
  pollId: uuid("poll_id"),
  vote: text("vote"),
  peerId: uuid("peer_id"),
}, (t) => [primaryKey({ columns: [t.classId, t.userId] })]);

export const liveMessages = pgTable("live_messages", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  classId: uuid("class_id").notNull().references(() => liveClasses.id, { onDelete: "cascade" }),
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  recipient: uuid("recipient").references(() => users.id),
  kind: text("kind").notNull(),
  body: jsonb("body").notNull(),
  answered: boolean("answered").notNull().default(false),
  createdAt: ts(),
}, (t) => [index("live_messages_class_idx").on(t.classId, t.kind, t.id), index("live_messages_age_idx").on(t.createdAt)]);
// Store snapshots preserve what was ordered and invoiced after price or catalog edits.
import type { Line, Status, kinds } from "@/lib/store";
const storeBase = () => ({
  id: uuid("id").primaryKey().defaultRandom(),
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  createdAt: ts(),
});
export const storeProducts = pgTable("store_products", {
  ...storeBase(),
  kind: text("kind").$type<typeof kinds[number]>().notNull(),
  name: text("name").notNull(),
  price: integer("price").notNull(),
  mrp: integer("mrp").notNull(),
  stock: integer("stock").notNull(),
  photo: text("photo").notNull().default(""),
  active: boolean("active").notNull().default(true),
  batchId: uuid("batch_id").references(() => batches.id),
}, (t) => [index("store_catalogue").on(t.branchId, t.active)]);

const sale = () => ({
  ...storeBase(),
  studentId: uuid("student_id").references(() => students.id),
  name: text("name").notNull(),
  phone: text("phone").notNull(),
  number: text("number").notNull(),
  lines: jsonb("lines").$type<Line[]>().notNull(),
  total: integer("total").notNull(),
  mode: paymentModeEnum("mode").notNull(),
  reason: text("reason").notNull().default(""),
  token: uuid("token").notNull().unique(),
});
export const storeOrders = pgTable("store_orders", {
  ...sale(),
  address: text("address").notNull(),
  utr: text("utr").notNull(),
  checkoutHash: text("checkout_hash"),
  legacyDuplicate: boolean("legacy_duplicate").notNull().default(false),
  status: text("status").$type<Status>().notNull(),
  timeline: jsonb("timeline").$type<{ status: Status; at: string }[]>().notNull(),
}, (t) => [
  uniqueIndex("store_settled_utr").on(t.branchId, sql`upper(trim(${t.utr}))`)
    .where(sql`${t.mode} = 'upi' and trim(${t.utr}) <> '' and ${t.status} not in ('New', 'Cancelled') and not ${t.legacyDuplicate}`),
  uniqueIndex("store_order_number").on(t.number), index("store_queue").on(t.branchId, t.status, t.createdAt), index("store_buyer").on(t.studentId)]);

export const storeBills = pgTable("store_bills", {
  ...sale(),
  orderId: uuid("order_id").references(() => storeOrders.id).unique(),
  issuedOn: date("issued_on").notNull(),
  paid: integer("paid").notNull(),
  round: boolean("round").notNull(),
  gstin: text("gstin").notNull(),
  supply: text("supply").notNull().default(""),
  shareToken: uuid("share_token").defaultRandom().notNull().unique(),
  credit: text("credit"),
  reversedOn: date("reversed_on"),
}, (t) => [uniqueIndex("store_bill_number").on(t.branchId, t.number), uniqueIndex("store_credit_number").on(t.branchId, t.credit), index("store_sales").on(t.branchId, t.issuedOn), index("store_customer").on(t.studentId)]);

// A fee entry points to its receipt and carries zero store money.
export const storeEntries = pgTable("store_entries", {
  ...storeBase(),
  billId: uuid("bill_id").notNull().references(() => storeBills.id),
  paymentId: uuid("payment_id").references(() => payments.id).unique(),
  day: date("day").notNull(),
  mode: paymentModeEnum("mode").notNull(),
  amount: integer("amount").notNull(),
}, (t) => [index("store_close").on(t.branchId, t.day), index("store_entries_bill").on(t.billId)]);
export const planAnswers = pgTable("plan_answers", {
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  note: text("note").notNull(),
  later: boolean("later").notNull(),
  confirmed: boolean("confirmed").notNull(),
  savedBy: uuid("saved_by").notNull().references(() => users.id),
  savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.branchId, t.question] })]);

export const bookProjects = pgTable("book_projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  branchId: uuid("branch_id").notNull().references(() => branches.id),
  thread: text("thread").notNull(),
  version: integer("version").notNull().default(1),
  status: text("status").notNull().default("running"),
  data: jsonb("data").$type<import("../server/ai/agent/projects/store").Project>().notNull(),
  files: jsonb("files").$type<Record<string, string>>(),
  lease: uuid("lease"),
  expires: timestamp("expires", { withTimezone: true }),
  createdAt: ts(),
}, t => [
  uniqueIndex("book_projects_running").on(t.userId).where(sql`status = 'running'`),
  index("book_projects_owner").on(t.userId, t.createdAt),
]);
