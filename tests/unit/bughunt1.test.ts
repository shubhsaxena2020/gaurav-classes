/** Bug-hunt round 1 regression tests (see docs/BUGHUNT-1.md). One describe per bug. */
import { describe, it, expect, beforeAll } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { getSheet, saveSheet } from "@/server/attendance";
import { closeCashDay, recordPayment, saveFeePlan } from "@/server/fees";
import { createStudent, enrolStudent } from "@/server/students";
import { createBatch } from "@/server/academic";
import { collectionsReport } from "@/server/reports";
import { UserError } from "@/lib/errors";
import { isRealDate, parseIstLocal } from "@/lib/money";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let teacherMath: Scope;
async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}
let counter = 0;
/** A fresh Geeta Nagar student enrolled with a Rs 1,000 single-instalment plan. */
async function freshEnrolment(scope: Scope, branchId: string, totalRupees = 1000) {
  counter++;
  const plan = await saveFeePlan(db, scope, { branchId, name: `BH plan ${counter}`, totalPaise: totalRupees * 100, gstPercent: 0, instalments: 1, firstDueDays: 0, gapDays: 30 });
  const batch = await createBatch(db, scope, { branchId, programmeId: DEMO_IDS.progJunior, name: `BH batch ${counter}`, timing: "", startDate: null, endDate: null, capacity: 50, teacherIds: [] });
  const st = await createStudent(db, scope, { branchId, name: `BH student ${counter}`, phone: `9${String(810000000 + counter)}`, guardianName: "", guardianPhone: "", className: "", school: "" });
  const enr = await enrolStudent(db, scope, { studentId: st.id, batchId: batch.id, fee: { feePlanId: plan.id, discountPaise: 0, discountReason: "" } });
  return { plan, batch, student: st, enrolmentId: enr.id };
}

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  teacherMath = await scopeFor(DEMO_IDS.teacherMath);
});

describe("BH-1 impossible calendar dates are refused with a message, not a database error", () => {
  it("isRealDate checks the calendar", () => {
    expect(isRealDate("2026-02-28")).toBe(true);
    expect(isRealDate("2028-02-29")).toBe(true);
    for (const bad of ["2026-02-31", "2026-02-29", "2026-04-31", "2026-13-01", "2026-00-10", "0000-01-01", "abc", ""]) expect(isRealDate(bad), bad).toBe(false);
  });
  it("attendance sheet", async () => {
    await expect(getSheet(db, teacherMath, DEMO_IDS.batchGnMaths10, "2026-02-31")).rejects.toBeInstanceOf(UserError);
    await expect(saveSheet(db, adminGeeta, DEMO_IDS.batchGnMaths10, "2026-02-31", { absentIds: [], lateIds: [] })).rejects.toBeInstanceOf(UserError);
  });
  it("payment date and cash close date", async () => {
    await expect(recordPayment(db, adminGeeta, { enrolmentId: (await freshEnrolment(adminGeeta, DEMO_IDS.geeta)).enrolmentId, amountPaise: 100, mode: "cash", receivedOn: "2026-02-31" })).rejects.toThrow(/valid date/);
    await expect(closeCashDay(db, adminGeeta, { branchId: DEMO_IDS.geeta, date: "2026-02-31", countedPaise: 0 })).rejects.toThrow(/valid date/);
  });
  it("fee report range", async () => {
    await expect(collectionsReport(db, adminGeeta, { from: "2026-02-31", to: "2026-03-05" })).rejects.toBeInstanceOf(UserError);
  });
});

describe("BH-2 a counted cash amount beyond the database range is refused with a message", () => {
  it("rejects an absurd drawer count instead of a 32-bit overflow", async () => {
    // parseRupees accepts up to 9 digits of rupees = 99,999,999,900 paise, far above a 32-bit integer.
    await expect(closeCashDay(db, adminGeeta, { branchId: DEMO_IDS.geeta, date: "2026-01-02", countedPaise: 99_999_999_900 })).rejects.toThrow(/cash you counted/);
  });
});

describe("BH-3 test window and publish times typed in India time", () => {
  it("parseIstLocal is IST and refuses impossible dates and times", () => {
    expect(parseIstLocal("2026-12-05T18:30")?.toISOString()).toBe("2026-12-05T13:00:00.000Z");
    for (const bad of ["2026-02-31T10:00", "2026-12-05T25:00", "2026-12-05T10:60", "2026-12-05 10:00", "", "2026-13-01T10:00"]) expect(parseIstLocal(bad), bad).toBeNull();
  });
});

describe("BH-7 a NUL character in a search box or URL is ignored, not a database error", () => {
  it("student, dues, fee-collect and question-bank searches", async () => {
    const { listStudents } = await import("@/server/students");
    const { listDues, searchFeeEnrolments } = await import("@/server/fees");
    const { listQuestions } = await import("@/server/tests");
    await expect(listStudents(db, adminGeeta, { q: "a\u0000b" })).resolves.toBeDefined();
    await expect(listStudents(db, adminGeeta, { q: "9000\u0000001" })).resolves.toBeDefined();
    await expect(listDues(db, adminGeeta, { q: "a\u0000" })).resolves.toBeDefined();
    await expect(searchFeeEnrolments(db, adminGeeta, "a\u0000b")).resolves.toBeDefined();
    await expect(listQuestions(db, teacherMath, { q: "x\u0000", chapter: "c\u0000" })).resolves.toBeDefined();
  });
});

describe("BH-9 post-login and 'back' redirects cannot be turned into an open redirect", () => {
  it("safeBack refuses backslash and control-character tricks that browsers read as //host", async () => {
    const { safeBack } = await import("@/lib/same-origin");
    expect(safeBack("/students?x=1", "/home")).toBe("/students?x=1");
    for (const evil of ["//evil.com", "/\\evil.com", "/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "https://evil.com", "evil.com", "/ok\\path", "/\u0000x"]) expect(safeBack(evil, "/home"), JSON.stringify(evil)).toBe("/home");
  });
});

describe("BH-10 dates shown to students use India's calendar day", () => {
  it("a note created at 01:00 IST on 1 April is dated 1 April, not 31 March (UTC)", async () => {
    const { todayIST } = await import("@/lib/money");
    expect(todayIST(new Date("2026-03-31T19:30:00Z"))).toBe("2026-04-01");
    expect(new Date("2026-03-31T19:30:00Z").toISOString().slice(0, 10)).toBe("2026-03-31"); // what the page used to show
  });
});

describe("BH-11 seeded demo PDFs are served by every server instance (they live in a real database, their bytes in per-instance memory)", () => {
  it("a fresh instance with an empty file store still serves the seeded notes", async () => {
    const { vi } = await import("vitest");
    vi.resetModules();
    delete (globalThis as unknown as Record<string, unknown>).__gcFiles; // what a cold server instance looks like
    const { readDemoFile } = await import("@/server/storage");
    for (const key of ["demo/algebra-notes.pdf", "demo/algebra-dpp.pdf", "demo/accounts-notes.pdf", "notes/demo/demo-private-formulas.pdf", "notes/demo/aarav-algebra-summary.pdf", "notes/demo/diya-geometry.pdf", "notes/demo/kabir-physics.pdf", "notes/demo/aarav-private.pdf"]) {
      const f = readDemoFile(key);
      expect(f, key).not.toBeNull();
      expect(f!.bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    }
    expect(readDemoFile("demo/not-a-seeded-file.pdf")).toBeNull();
  });
});
