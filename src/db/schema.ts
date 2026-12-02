import { boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uuid, uniqueIndex } from "drizzle-orm/pg-core";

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
