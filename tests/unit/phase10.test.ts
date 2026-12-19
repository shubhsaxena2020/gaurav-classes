import { describe, it, expect, beforeAll, vi } from "vitest";
import { eq, getTableName } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { readFileSync } from "node:fs";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { attemptLogin, loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { updateStudent } from "@/server/students";
import { studentContext } from "@/server/access";
import { getStudentLogin, issueStudentLogin, resetStudentPassword } from "@/server/student-login";
import { closeCashDay, getCashDay, recordPayment, reopenCashDay } from "@/server/fees";
import { createQuestion, createTest, getTestForStaff, listBankSubjects, listQuestions, setTestPublished, updateQuestion, updateTest } from "@/server/tests";
import { cronAuthorized, runKeepAlive } from "@/server/keepalive";
import { loadDemoData } from "@/server/seed-demo";
import { createOrResetSuperAdmin } from "@/server/admin-bootstrap";
import { EXCLUDED_COLUMNS, EXCLUDED_TABLES, RESTORED_PASSWORD_HASH, BackupError, exportBackup, orderedTables, restoreBackup } from "@/server/backup";
import { createZip, readZip } from "@/lib/zip";
import { RateLimitError, enforceLimit, limitUser, USER_LIMITS } from "@/lib/rate-limit";
import { canAccessPath, can } from "@/lib/permissions";
import { GET as keepAliveRoute } from "@/app/api/cron/keepalive/route";
import { AuthzError, UserError } from "@/lib/errors";
import { todayIST } from "@/lib/money";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;
let teacherMath: Scope;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
  teacherMath = await scopeFor(DEMO_IDS.teacherMath);
});

// ---------------------------------------------------------------------------------------------
describe("student login issued by staff", () => {
  it("creates a working sign-in for a student, in the student's own branch only", async () => {
    await expect(issueStudentLogin(db, adminKalyanpur, DEMO_IDS.stuAarav, "Pass-12345")).rejects.toThrow(/Student not found/);
    expect((await getStudentLogin(db, adminGeeta, DEMO_IDS.stuAarav)).hasLogin).toBe(false);
    const r = await issueStudentLogin(db, adminGeeta, DEMO_IDS.stuAarav, "Pass-12345");
    const [stu] = await db.select().from(s.students).where(eq(s.students.id, DEMO_IDS.stuAarav));
    expect(stu.userId).toBe(r.userId);
    const login = await attemptLogin(db, { identifier: stu.phone, password: "Pass-12345" });
    expect(login.ok).toBe(true);
    if (login.ok) {
      expect(login.user.role).toBe("student");
      expect(login.user.branchIds).toEqual([DEMO_IDS.geeta]);
    }
    expect((await studentContext(db, r.userId))?.studentId).toBe(DEMO_IDS.stuAarav);
    expect((await getStudentLogin(db, adminGeeta, DEMO_IDS.stuAarav)).hasLogin).toBe(true);
  });

  it("refuses a second login, a short password, teachers, and a number used by another account", async () => {
    await expect(issueStudentLogin(db, adminGeeta, DEMO_IDS.stuAarav, "Another-123")).rejects.toThrow(/already has a login/);
    await expect(issueStudentLogin(db, adminGeeta, DEMO_IDS.stuDiya, "short")).rejects.toThrow(/at least 8/);
    await expect(issueStudentLogin(db, teacherMath, DEMO_IDS.stuDiya, "Pass-12345")).rejects.toBeInstanceOf(AuthzError);
    await db.update(s.students).set({ phone: "9000000002" }).where(eq(s.students.id, DEMO_IDS.stuDiya)); // the Geeta Nagar admin's number
    await expect(issueStudentLogin(db, adminGeeta, DEMO_IDS.stuDiya, "Pass-12345")).rejects.toThrow(/already belongs to another account/);
  });

  it("resets the password, unlocks the account and signs the student out everywhere", async () => {
    const [stu] = await db.select().from(s.students).where(eq(s.students.id, DEMO_IDS.stuAarav));
    for (let i = 0; i < 5; i++) await attemptLogin(db, { identifier: stu.phone, password: "wrong-wrong" });
    expect((await attemptLogin(db, { identifier: stu.phone, password: "Pass-12345" })).ok).toBe(false); // locked
    const [before] = await db.select().from(s.users).where(eq(s.users.id, stu.userId!));
    await resetStudentPassword(db, adminGeeta, DEMO_IDS.stuAarav, "Fresh-98765");
    const [after] = await db.select().from(s.users).where(eq(s.users.id, stu.userId!));
    expect(after.sessionVersion).toBe(before.sessionVersion + 1);
    expect((await attemptLogin(db, { identifier: stu.phone, password: "Fresh-98765" })).ok).toBe(true);
    await expect(resetStudentPassword(db, adminKalyanpur, DEMO_IDS.stuAarav, "Fresh-98765")).rejects.toThrow(/Student not found/);
    await expect(resetStudentPassword(db, adminGeeta, DEMO_IDS.stuKabir, "Fresh-98765")).rejects.toThrow(/no login yet/);
  });

  it("changing the student's number moves the sign-in number with it, and never onto another account's number", async () => {
    const [stu] = await db.select().from(s.students).where(eq(s.students.id, DEMO_IDS.stuAarav));
    const input = { branchId: stu.branchId, name: stu.name, phone: "9000007777", guardianName: "", guardianPhone: "", className: "", school: "" };
    await updateStudent(db, adminGeeta, stu.id, input, { confirmDuplicate: true });
    expect((await attemptLogin(db, { identifier: "9000007777", password: "Fresh-98765" })).ok).toBe(true);
    expect((await attemptLogin(db, { identifier: stu.phone, password: "Fresh-98765" })).ok).toBe(false);
    await expect(updateStudent(db, adminGeeta, stu.id, { ...input, phone: "9000000002" }, { confirmDuplicate: true })).rejects.toThrow(/already belongs to another account/);
  });

  it("writes audit rows without the mobile number or password", async () => {
    const rows = await db.select().from(s.auditLog).where(eq(s.auditLog.action, "student.login_issue"));
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/9000001001|Pass-12345/);
  });
});

