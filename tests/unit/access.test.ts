import { describe, it, expect, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS, DEMO_PASSWORD } from "@/db/seed";
import { attemptLogin, loadAuthedUser } from "@/server/auth-core";
import { makeScope, inScope, narrow, type Scope } from "@/server/scope";
import { createBranch, getBranch, listBranches, setBranchActive, updateBranch } from "@/server/branches";
import { createStaff, getStaff, listStaff, resetStaffPassword, setStaffActive, updateStaff } from "@/server/staff";
import { listAudit } from "@/server/audit-queries";
import { LOCKOUT_THRESHOLD } from "@/lib/security";
import { ROLES, can, canAccessPath, PERMISSIONS, ROUTE_RULES, type Role } from "@/lib/permissions";
import { AuthzError, UserError } from "@/lib/errors";
import { normalizePhone } from "@/lib/phone";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;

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
});

describe("branch scoping: a branch admin cannot read another branch's rows", () => {
  it("super admin sees all three branches", async () => {
    expect((await listBranches(db, owner)).map((b) => b.name)).toEqual(["Geeta Nagar", "Kakadeo", "Kalyanpur"]);
  });

  it("branch admin lists only their own branch", async () => {
    expect((await listBranches(db, adminGeeta)).map((b) => b.name)).toEqual(["Geeta Nagar"]);
    expect((await listBranches(db, adminKalyanpur)).map((b) => b.name)).toEqual(["Kalyanpur"]);
  });

  it("getBranch returns null for another branch", async () => {
    expect(await getBranch(db, adminGeeta, DEMO_IDS.kalyanpur)).toBeNull();
    expect(await getBranch(db, adminGeeta, DEMO_IDS.geeta)).not.toBeNull();
  });

  it("staff list never includes another branch's staff", async () => {
    const geeta = await listStaff(db, adminGeeta);
    expect(geeta.map((x) => x.name).sort()).toEqual(["Demo Admin Geeta", "Demo Teacher Maths", "Demo Teacher Physics"]);
    const kal = await listStaff(db, adminKalyanpur);
    expect(kal.map((x) => x.name).sort()).toEqual(["Demo Admin Kalyanpur", "Demo Teacher Commerce"]);
  });

  it("a multi-branch teacher only shows the branches the caller can see", async () => {
    const physics = (await listStaff(db, adminGeeta)).find((x) => x.id === DEMO_IDS.teacherPhysics)!;
    expect(physics.branches.map((b) => b.name)).toEqual(["Geeta Nagar"]);
    const full = (await listStaff(db, owner)).find((x) => x.id === DEMO_IDS.teacherPhysics)!;
    expect(full.branches.map((b) => b.name).sort()).toEqual(["Geeta Nagar", "Kakadeo"]);
  });

  it("explicitly filtering by a foreign branch yields nothing", async () => {
    expect(await listStaff(db, adminGeeta, { branchId: DEMO_IDS.kalyanpur })).toEqual([]);
    expect(await getStaff(db, adminGeeta, DEMO_IDS.teacherCommerce)).toBeNull();
  });

  it("audit log is filtered to the caller's branches", async () => {
    const mine = await listAudit(db, adminGeeta);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((r) => r.branchId === DEMO_IDS.geeta)).toBe(true);
    expect(await listAudit(db, adminGeeta, { branchId: DEMO_IDS.kalyanpur })).toEqual([]);
    const all = await listAudit(db, owner);
    expect(new Set(all.map((r) => r.branchId)).size).toBeGreaterThan(1);
  });

  it("branch admin cannot write to another branch or touch foreign staff", async () => {
    await expect(updateBranch(db, adminGeeta, DEMO_IDS.geeta, { name: "X", code: "GN", address: "", phone: "", receiptPrefix: "" })).rejects.toThrow(AuthzError);
    await expect(createBranch(db, adminGeeta, { name: "Rogue", code: "RG", address: "", phone: "", receiptPrefix: "" })).rejects.toThrow(AuthzError);
    await expect(setBranchActive(db, adminGeeta, DEMO_IDS.kalyanpur, false)).rejects.toThrow(AuthzError);
    await expect(
      createStaff(db, adminGeeta, { name: "Sneak", role: "teacher", phone: "9111111111", email: "", branchIds: [DEMO_IDS.kalyanpur], password: "longenough1" }),
    ).rejects.toThrow(AuthzError);
    await expect(setStaffActive(db, adminGeeta, DEMO_IDS.teacherCommerce, false)).rejects.toThrow(UserError);
    await expect(resetStaffPassword(db, adminGeeta, DEMO_IDS.teacherCommerce, "newpassword1")).rejects.toThrow(UserError);
    await expect(
      updateStaff(db, adminGeeta, DEMO_IDS.teacherCommerce, { name: "Hijack", role: "teacher", phone: "9000000013", email: "", branchIds: [DEMO_IDS.geeta] }),
    ).rejects.toThrow(UserError);
    const [row] = await db.select().from(s.users).where(eq(s.users.id, DEMO_IDS.teacherCommerce));
    expect(row.name).toBe("Demo Teacher Commerce");
    expect(row.active).toBe(true);
  });

  it("branch admin cannot create a branch admin or manage another admin", async () => {
    await expect(
      createStaff(db, adminGeeta, { name: "Boss", role: "branch_admin", phone: "9222222222", email: "", branchIds: [DEMO_IDS.geeta], password: "longenough1" }),
    ).rejects.toThrow(AuthzError);
  });

  it("branch admin can create a teacher in their own branch only", async () => {
    const t = await createStaff(db, adminGeeta, { name: "New Teacher", role: "teacher", phone: "98765 43210", email: "New@Test.in", branchIds: [DEMO_IDS.geeta], password: "longenough1" });
    expect(t.phone).toBe("9876543210");
    expect(t.email).toBe("new@test.in");
    expect((await listStaff(db, adminKalyanpur)).some((x) => x.id === t.id)).toBe(false);
    expect((await listStaff(db, adminGeeta)).some((x) => x.id === t.id)).toBe(true);
  });

  it("updating a multi-branch teacher keeps memberships outside the caller scope", async () => {
    await updateStaff(db, adminGeeta, DEMO_IDS.teacherPhysics, { name: "Demo Teacher Physics", role: "teacher", phone: "9000000012", email: "teacher.physics@demo.gauravclasses.test", branchIds: [DEMO_IDS.geeta] });
    const full = (await listStaff(db, owner)).find((x) => x.id === DEMO_IDS.teacherPhysics)!;
    expect(full.branches.map((b) => b.name).sort()).toEqual(["Geeta Nagar", "Kakadeo"]);
  });

  it("scope helpers", () => {
    expect(inScope(owner, DEMO_IDS.kakadeo)).toBe(true);
    expect(inScope(adminGeeta, DEMO_IDS.kakadeo)).toBe(false);
    expect(narrow(owner, DEMO_IDS.kakadeo).branchIds).toEqual([DEMO_IDS.kakadeo]);
    expect(narrow(adminGeeta, DEMO_IDS.kakadeo)).toBe(adminGeeta);
  });

  it("super admin can create and deactivate branches; duplicate code rejected", async () => {
    const b = await createBranch(db, owner, { name: "Swaroop Nagar", code: "SN", address: "x", phone: "", receiptPrefix: "SN" });
    await expect(createBranch(db, owner, { name: "Dup", code: "SN", address: "", phone: "", receiptPrefix: "" })).rejects.toThrow(UserError);
    await setBranchActive(db, owner, b.id, false);
    expect((await listBranches(db, owner, { includeInactive: false })).some((x) => x.id === b.id)).toBe(false);
  });
});

