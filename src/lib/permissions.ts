export const ROLES = ["super_admin", "branch_admin", "teacher", "student", "parent"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  super_admin: "Owner",
  branch_admin: "Centre admin",
  teacher: "Teacher",
  student: "Student",
  parent: "Parent",
};

/** Roles that are staff of the centre (use the admin shell). */
export const STAFF_ROLES: Role[] = ["super_admin", "branch_admin", "teacher"];
/** Roles an admin may create from the Staff screen. */
export const MANAGEABLE_STAFF_ROLES: Role[] = ["branch_admin", "teacher"];

const SUPER: Role[] = ["super_admin"];
const ADMINS: Role[] = ["super_admin", "branch_admin"];

/** Permission matrix (module x action). Enforced server-side in every page, route and action. */
export const PERMISSIONS = {
  "dashboard.view": ADMINS,
  "branches.view": ADMINS,
  "branches.manage": SUPER,
  "staff.view": ADMINS,
  "staff.manage": ADMINS,
  "audit.view": ADMINS,
  "programmes.view": ADMINS,
  "programmes.manage": SUPER,
  "batches.view": ADMINS,
  "batches.manage": ADMINS,
  "students.view": ADMINS,
  "students.manage": ADMINS,
  "admissions.manage": ADMINS,
  "fees.view": ADMINS,
  "fees.collect": ADMINS,
  "fees.manage": ADMINS,
  "fees.refund": ADMINS,
  "cash.close": ADMINS,
  "portal.view": ["teacher", "student", "parent"],
  "attendance.mark": ["super_admin", "branch_admin", "teacher"],
  "timetable.view": ["super_admin", "branch_admin", "teacher", "student", "parent"],
  "timetable.manage": ADMINS,
  /** One-off schedule changes (cancel, move, extra class, room change, undo). Teachers: only their own classes. Substitutes: admins. */
  "timetable.change": ["super_admin", "branch_admin", "teacher"],
  /** Phase C: the holiday calendar (closures) and bulk shifts / teacher swaps. Admins only; teachers read the result on /timetable. */
  "schedule.bulk": ADMINS,
  "content.manage": ["super_admin", "branch_admin", "teacher"],
  "learn.view": ["super_admin", "branch_admin", "teacher", "student"],
  "tests.manage": ["super_admin", "branch_admin", "teacher"],
  "parent.view": ["parent"],
  "announcements.manage": ["super_admin", "branch_admin", "teacher"],
  /** Your own notification inbox (schedule changes and notices that concern you). Admins have none; they send, see "Sent notices". */
  "inbox.view": ["super_admin", "branch_admin", "teacher", "student", "parent"],
  /** Phase H: a student or parent sends leave, correction, certificate and complaint requests (parents: only for their own linked child). */
  "requests.make": ["student", "parent"],
  /** Phase H: the approval inbox. Admins: their branches. Teachers: leave and correction requests of their batches. */
  "requests.decide": ["super_admin", "branch_admin", "teacher"],
  /** Sent notices with the WhatsApp "not yet informed" list. Teachers: only their own batches' notices. */
  "notifications.view": ["super_admin", "branch_admin", "teacher"],
  "notes.review": ["super_admin", "branch_admin", "teacher"],
  /** Phase J: aggregated session feedback (a teacher: their own classes; admins: per-batch and per-teacher summaries) and the syllabus plan. */
  "feedback.view": ["super_admin", "branch_admin", "teacher"],
  "syllabus.manage": ["super_admin", "branch_admin", "teacher"],
  /** Phase G: CSV bulk import of students, batches, enrolments and weekly timetable slots, into the admin's own branches. */
  "imports.manage": ADMINS,
  "reports.view": ADMINS,
  "ai.manage": ADMINS,
  "backup.export": SUPER,
  /** Phase F: job queue, push state and database size against the free-tier budget. */
  "system.view": SUPER,
  /** R1: every signed-in person changes their own password and sees their own account. */
  "account.manage": ["super_admin", "branch_admin", "teacher", "student", "parent"],
  /** R3: month calendar and week timetable (family: own classes; staff: the branch, a teacher: own batches), contact cards, wins wall, homework. */
  "calendar.view": ["super_admin", "branch_admin", "teacher", "student", "parent"],
  "contacts.view": ["super_admin", "branch_admin", "teacher", "student", "parent"],
  "contacts.manage": ADMINS,
  "wins.view": ["super_admin", "branch_admin", "teacher", "student", "parent"],
  "wins.manage": ADMINS,
  "homework.view": ["super_admin", "branch_admin", "teacher", "student", "parent"],
  "homework.manage": ["super_admin", "branch_admin", "teacher"],
  /** R3: the notice board with search and archive (students and parents; staff use /announcements). */
  "notices.view": ["student", "parent"],
  /** R3: fee statement (family: own; admins: any student of their branches), receipts for families, document locker (admins verify). */
  "statement.view": ["super_admin", "branch_admin", "student", "parent"],
  "documents.view": ["super_admin", "branch_admin", "student", "parent"],
  /** R3: score progress (family: own; staff: a student they may see) and teacher remarks (teachers write, admins read; parents see them on Progress). */
  "progress.view": ["super_admin", "branch_admin", "teacher", "student", "parent"],
  "remarks.view": ["super_admin", "branch_admin", "teacher"],
  /** R4b: the AI assistant panel and the test generator (staff only; each tool inside also checks its own permission). */
  "assistant.use": ["super_admin", "branch_admin", "teacher"],
  "study.use": ["student", "parent"],
  "study.save": ["student"],
  "brief.manage": SUPER,
  "live.view": ADMINS,
  "live.host": STAFF_ROLES,
  "live.join": ["super_admin", "branch_admin", "teacher", "student"],
  "store.manage": ADMINS,
  "store.family": ["student", "parent"],
  "store.read": STAFF_ROLES,
  // The demo pilot enters through the seeded Owner login. Switching roles drops access.
  "plan.manage": SUPER,
} as const satisfies Record<string, Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function can(role: Role | undefined | null, perm: Permission): boolean {
  if (!role) return false;
  return (PERMISSIONS[perm] as readonly Role[]).includes(role);
}