// ---------------------------------------------------------------------------------------------
describe("edit bank questions and draft tests", () => {
  let subjectId: string;
  beforeAll(async () => {
    subjectId = (await listBankSubjects(db))[0].id;
  });
  const base = () => ({ subjectId, chapter: "Edits", type: "mcq_single" as const, body: "What is 2 + 2?", options: ["3", "4", "5"], answer: { options: [1] }, explanation: "", difficulty: "easy" as const });

  it("edits a question in place, validates it, and respects the branch", async () => {
    const q = await createQuestion(db, teacherMath, { ...base(), branchId: DEMO_IDS.geeta });
    await updateQuestion(db, teacherMath, q.id, { ...base(), body: "What is 3 + 3?", options: ["5", "6", "7", "8"], answer: { options: [1] }, difficulty: "medium" });
    const got = (await listQuestions(db, teacherMath)).find((x) => x.id === q.id)!;
    expect(got.body).toBe("What is 3 + 3?");
    expect(got.options).toHaveLength(4);
    expect(got.difficulty).toBe("medium");
    await expect(updateQuestion(db, teacherMath, q.id, { ...base(), answer: { options: [9] } })).rejects.toThrow(/correct option/);
    await expect(updateQuestion(db, adminKalyanpur, q.id, base())).rejects.toBeInstanceOf(AuthzError);
    // switching to numeric works and clears the options
    await updateQuestion(db, teacherMath, q.id, { ...base(), type: "numeric", options: [], answer: { value: 6, tolerance: 0 } });
    const num = (await listQuestions(db, teacherMath)).find((x) => x.id === q.id)!;
    expect(num.type).toBe("numeric");
    expect(num.options).toEqual([]);
  });

  it("an edit never changes a test that already copied the question", async () => {
    const q = await createQuestion(db, teacherMath, { ...base(), branchId: DEMO_IDS.geeta, body: "Original wording" });
    const t = await createTest(db, teacherMath, { batchId: DEMO_IDS.batchGnMaths10, title: "Snapshot test", startsAt: new Date(Date.now() + 3600_000), endsAt: new Date(Date.now() + 86400_000), durationMin: 30, marks: 400, negative: 100, picks: [{ questionId: q.id }] });
    await updateQuestion(db, teacherMath, q.id, { ...base(), body: "Changed wording" });
    const d = await getTestForStaff(db, teacherMath, t.id);
    expect(d.questions[0].body).toBe("Original wording");
  });

  it("edits a draft test (settings and questions) but not a published one or one with attempts", async () => {
    const qs = (await listQuestions(db, teacherMath, { branchId: DEMO_IDS.geeta })).slice(0, 4);
    const input = (over = {}) => ({ batchId: DEMO_IDS.batchGnMaths10, title: "Draft one", startsAt: new Date(Date.now() + 3600_000), endsAt: new Date(Date.now() + 86400_000), durationMin: 30, marks: 400, negative: 100, picks: qs.slice(0, 2).map((q) => ({ questionId: q.id })), ...over });
    const t = await createTest(db, teacherMath, input());
    await updateTest(db, teacherMath, t.id, input({ title: "Draft renamed", durationMin: 45, marks: 200, negative: 0, picks: qs.slice(1, 4).map((q) => ({ questionId: q.id })) }));
    const d = await getTestForStaff(db, teacherMath, t.id);
    expect(d.test.title).toBe("Draft renamed");
    expect(d.test.durationMin).toBe(45);
    expect(d.questions).toHaveLength(3);
    expect(d.questions.map((x) => x.ord)).toEqual([1, 2, 3]);
    expect(d.questions.every((x) => x.marks === 200 && x.negative === 0)).toBe(true);
    // validation still applies
    await expect(updateTest(db, teacherMath, t.id, input({ picks: [] }))).rejects.toThrow(/at least one question/);
    await expect(updateTest(db, teacherMath, t.id, input({ durationMin: 99999 }))).rejects.toThrow(/Duration/);
    // another branch's admin cannot edit
    await expect(updateTest(db, adminKalyanpur, t.id, input())).rejects.toBeInstanceOf(AuthzError);
    // published tests are locked
    await setTestPublished(db, teacherMath, t.id, true);
    await expect(updateTest(db, teacherMath, t.id, input())).rejects.toThrow(/Only a draft/);
    await setTestPublished(db, teacherMath, t.id, false);
    await updateTest(db, teacherMath, t.id, input({ title: "Back to draft" }));
    // an attempt locks it even if somehow still a draft
    const ctx = (await studentContext(db, DEMO_IDS.student))!;
    await db.insert(s.attempts).values({ testId: t.id, studentId: ctx.studentId, batchId: DEMO_IDS.batchGnMaths10, branchId: DEMO_IDS.geeta, startedAt: new Date(), deadlineAt: new Date(Date.now() + 60000) });
    await expect(updateTest(db, teacherMath, t.id, input())).rejects.toThrow(/attempted/);
  });
});

