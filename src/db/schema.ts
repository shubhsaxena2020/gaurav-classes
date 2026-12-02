import { boolean, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid, uniqueIndex } from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["super_admin", "branch_admin", "teacher", "student", "parent"]);

const ts = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const branches = pgTable(
  "branches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    code: text("code").notNull(),
    address: text("address").notNull().default(""),
    phone: text("phone").notNull().default(""),
    receiptPrefix: text("receipt_prefix").notNull().default(""),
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
    feePlanId: uuid("fee_plan_id"),
    active: boolean("active").notNull().default(true),
    createdAt: ts(),
    updatedAt: updated(),
    deletedAt: deleted(),
  },
  (t) => [index("batches_branch_idx").on(t.branchId), uniqueIndex("batches_branch_name_uq").on(t.branchId, t.name)],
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
  (t) => [index("students_branch_idx").on(t.branchId), index("students_phone_idx").on(t.phone)],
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
    feePlanId: uuid("fee_plan_id"),
    baseFeePaise: integer("base_fee_paise").notNull().default(0),
    discountPaise: integer("discount_paise").notNull().default(0),
    gstPercent: integer("gst_percent").notNull().default(0),
    gstPaise: integer("gst_paise").notNull().default(0),
    totalFeePaise: integer("total_fee_paise").notNull().default(0),
    createdAt: ts(),
    updatedAt: updated(),
  },
  (t) => [uniqueIndex("enrolments_student_batch_uq").on(t.studentId, t.batchId), index("enrolments_branch_idx").on(t.branchId), index("enrolments_batch_idx").on(t.batchId)],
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
    status: requestStatusEnum("status").notNull().default("pending"),
    reviewedBy: uuid("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectReason: text("reject_reason").notNull().default(""),
    studentId: uuid("student_id"),
    createdAt: ts(),
  },
  (t) => [index("requests_branch_status_idx").on(t.branchId, t.status)],
);