/**
 * Route access rules, longest prefix wins. Used by the page guard and tested directly:
 * a student/parent/teacher must never reach an admin route.
 */
export const ROUTE_RULES: { prefix: string; perm: Permission }[] = [
  { prefix: "/dashboard", perm: "dashboard.view" },
  { prefix: "/centre", perm: "branches.view" },
  { prefix: "/branches", perm: "branches.view" },
  { prefix: "/staff", perm: "staff.view" },
  { prefix: "/audit", perm: "audit.view" },
  { prefix: "/programmes", perm: "programmes.view" },
  { prefix: "/batches", perm: "batches.view" },
  { prefix: "/students", perm: "students.view" },
  { prefix: "/admissions", perm: "admissions.manage" },
  { prefix: "/fees", perm: "fees.view" },
  { prefix: "/receipts", perm: "fees.view" },
  { prefix: "/portal", perm: "portal.view" },
  { prefix: "/attendance", perm: "attendance.mark" },
  { prefix: "/timetable", perm: "timetable.view" },
  { prefix: "/timetable/closures", perm: "schedule.bulk" },
  { prefix: "/timetable/bulk", perm: "schedule.bulk" },
  { prefix: "/content", perm: "content.manage" },
  { prefix: "/learn", perm: "learn.view" },
  { prefix: "/tests", perm: "tests.manage" },
  { prefix: "/parent", perm: "parent.view" },
  { prefix: "/announcements", perm: "announcements.manage" },
  { prefix: "/inbox", perm: "inbox.view" },
  { prefix: "/requests", perm: "requests.make" },
  { prefix: "/approvals", perm: "requests.decide" },
  { prefix: "/notifications", perm: "notifications.view" },
  { prefix: "/notes", perm: "notes.review" },
  { prefix: "/feedback", perm: "feedback.view" },
  { prefix: "/syllabus", perm: "syllabus.manage" },
  { prefix: "/imports", perm: "imports.manage" },
  { prefix: "/reports", perm: "reports.view" },
  { prefix: "/ai", perm: "ai.manage" },
  { prefix: "/backup", perm: "backup.export" },
  { prefix: "/system", perm: "system.view" },
  { prefix: "/account", perm: "account.manage" },
  { prefix: "/calendar", perm: "calendar.view" },
  { prefix: "/contacts", perm: "contacts.view" },
  { prefix: "/wins", perm: "wins.view" },
  { prefix: "/homework", perm: "homework.view" },
  { prefix: "/notices", perm: "notices.view" },
  { prefix: "/statement", perm: "statement.view" },
  { prefix: "/documents", perm: "documents.view" },
  { prefix: "/progress", perm: "progress.view" },
  { prefix: "/remarks", perm: "remarks.view" },
  { prefix: "/assistant", perm: "assistant.use" },
  { prefix: "/study", perm: "study.use" },
  { prefix: "/brief", perm: "brief.manage" },
  { prefix: "/live", perm: "live.view" },
  { prefix: "/classes", perm: "live.join" },
  { prefix: "/products", perm: "store.read" },
  { prefix: "/orders", perm: "store.manage" },
  { prefix: "/bills", perm: "store.manage" },
  { prefix: "/shop", perm: "store.family" },
  { prefix: "/plan", perm: "plan.manage" },
];

export function canAccessPath(role: Role | undefined | null, pathname: string): boolean {
  const rule = [...ROUTE_RULES].sort((a, b) => b.prefix.length - a.prefix.length).find((r) => pathname === r.prefix || pathname.startsWith(r.prefix + "/"));
  if (!rule) return false; // unknown protected paths are denied by default
  return can(role, rule.perm);
}

export const homeFor = (role: Role) => (can(role, "dashboard.view") ? "/dashboard" : role === "student" || role === "parent" ? "/home" : "/portal");