// ---------------------------------------------------------------------------------------------
describe("reopen a cash close (owner only)", () => {
  it("lets only the owner reopen, audits it with a coded reason, and the day takes payments again", async () => {
    const date = todayIST();
    await closeCashDay(db, adminGeeta, { branchId: DEMO_IDS.geeta, date, countedPaise: 0 }).catch((e) => {
      if (!(e instanceof UserError)) throw e;
    });
    expect((await getCashDay(db, adminGeeta, DEMO_IDS.geeta, date)).close).not.toBeNull();
    await expect(reopenCashDay(db, adminGeeta, { branchId: DEMO_IDS.geeta, date, reason: "wrong_count" })).rejects.toBeInstanceOf(AuthzError);
    await expect(reopenCashDay(db, owner, { branchId: DEMO_IDS.geeta, date, reason: "nonsense" as never })).rejects.toThrow(/reason/);
    await reopenCashDay(db, owner, { branchId: DEMO_IDS.geeta, date, reason: "missed_payment" });
    expect((await getCashDay(db, adminGeeta, DEMO_IDS.geeta, date)).close).toBeNull();
    const [row] = await db.select().from(s.auditLog).where(eq(s.auditLog.action, "cash.reopen"));
    expect(row.details).toMatchObject({ date, reason: "missed_payment" });
    await expect(reopenCashDay(db, owner, { branchId: DEMO_IDS.geeta, date, reason: "wrong_count" })).rejects.toThrow(/not closed/);
    // closing again works, and a payment dated on a closed day is refused
    await closeCashDay(db, adminGeeta, { branchId: DEMO_IDS.geeta, date, countedPaise: 0 });
    const enr = (await db.select().from(s.enrolments).where(eq(s.enrolments.branchId, DEMO_IDS.geeta)))[0];
    await expect(recordPayment(db, adminGeeta, { enrolmentId: enr.id, amountPaise: 100, mode: "cash", receivedOn: date })).rejects.toThrow(/already closed/);
    await reopenCashDay(db, owner, { branchId: DEMO_IDS.geeta, date, reason: "closed_by_mistake" });
  });
});