describe("role guard: a student cannot hit admin routes", () => {
  const adminPaths = ["/dashboard", "/branches", "/branches/abc", "/staff", "/staff/new", "/audit"];
  it.each(["student", "parent", "teacher"] as Role[])("%s is denied every admin route", (role) => {
    for (const p of adminPaths) expect(canAccessPath(role, p)).toBe(false);
  });
  it("students and parents may use the portal only", () => {
    expect(canAccessPath("student", "/portal")).toBe(true);
    expect(canAccessPath("parent", "/portal")).toBe(true);
  });
  it("admins reach admin routes but not the portal", () => {
    for (const p of adminPaths) expect(canAccessPath("super_admin", p)).toBe(true);
    expect(canAccessPath("branch_admin", "/staff")).toBe(true);
    expect(canAccessPath("branch_admin", "/portal")).toBe(false);
  });
  it("unknown protected paths and prefix tricks are denied", () => {
    expect(canAccessPath("super_admin", "/nonexistent")).toBe(false);
    expect(canAccessPath("student", "/dashboardx")).toBe(false);
    expect(canAccessPath(null, "/dashboard")).toBe(false);
  });
  it("only the super admin can manage branches", () => {
    expect(can("branch_admin", "branches.manage")).toBe(false);
    expect(can("super_admin", "branches.manage")).toBe(true);
  });
  it("every role is known and every route rule maps to a real permission", () => {
    expect(ROLES).toHaveLength(5);
    for (const r of ROUTE_RULES) expect(PERMISSIONS[r.perm]).toBeDefined();
  });
});