// ---------------------------------------------------------------------------------------------
describe("keep-alive cron", () => {
  it("reads the database and answers ok", async () => {
    expect((await runKeepAlive(db)).branches).toBeGreaterThanOrEqual(3);
    const res = await keepAliveRoute(new Request("http://localhost/api/cron/keepalive"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.branches).toBeGreaterThanOrEqual(3);
  });

  it("checks the cron secret when one is set", async () => {
    expect(cronAuthorized(null, "s3cret")).toBe(false);
    expect(cronAuthorized("Bearer wrong", "s3cret")).toBe(false);
    expect(cronAuthorized("Bearer s3cret", "s3cret")).toBe(true);
    // R9 M11: fail closed when the secret is missing on a deployed / production-mode server; only local non-production runs are open.
    expect(cronAuthorized(null, undefined, true)).toBe(false);
    expect(cronAuthorized("Bearer ", "", true)).toBe(false);
    expect(cronAuthorized(null, undefined, false)).toBe(true);
    process.env.CRON_SECRET = "route-secret";
    try {
      expect((await keepAliveRoute(new Request("http://localhost/api/cron/keepalive"))).status).toBe(401);
      expect((await keepAliveRoute(new Request("http://localhost/api/cron/keepalive", { headers: { authorization: "Bearer route-secret" } }))).status).toBe(200);
    } finally {
      delete process.env.CRON_SECRET;
    }
  });

  it("every cron route refuses the call in production mode when CRON_SECRET is missing", async () => {
    const { GET: occ } = await import("@/app/api/cron/occurrences/route");
    const { GET: jobs } = await import("@/app/api/cron/jobs/route");
    delete process.env.CRON_SECRET;
    vi.stubEnv("NODE_ENV", "production");
    try {
      for (const [name, h] of [["keepalive", keepAliveRoute], ["occurrences", occ], ["jobs", jobs]] as const) {
        expect((await h(new Request("http://localhost/api/cron/" + name))).status, name).toBe(401);
        expect((await h(new Request("http://localhost/api/cron/" + name, { headers: { authorization: "Bearer " } }))).status, name).toBe(401);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is scheduled once a day in vercel.json (Hobby allows nothing more often)", () => {
    const cfg = JSON.parse(readFileSync("vercel.json", "utf8"));
    const daily = expect.stringMatching(/^\d+ \d+ \* \* \*$/);
    expect(cfg.crons).toEqual([
      { path: "/api/cron/keepalive", schedule: daily },
      { path: "/api/cron/occurrences", schedule: daily },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("rate limits", () => {
  it("enforceLimit throws a readable error after the limit and counts per key", () => {
    for (let i = 0; i < 3; i++) enforceLimit("t:a", 3, 60_000);
    expect(() => enforceLimit("t:a", 3, 60_000, "tries")).toThrow(RateLimitError);
    expect(() => enforceLimit("t:a", 3, 60_000, "tries")).toThrow(/Too many tries/);
    expect(() => enforceLimit("t:b", 3, 60_000)).not.toThrow();
    try {
      enforceLimit("t:a", 3, 60_000);
    } catch (e) {
      expect(e).toBeInstanceOf(UserError); // so every action turns it into a form message
    }
  });

  it("has a tighter ceiling for credentials and uploads than for ordinary actions", () => {
    expect(USER_LIMITS.credentials.limit).toBeLessThan(USER_LIMITS.actions.limit);
    expect(USER_LIMITS.uploads.limit).toBeLessThan(USER_LIMITS.actions.limit);
    for (let i = 0; i < USER_LIMITS.credentials.limit; i++) limitUser("credentials", "user-x");
    expect(() => limitUser("credentials", "user-x", "login changes")).toThrow(/Too many login changes/);
    expect(() => limitUser("credentials", "user-y")).not.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------
describe("backup export and restore", () => {
  it("zip round-trips, including non-ASCII names, and detects corruption", () => {
    const zip = createZip([{ name: "a/b.txt", data: Buffer.from("hello") }, { name: "ñ.json", data: Buffer.from("[1,2]") }]);
    const back = readZip(zip);
    expect(back.map((f) => f.name)).toEqual(["a/b.txt", "ñ.json"]);
    expect(back[0].data.toString()).toBe("hello");
    const bad = Buffer.from(zip);
    bad[40] ^= 0xff;
    expect(() => readZip(bad)).toThrow();
  });

  it("exports every table with no password hashes or sessions, and only the owner may ask", async () => {
    expect(can("super_admin", "backup.export")).toBe(true);
    for (const r of ["branch_admin", "teacher", "student", "parent"] as const) expect(can(r, "backup.export")).toBe(false);
    expect(canAccessPath("branch_admin", "/backup")).toBe(false);
    expect(canAccessPath("super_admin", "/backup")).toBe(true);
    const { zip, counts } = await exportBackup(db);
    const files = new Map(readZip(zip).map((f) => [f.name, f.data.toString("utf8")]));
    expect(Object.keys(counts)).toEqual(orderedTables().map((t) => getTableName(t)));
    for (const n of Object.keys(counts)) {
      expect(files.has(`data/${n}.json`)).toBe(true);
      expect(files.has(`csv/${n}.csv`)).toBe(true);
    }
    expect(files.has("data/user_sessions.json")).toBe(false);
    expect(EXCLUDED_TABLES).toContain("user_sessions");
    expect(EXCLUDED_COLUMNS.users).toContain("passwordHash");
    const everything = [...files.values()].join(" ");
    expect(everything).not.toMatch(/\$2[aby]\$/); // no bcrypt hash anywhere
    expect(files.get("data/users.json")).not.toContain("passwordHash");
    expect(files.get("csv/users.csv")).not.toContain("passwordHash");
    expect(counts.users).toBeGreaterThanOrEqual(8);
    expect(counts.payments).toBeGreaterThan(0);
    expect(counts.audit_log).toBeGreaterThan(0);
  });

  it("restores into a clean database with identical rows (hashes aside) and refuses a non-empty one", async () => {
    const { zip, counts } = await exportBackup(db);
    const clean = await createTestDb(false);
    const restored = await restoreBackup(clean, zip);
    expect(restored).toEqual(counts);
    // every table matches row for row, comparing through the same JSON the export uses
    const again = await exportBackup(clean);
    const a = new Map(readZip(zip).map((f) => [f.name, f.data.toString("utf8")]));
    const b = new Map(readZip(again.zip).map((f) => [f.name, f.data.toString("utf8")]));
    for (const n of Object.keys(counts)) {
      const key = `data/${n}.json`;
      const sortRows = (txt: string) => (JSON.parse(txt) as Record<string, unknown>[]).map((r) => JSON.stringify(r)).sort();
      expect(sortRows(b.get(key)!), n).toEqual(sortRows(a.get(key)!));
    }
    // nobody can sign in until a password is set, then the owner can
    const u = (await clean.select().from(s.users).where(eq(s.users.id, DEMO_IDS.owner)))[0];
    expect(u.passwordHash).toBe(RESTORED_PASSWORD_HASH);
    expect((await attemptLogin(clean, { identifier: "9000000001", password: "Demo@1234" })).ok).toBe(false);
    await createOrResetSuperAdmin(clean, { name: "x", phone: "9000000001", password: "Brand-new-1" });
    expect((await attemptLogin(clean, { identifier: "9000000001", password: "Brand-new-1" })).ok).toBe(true);
    // money totals still add up after the restore
    expect((await clean.select().from(s.payments)).reduce((t, p) => t + p.amountPaise, 0)).toBe((await db.select().from(s.payments)).reduce((t, p) => t + p.amountPaise, 0));
    await expect(restoreBackup(clean, zip)).rejects.toBeInstanceOf(BackupError);
    await expect(restoreBackup(await createTestDb(false), createZip([{ name: "x.txt", data: Buffer.from("x") }]))).rejects.toBeInstanceOf(BackupError);
  });
});

// ---------------------------------------------------------------------------------------------
describe("first super admin script logic", () => {
  it("creates the owner in an empty database and resets the password if run again", async () => {
    const empty = await createTestDb(false);
    const r = await createOrResetSuperAdmin(empty, { name: "Gaurav Owner", phone: "+91 98765 43210", email: "Owner@Example.com", password: "Strong-pass-1" });
    expect(r.created).toBe(true);
    const [u] = await empty.select().from(s.users);
    expect(u.role).toBe("super_admin");
    expect(u.phone).toBe("9876543210");
    expect(u.email).toBe("owner@example.com");
    expect(bcrypt.compareSync("Strong-pass-1", u.passwordHash)).toBe(true);
    expect((await attemptLogin(empty, { identifier: "9876543210", password: "Strong-pass-1" })).ok).toBe(true);
    const again = await createOrResetSuperAdmin(empty, { name: "", phone: "9876543210", password: "Second-pass-2" });
    expect(again.created).toBe(false);
    expect((await empty.select().from(s.users)).length).toBe(1);
    expect((await attemptLogin(empty, { identifier: "9876543210", password: "Second-pass-2" })).ok).toBe(true);
    expect((await attemptLogin(empty, { identifier: "9876543210", password: "Strong-pass-1" })).ok).toBe(false);
  });

  it("validates input and never takes over another role's account", async () => {
    const empty = await createTestDb(false);
    await expect(createOrResetSuperAdmin(empty, { name: "A B", phone: "123", password: "Strong-pass-1" })).rejects.toThrow(/10-digit/);
    await expect(createOrResetSuperAdmin(empty, { name: "A B", phone: "9876543210", password: "short" })).rejects.toThrow(/at least 8/);
    await expect(createOrResetSuperAdmin(empty, { name: "", phone: "9876543210", password: "Strong-pass-1" })).rejects.toThrow(/name/);
    await expect(createOrResetSuperAdmin(db, { name: "x", phone: "9000000002", password: "Strong-pass-1" })).rejects.toThrow(/not a super admin/);
  });
});

describe("loading demo data into a real database on request", () => {
  it("seeds an empty database once, does nothing the second time, and refuses a database with real users", async () => {
    const empty = await createTestDb(false);
    expect(await loadDemoData(empty)).toBe("seeded");
    expect((await attemptLogin(empty, { identifier: "9000000001", password: "Demo@1234" })).ok).toBe(true);
    expect(await loadDemoData(empty)).toBe("already");
    const real = await createTestDb(false);
    await createOrResetSuperAdmin(real, { name: "Real Owner", phone: "9222222222", password: "Real-pass-123" });
    await expect(loadDemoData(real)).rejects.toThrow(/real \(non-demo\) users/);
    expect((await real.select().from(s.users)).length).toBe(1);
  });
});