describe("login and lockout", () => {
  it("accepts a seeded demo account by phone and by email", async () => {
    const a = await attemptLogin(db, { identifier: "90000 00021", password: DEMO_PASSWORD });
    expect(a.ok && a.user.role).toBe("student");
    const b = await attemptLogin(db, { identifier: "Owner@Demo.GauravClasses.test", password: DEMO_PASSWORD });
    expect(b.ok && b.user.role).toBe("super_admin");
  });

  it("rejects wrong passwords and unknown users with the same message", async () => {
    const a = await attemptLogin(db, { identifier: "9000000022", password: "wrong-password" });
    const b = await attemptLogin(db, { identifier: "9999999999", password: "wrong-password" });
    expect(a).toEqual(b);
    expect(a.ok).toBe(false);
  });

  it("locks the account after repeated failures, even for the right password", async () => {
    const phone = "9000000014";
    for (let i = 0; i < LOCKOUT_THRESHOLD; i++) {
      const r = await attemptLogin(db, { identifier: phone, password: "bad-password" });
      expect(r.ok).toBe(false);
    }
    const locked = await attemptLogin(db, { identifier: phone, password: DEMO_PASSWORD });
    expect(locked.ok).toBe(false);
    expect(!locked.ok && locked.locked).toBe(true);
    const [row] = await db.select().from(s.users).where(eq(s.users.id, DEMO_IDS.teacherEnglish));
    expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
    const events = await db.select().from(s.auditLog).where(eq(s.auditLog.entityId, DEMO_IDS.teacherEnglish));
    expect(events.map((e) => e.action)).toContain("auth.account_locked");
  });

  it("the lock expires and a correct login clears the failure counter", async () => {
    await db.update(s.users).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(s.users.id, DEMO_IDS.teacherEnglish));
    const ok = await attemptLogin(db, { identifier: "9000000014", password: DEMO_PASSWORD });
    expect(ok.ok).toBe(true);
    const [row] = await db.select().from(s.users).where(eq(s.users.id, DEMO_IDS.teacherEnglish));
    expect(row.failedLogins).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  it("failures below the threshold do not lock; success resets them", async () => {
    for (let i = 0; i < LOCKOUT_THRESHOLD - 1; i++) await attemptLogin(db, { identifier: "9000000013", password: "nope" });
    expect((await attemptLogin(db, { identifier: "9000000013", password: DEMO_PASSWORD })).ok).toBe(true);
    const [row] = await db.select().from(s.users).where(eq(s.users.id, DEMO_IDS.teacherCommerce));
    expect(row.failedLogins).toBe(0);
  });

  it("deactivated accounts cannot sign in and password reset unlocks + invalidates sessions", async () => {
    await setStaffActive(db, owner, DEMO_IDS.teacherMath, false);
    expect((await attemptLogin(db, { identifier: "9000000011", password: DEMO_PASSWORD })).ok).toBe(false);
    expect(await loadAuthedUser(db, DEMO_IDS.teacherMath)).toBeNull();
    await setStaffActive(db, owner, DEMO_IDS.teacherMath, true);
    const before = (await loadAuthedUser(db, DEMO_IDS.teacherMath))!.sessionVersion;
    await resetStaffPassword(db, owner, DEMO_IDS.teacherMath, "brandnewpass1");
    expect((await loadAuthedUser(db, DEMO_IDS.teacherMath))!.sessionVersion).toBe(before + 1);
    expect((await attemptLogin(db, { identifier: "9000000011", password: "brandnewpass1" })).ok).toBe(true);
  });

  it("rejects malformed identifiers", async () => {
    expect((await attemptLogin(db, { identifier: "abc", password: "x" })).ok).toBe(false);
  });

  it("super admin cannot deactivate themselves", async () => {
    await expect(setStaffActive(db, owner, DEMO_IDS.owner, false)).rejects.toThrow(UserError);
  });
});

describe("phone normalisation", () => {
  it("handles prefixes and rejects junk", () => {
    expect(normalizePhone("+91 98765-43210")).toBe("9876543210");
    expect(normalizePhone("09876543210")).toBe("9876543210");
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone("5876543210")).toBeNull();
  });
});

describe("branch staff counts", () => {
  it("counts admins and teachers per branch", async () => {
    const fresh = await createTestDb("multi");
    const rows = await listBranches(fresh, owner);
    const by = Object.fromEntries(rows.map((r) => [r.code, r.staffCount]));
    expect(by.GN).toBe(3); // admin + maths + physics
    expect(by.KP).toBe(2); // admin + commerce
    expect(by.KD).toBe(2); // physics + english
  });
});
