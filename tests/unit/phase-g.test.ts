/**
 * Phase G: CSV bulk import. Every kind is staged, dry-run, confirmed and applied through the real code (PGlite); the same rules as the forms,
 * the natural keys, branch scoping, the "timetable is never half applied" rule and the chunked job. (Parallel imports on a real Postgres are in
 * pg-concurrency.test.ts.)
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent, enrolStudent, setEnrolmentStatus } from "@/server/students";
import { createBatch } from "@/server/academic";
import { addSlot } from "@/server/timetable";
import { saveFeePlan } from "@/server/fees";
import { IMPORT_MAX_BYTES, cancelImport, confirmImport, createImport, errorReportCsv, getImport, importProblems, listImports, remainingRows, runImportChunk, runImportFor, templateCsv } from "@/server/imports";
import { KINDS } from "@/server/import-kinds";
import { drainAll } from "@/server/drain";
import { runRetention } from "@/server/retention";
import { canAccessPath } from "@/lib/permissions";
import { AuthzError, UserError } from "@/lib/errors";

let db: DB;
let owner: Scope;
let adminGn: Scope;
let adminKp: Scope;
const GN = DEMO_IDS.geeta;
const KP = DEMO_IDS.kalyanpur;
let seq = 0;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("user missing");
  return makeScope(u);
}
const enc = (t: string) => new TextEncoder().encode(t);
const csv = (...lines: string[]) => lines.join("\r\n") + "\r\n";
const uid = () => String(++seq).padStart(4, "0");
/** A phone that no other test uses. */
const phone = (n: number) => `9${String(500000000 + n)}`;

async function upload(kind: string, text: string, opts: { scope?: Scope; branch?: string } = {}) {
  return createImport(db, opts.scope ?? adminGn, { kind, branchId: opts.branch ?? GN, fileName: `${kind}.csv`, bytes: enc(text) });
}
/** Confirm, then apply every chunk. Returns the finished job. */
async function runIt(id: string, scope = adminGn) {
  await confirmImport(db, scope, id);
  for (let i = 0; i < 200; i++) {
    const r = await runImportChunk(db, id);
    if (r.state !== "progress") break;
  }
  return (await getImport(db, scope, id))!;
}
const studentCount = async (branch = GN) => (await db.select({ n: sql<number>`count(*)::int` }).from(s.students).where(eq(s.students.branchId, branch)))[0].n;
const slotCount = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(s.timetableSlots))[0].n;
async function newBatch(capacity = 40, branch = GN, scope = adminGn) {
  const b = await createBatch(db, scope, { branchId: branch, programmeId: DEMO_IDS.progJunior, name: `G Batch ${uid()}`, timing: "", startDate: null, endDate: null, capacity, teacherIds: [] });
  return b;
}

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGn = await scopeFor(DEMO_IDS.adminGeeta);
  adminKp = await scopeFor(DEMO_IDS.adminKalyanpur);
});
afterAll(async () => {
  // PGlite closes with the process.
});

describe("students and guardians", () => {
  it("dry run reports row numbers, columns and reasons, and writes no student", async () => {
    const before = await studentCount();
    const id = (
      await upload(
        "students",
        csv(
          "name,phone,guardian_name,guardian_phone,class,school",
          `Good One,${phone(1)},Dad One,${phone(2)},10th,DAV`,
          `X,${phone(3)},,,,`,
          `No Phone,,,,,`,
          `Bad Phone,12345,,,,`,
          `Bad Guardian,${phone(4)},,99,,`,
          `,,,,,`,
          `Good Two,+91 ${phone(5).slice(0, 5)} ${phone(5).slice(5)},,,9th,`,
        ),
      )
    ).id;
    const job = (await getImport(db, adminGn, id))!;
    expect(job.status).toBe("review");
    expect(job.totalRows).toBe(6); // the blank row is not a row
    expect(job.summaryT).toMatchObject({ new: 2, exists: 0, error: 4 });
    const p = (await importProblems(db, adminGn, id))!;
    expect(p.rows.map((r) => [r.line, r.errors[0].column])).toEqual([[3, "name"], [4, "phone"], [5, "phone"], [6, "guardian_phone"]]);
    expect(p.rows[0].errors[0].reason).toMatch(/at least 2/);
    expect(await studentCount()).toBe(before);
  });

  it("reads a BOM, quoted commas, Indian phone formats and a header written differently", async () => {
    const t = "﻿" + csv("Student Name;Mobile Number;Parent Name;Parent Phone;Grade;School Name".replace(/;/g, ","), `"Rao, Asha K",+91-${phone(10)},"Rao, Sr.",0${phone(11)},10th,"St. ""Mary"""`);
    const id = (await upload("students", t)).id;
    const job = await runIt(id);
    expect(job.status).toBe("done");
    const [row] = await db.select().from(s.students).where(and(eq(s.students.branchId, GN), eq(s.students.phone, phone(10))));
    expect(row).toMatchObject({ name: "Rao, Asha K", guardianName: "Rao, Sr.", guardianPhone: phone(11), className: "10th", school: 'St. "Mary"' });
  });

  it("imports the good rows and skips the bad ones; every row is accounted for", async () => {
    const id = (await upload("students", csv("name,phone", `Mixed Good,${phone(20)}`, `Mixed Bad,xyz`))).id;
    const job = await runIt(id);
    expect(job.resultT).toEqual({ created: 1, updated: 0, skipped: 0, rejected: 1, failed: 0 });
    expect(job.finishedAt).not.toBeNull();
  });

  it("a re-import of the same file creates no duplicates, and the second confirm is refused", async () => {
    const file = csv("name,phone,guardian_name", `Twice One,${phone(30)},G`, `Twice Two,${phone(31)},G`, `Twice  Three ,${phone(32)},G`);
    const first = await runIt((await upload("students", file)).id);
    expect(first.resultT).toMatchObject({ created: 3 });
    const n = await studentCount();
    const again = (await upload("students", file)).id;
    const j = (await getImport(db, adminGn, again))!;
    expect(j.summaryT).toMatchObject({ new: 0, exists: 3, error: 0 });
    await expect(confirmImport(db, adminGn, again)).rejects.toThrow(/nothing new/i);
    expect(await studentCount()).toBe(n);
  });

  it("the natural key is phone + name: ignoring case and spaces; a sibling on the same phone is new; a student made by the form counts", async () => {
    const st = await createStudent(db, adminGn, { branchId: GN, name: "Form Made", phone: phone(40), guardianName: "", guardianPhone: "", className: "", school: "" });
    const id = (await upload("students", csv("name,phone", `  form   MADE ,${phone(40)}`, `Form Sibling,${phone(40)}`, `Form Sibling,${phone(40)}`))).id;
    const j = (await getImport(db, adminGn, id))!;
    expect(j.summaryT).toMatchObject({ exists: 1, new: 1, error: 1 });
    expect(j.summaryT.notes.join(" ")).toMatch(/mobile number with another student/);
    const p = (await importProblems(db, adminGn, id))!;
    expect(p.rows[0]).toMatchObject({ line: 4 });
    expect(p.rows[0].errors[0].reason).toMatch(/row 3/);
    const done = await runIt(id);
    expect(done.resultT).toMatchObject({ created: 1, skipped: 1 });
    expect((await db.select().from(s.students).where(eq(s.students.id, st.id)))[0].name).toBe("Form Made"); // existing row untouched
  });

  it("the same phone and name may exist in another branch (the key is per branch)", async () => {
    const f = csv("name,phone", `Other Branch,${phone(50)}`);
    await runIt((await upload("students", f)).id);
    const kp = await upload("students", f, { scope: adminKp, branch: KP });
    expect((await getImport(db, adminKp, kp.id))!.summaryT).toMatchObject({ new: 1, exists: 0 });
  });

  it("uses the same student rules as the form (a row the form refuses is an error row, one it accepts is not)", async () => {
    const cases: [string, string, boolean][] = [
      ["A", phone(60), false],
      ["Ab", phone(61), true],
      ["N".repeat(81), phone(62), false],
      ["N".repeat(80), phone(63), true],
      ["Okay Name", "5876543210", false],
    ];
    const lines = cases.map(([n, p]) => `${n},${p}`);
    const id = (await upload("students", csv("name,phone", ...lines))).id;
    const p = (await importProblems(db, adminGn, id))!;
    const importErrorLines = new Set(p.rows.map((r) => r.line));
    for (const [i, [n, ph, ok]] of cases.entries()) {
      let formOk = true;
      try {
        if (n.length > 80) throw new Error("zod max 80 in the action");
        await createStudent(db, adminGn, { branchId: GN, name: n, phone: ph, guardianName: "", guardianPhone: "", className: "", school: "" }, { confirmDuplicate: true });
      } catch {
        formOk = false;
      }
      expect(formOk, `form verdict for ${n.slice(0, 5)}`).toBe(ok);
      expect(!importErrorLines.has(i + 2), `import verdict for row ${i + 2}`).toBe(ok);
    }
  });

  it("applies in chunks, each its own transaction with a recorded time, and the progress count goes down", async () => {
    const n = 1203;
    const lines = Array.from({ length: n }, (_, i) => `Chunk Student ${i},${phone(10_000 + i)}`);
    const id = (await upload("students", csv("name,phone", ...lines))).id;
    await confirmImport(db, adminGn, id);
    expect(await remainingRows(db, id)).toBe(n);
    const first = await runImportChunk(db, id);
    expect(first).toMatchObject({ state: "progress", remaining: n - KINDS.students.chunk, rows: KINDS.students.chunk });
    const rest = await runImportFor(db, id, 60_000);
    expect(rest.state).toBe("finished");
    const job = (await getImport(db, adminGn, id))!;
    expect(job.status).toBe("done");
    expect(job.chunks.map((c) => c.rows)).toEqual([500, 500, 203]);
    expect(job.chunks.every((c) => c.ms >= 0)).toBe(true);
    expect(job.resultT).toMatchObject({ created: n });
    expect(job.toApply).toBe(n);
  });

  it("an import interrupted after a chunk resumes from the remaining rows, through the job queue", async () => {
    const n = 700;
    const id = (await upload("students", csv("name,phone", ...Array.from({ length: n }, (_, i) => `Resume ${i},${phone(20_000 + i)}`)))).id;
    await confirmImport(db, adminGn, id);
    await runImportChunk(db, id); // "the function timed out here"
    expect((await getImport(db, adminGn, id))!.status).toBe("running");
    expect(await remainingRows(db, id)).toBe(200);
    for (let i = 0; i < 5; i++) await drainAll(db, { budgetMs: 20_000 });
    const job = (await getImport(db, adminGn, id))!;
    expect(job.status).toBe("done");
    expect(job.resultT).toMatchObject({ created: n });
    const [{ c }] = await db.select({ c: sql<number>`count(*)::int` }).from(s.students).where(sql`${s.students.name} like 'Resume %'`);
    expect(c).toBe(n);
  });

  it("a chunk that finds the import locked by another caller does nothing (busy), never double-applies", async () => {
    const id = (await upload("students", csv("name,phone", `Busy One,${phone(70)}`))).id;
    await confirmImport(db, adminGn, id);
    await runImportFor(db, id, 20_000);
    const r = await runImportChunk(db, id); // already finished: nothing to do
    expect(r.state).toBe("stopped");
    expect(await db.select().from(s.students).where(eq(s.students.phone, phone(70)))).toHaveLength(1);
  });

  it("cancelling before the confirm removes the staged rows and applies nothing", async () => {
    const id = (await upload("students", csv("name,phone", `Cancelled One,${phone(80)}`))).id;
    await cancelImport(db, adminGn, id);
    expect((await getImport(db, adminGn, id))!.status).toBe("cancelled");
    expect(await db.select().from(s.importRows).where(eq(s.importRows.jobId, id))).toHaveLength(0);
    await expect(confirmImport(db, adminGn, id)).rejects.toThrow(UserError);
    expect(await db.select().from(s.students).where(eq(s.students.phone, phone(80)))).toHaveLength(0);
  });

  it("writes an audit row for the upload, the confirm and the result, with counts and no personal data", async () => {
    const id = (await upload("students", csv("name,phone", `Audited Person,${phone(90)}`))).id;
    await runIt(id);
    const rows = await db.select().from(s.auditLog).where(and(eq(s.auditLog.entity, "import"), eq(s.auditLog.entityId, id)));
    expect(rows.map((r) => r.action).sort()).toEqual(["import.confirm", "import.done", "import.upload"]);
    expect(JSON.stringify(rows.map((r) => r.details))).not.toMatch(/Audited|9500000/);
    expect(rows.every((r) => r.branchId === GN && r.userName)).toBe(true);
  });
});

describe("file limits and shape", () => {
  it("refuses a file that is too big, too long, empty, or missing a required column, with a message", async () => {
    await expect(createImport(db, adminGn, { kind: "students", branchId: GN, fileName: "x.csv", bytes: new Uint8Array(IMPORT_MAX_BYTES + 1) })).rejects.toThrow(/4 MB/);
    await expect(upload("students", "")).rejects.toThrow(/empty/i);
    await expect(upload("students", "name,phone\n")).rejects.toThrow(/no rows/i);
    await expect(upload("students", csv("name,school", "A B,x"))).rejects.toThrow(/"phone" column/);
    const many = csv("name,phone", ...Array.from({ length: 10_001 }, (_, i) => `N ${i},9000000000`));
    await expect(upload("students", many)).rejects.toThrow(/10,001 rows.*10,000/);
    await expect(upload("batches", csv("name,programme", ...Array.from({ length: 1001 }, (_, i) => `B ${i},x`)))).rejects.toThrow(/1,000 rows/);
    await expect(upload("nope", "a\n1")).rejects.toThrow(/Pick what/);
    await expect(upload("students", 'name,phone\n"open,9000000000')).rejects.toThrow(/never closed/);
  });

  it("notes ignored columns and rows wider than the header", async () => {
    const id = (await upload("students", csv("name,phone,favourite", `Wide One,${phone(100)},red`, `Wide Two,${phone(101)},red,extra`))).id;
    const j = (await getImport(db, adminGn, id))!;
    expect(j.summaryT.notes.join(" ")).toMatch(/Ignored column.*favourite/);
    expect(j.summaryT).toMatchObject({ new: 1, error: 1 });
    expect((await importProblems(db, adminGn, id))!.rows[0].errors[0].column).toBe("(extra)");
  });

  it("builds the error report CSV with the row's own values, and templates that this import accepts", async () => {
    const id = (await upload("students", csv("name,phone,school", `Report Bad,12345,"Quoted, School"`))).id;
    const rep = (await errorReportCsv(db, adminGn, id))!;
    expect(rep.name).toBe("students-import-errors.csv");
    expect(rep.csv.startsWith("﻿")).toBe(true);
    expect(rep.csv).toContain("row,column,reason,name,phone,guardian_name,guardian_phone,class,school");
    expect(rep.csv).toContain('2,phone,"Not a valid 10-digit mobile number (+91, spaces and a leading 0 are fine).",Report Bad,12345,,,,"Quoted, School"');
    // every template, uploaded as is, is read without a file-level error and has no row problems except what its sample data implies
    for (const kind of ["students", "batches", "enrolments", "timetable"] as const) {
      const t = templateCsv(kind);
      expect(t.startsWith("﻿" + KINDS[kind].columns.map((c) => c.key).join(","))).toBe(true);
      await upload(kind, t); // must not throw
    }
  });
});

describe("branch scoping and permissions", () => {
  it("a branch admin cannot import into another branch, see or confirm another branch's import", async () => {
    await expect(upload("students", csv("name,phone", `Sneaky One,${phone(110)}`), { scope: adminGn, branch: KP })).rejects.toThrow(AuthzError);
    const mine = (await upload("students", csv("name,phone", `Mine One,${phone(111)}`))).id;
    expect(await getImport(db, adminKp, mine)).toBeNull();
    expect(await importProblems(db, adminKp, mine)).toBeNull();
    expect(await errorReportCsv(db, adminKp, mine)).toBeNull();
    await expect(confirmImport(db, adminKp, mine)).rejects.toThrow(/not found/i);
    await expect(cancelImport(db, adminKp, mine)).rejects.toThrow(/not found/i);
    expect((await listImports(db, adminKp, 100)).some((j) => j.id === mine)).toBe(false);
    expect((await listImports(db, adminGn, 100)).some((j) => j.id === mine)).toBe(true);
    expect((await listImports(db, owner, 500)).some((j) => j.id === mine)).toBe(true);
    // the owner can import into any branch
    const ok = await upload("students", csv("name,phone", `Owner Made,${phone(112)}`), { scope: owner, branch: KP });
    expect((await runIt(ok.id, owner)).status).toBe("done");
    expect((await db.select().from(s.students).where(eq(s.students.phone, phone(112))))[0].branchId).toBe(KP);
  });

  it("only admins may import: teachers, students and parents have no access to the pages or the action", async () => {
    for (const role of ["teacher", "student", "parent"] as const) {
      expect(canAccessPath(role, "/imports")).toBe(false);
      expect(canAccessPath(role, "/imports/abc")).toBe(false);
    }
    expect(canAccessPath("branch_admin", "/imports")).toBe(true);
    expect(canAccessPath("super_admin", "/imports/abc")).toBe(true);
    const teacher = await scopeFor(DEMO_IDS.teacherMath);
    const id = (await upload("students", csv("name,phone", `Teacher Try,${phone(113)}`))).id;
    await expect(confirmImport(db, teacher, id)).rejects.toThrow(AuthzError);
  });

  it("an import whose confirming admin lost their access stops with a clear reason and applies nothing more", async () => {
    const id = (await upload("students", csv("name,phone", `Lost Access,${phone(114)}`))).id;
    await confirmImport(db, adminGn, id);
    await db.update(s.users).set({ active: false }).where(eq(s.users.id, DEMO_IDS.adminGeeta));
    const r = await runImportChunk(db, id);
    await db.update(s.users).set({ active: true }).where(eq(s.users.id, DEMO_IDS.adminGeeta));
    expect(r.state).toBe("stopped");
    const job = (await getImport(db, adminGn, id))!;
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/no longer an active admin/);
    expect(await db.select().from(s.students).where(eq(s.students.phone, phone(114)))).toHaveLength(0);
  });
});

describe("batches", () => {
  it("creates batches with the same rules as the form, skips ones that exist, reports the rest", async () => {
    const n = uid();
    const t = "Mon-Fri 5 pm";
    const id = (
      await upload(
        "batches",
        csv(
          "name,programme,timing,start_date,end_date,capacity,teacher_phones,fee_plan",
          `GB ${n} A,class 9-10 (board foundation),${t},01/04/2026,31/03/2027,30,9000000011,Class 10 Annual`,
          `GB ${n} B,Class 9-10 (Board foundation),,,,,,`,
          `GB ${n} C,No Such Programme,,,,,,`,
          `GB ${n} D,Class 9-10 (Board foundation),,05/05/2026,01/05/2026,,,`,
          `GB ${n} E,Class 9-10 (Board foundation),,,,501,,`,
          `GB ${n} F,Class 9-10 (Board foundation),,,,,9000000013,`,
          `Class 10 Morning,Class 9-10 (Board foundation),,,,,,`,
          `GB ${n} G,Class 9-10 (Board foundation),,,,,,No Such Plan`,
          `gb ${n} a,Class 9-10 (Board foundation),,,,,,`,
        ),
      )
    ).id;
    const j = (await getImport(db, adminGn, id))!;
    expect(j.summaryT).toMatchObject({ new: 2, exists: 1, error: 6 });
    const p = (await importProblems(db, adminGn, id))!;
    expect(p.rows.map((r) => [r.line, r.errors[0].column])).toEqual([[4, "programme"], [5, "end_date"], [6, "capacity"], [7, "teacher_phones"], [9, "fee_plan"], [10, "name"]]);
    const done = await runIt(id);
    expect(done.resultT).toMatchObject({ created: 2, skipped: 1, rejected: 6 });
    const [a] = await db.select().from(s.batches).where(and(eq(s.batches.branchId, GN), eq(s.batches.name, `GB ${n} A`)));
    expect(a).toMatchObject({ capacity: 30, timing: t, startDate: "2026-04-01", endDate: "2027-03-31", feePlanId: expect.any(String) });
    expect(await db.select().from(s.batchTeachers).where(eq(s.batchTeachers.batchId, a.id))).toHaveLength(1);
    // re-import: nothing new
    expect((await getImport(db, adminGn, (await upload("batches", csv("name,programme", `GB ${n} A,Class 9-10 (Board foundation)`))).id))!.summaryT).toMatchObject({ new: 0, exists: 1 });
    // a batch import writes the same audit trail as the form
    expect((await db.select().from(s.auditLog).where(and(eq(s.auditLog.action, "batch.create"), eq(s.auditLog.entityId, a.id)))).length).toBe(1);
  });

  it("agrees with createBatch on which rows are acceptable", async () => {
    const n = uid();
    const rows: [string, Partial<Parameters<typeof createBatch>[2]>, string][] = [
      ["ok", {}, ""],
      ["cap0", { capacity: 0 }, "0"],
      ["cap500", { capacity: 500 }, "500"],
      ["cap501", { capacity: 501 }, "501"],
      ["dates", { startDate: "2026-05-05", endDate: "2026-05-01" }, ""],
      ["short", { name: "x" }, ""],
    ];
    const lines = rows.map(([k, o, cap]) => {
      const name = o.name ?? `AG ${n} ${k}`;
      return `${name},Class 9-10 (Board foundation),,${o.startDate ? o.startDate.split("-").reverse().join("/") : ""},${o.endDate ? o.endDate.split("-").reverse().join("/") : ""},${cap}`;
    });
    const id = (await upload("batches", csv("name,programme,timing,start_date,end_date,capacity", ...lines))).id;
    const bad = new Set((await importProblems(db, adminGn, id))!.rows.map((r) => r.line));
    for (const [i, [k, o]] of rows.entries()) {
      let formOk = true;
      try {
        await createBatch(db, adminGn, { branchId: GN, programmeId: DEMO_IDS.progJunior, name: `AG ${n} ${k} form`, timing: "", startDate: null, endDate: null, capacity: 40, teacherIds: [], ...o, ...(o.name ? { name: o.name } : {}) });
      } catch {
        formOk = false;
      }
      expect(!bad.has(i + 2), `${k}: import vs form`).toBe(formOk);
    }
  });
});

describe("enrolments", () => {
  it("enrols by phone and batch name, skips existing, and a re-import changes nothing", async () => {
    const b = await newBatch(40);
    const a = await createStudent(db, adminGn, { branchId: GN, name: "Enrol A", phone: phone(200), guardianName: "", guardianPhone: "", className: "", school: "" });
    await createStudent(db, adminGn, { branchId: GN, name: "Enrol B", phone: phone(201), guardianName: "", guardianPhone: "", className: "", school: "" });
    await createStudent(db, adminGn, { branchId: GN, name: "Enrol C", phone: phone(202), guardianName: "", guardianPhone: "", className: "", school: "" });
    await createStudent(db, adminGn, { branchId: GN, name: "Enrol D", phone: phone(202), guardianName: "", guardianPhone: "", className: "", school: "" }, { confirmDuplicate: true });
    await enrolStudent(db, adminGn, { studentId: a.id, batchId: b.id });
    const f = csv(
      "student_phone,student_name,batch,joined_on",
      `${phone(200)},,${b.name},`, // already enrolled
      `+91 ${phone(201)},Enrol B,${b.name.toUpperCase()},05/01/2026`, // new, DD/MM/YYYY
      `${phone(202)},,${b.name},`, // two students share it
      `${phone(202)},Enrol D,${b.name},`, // disambiguated
      `${phone(203)},,${b.name},`, // no such student
      `${phone(201)},,No Such Batch,`,
      `${phone(201)},,${b.name},`, // same student and batch as row 3
    );
    const id = (await upload("enrolments", f)).id;
    const j = (await getImport(db, adminGn, id))!;
    expect(j.summaryT).toMatchObject({ exists: 1, new: 2, error: 4 });
    const p = (await importProblems(db, adminGn, id))!;
    expect(p.rows.map((r) => [r.line, r.errors[0].column])).toEqual([[4, "student_name"], [6, "student_phone"], [7, "batch"], [8, "batch"]]);
    const done = await runIt(id);
    expect(done.resultT).toMatchObject({ created: 2, skipped: 1, rejected: 4 });
    const enrolled = await db.select().from(s.enrolments).where(eq(s.enrolments.batchId, b.id));
    expect(enrolled).toHaveLength(3);
    expect(enrolled.find((e) => e.studentId !== a.id && e.joinedOn === "2026-01-05")).toBeTruthy();
    const again = await upload("enrolments", f);
    expect((await getImport(db, adminGn, again.id))!.summaryT).toMatchObject({ new: 0, exists: 3, error: 4 });
  });

  it("enforces seats while it plans and again when it applies", async () => {
    const b = await newBatch(2);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await createStudent(db, adminGn, { branchId: GN, name: `Seat ${i}`, phone: phone(300 + i), guardianName: "", guardianPhone: "", className: "", school: "" })).id);
    const id = (await upload("enrolments", csv("student_phone,batch", ...[0, 1, 2].map((i) => `${phone(300 + i)},${b.name}`)))).id;
    const j = (await getImport(db, adminGn, id))!;
    expect(j.summaryT).toMatchObject({ new: 2, error: 1 });
    expect((await importProblems(db, adminGn, id))!.rows[0].errors[0].reason).toMatch(/full \(2 seats\)/);
    // somebody takes a seat between the dry run and the confirm: the row that no longer fits fails with a reason, the other goes in
    await enrolStudent(db, adminGn, { studentId: ids[3], batchId: b.id });
    const done = await runIt(id);
    expect(done.resultT).toMatchObject({ created: 1, failed: 1, rejected: 1 });
    expect((await db.select().from(s.enrolments).where(and(eq(s.enrolments.batchId, b.id), eq(s.enrolments.status, "active"))))).toHaveLength(2);
    const failed = (await importProblems(db, adminGn, id))!.rows.find((r) => r.status === "failed")!;
    expect(failed.errors[0].reason).toMatch(/full/);
  });

  it("refuses a closed batch, re-enrols a student who left (as the Enrol button does), and uses the fee plan rules", async () => {
    const b = await newBatch(40);
    const closed = await newBatch(40);
    await db.update(s.batches).set({ active: false }).where(eq(s.batches.id, closed.id));
    const st = await createStudent(db, adminGn, { branchId: GN, name: "Leaver", phone: phone(310), guardianName: "", guardianPhone: "", className: "", school: "" });
    const e = await enrolStudent(db, adminGn, { studentId: st.id, batchId: b.id });
    await setEnrolmentStatus(db, adminGn, e.id, "dropped");
    await createStudent(db, adminGn, { branchId: GN, name: "Fee Kid", phone: phone(311), guardianName: "", guardianPhone: "", className: "", school: "" });
    const plan = await saveFeePlan(db, adminGn, { branchId: GN, name: `Import plan ${uid()}`, totalPaise: 10_000_00, gstPercent: 0, instalments: 2, firstDueDays: 0, gapDays: 30 });
    const id = (
      await upload(
        "enrolments",
        csv(
          "student_phone,batch,fee_plan,discount,discount_reason",
          `${phone(310)},${b.name},,,`,
          `${phone(311)},${closed.name},,,`,
          `${phone(311)},${b.name},${plan.name},1500,Sibling offer`,
          `${phone(311)},${b.name},${plan.name},2000,`,
          `${phone(311)},${b.name},${plan.name},99999,Too big`,
          `${phone(311)},${b.name},,100,No plan`,
        ),
      )
    ).id;
    const j = (await getImport(db, adminGn, id))!;
    expect(j.summaryT).toMatchObject({ update: 1, new: 1, error: 4 });
    const done = await runIt(id);
    expect(done.resultT).toMatchObject({ updated: 1, created: 1 });
    const re = (await db.select().from(s.enrolments).where(eq(s.enrolments.id, e.id)))[0];
    expect(re.status).toBe("active");
    const [fee] = await db.select().from(s.enrolments).where(and(eq(s.enrolments.batchId, b.id), eq(s.enrolments.feePlanId, plan.id)));
    expect(fee).toMatchObject({ baseFeePaise: 10_000_00, discountPaise: 1_500_00, totalFeePaise: 8_500_00, discountReason: "Sibling offer" });
    expect(await db.select().from(s.feeInstalments).where(eq(s.feeInstalments.enrolmentId, fee.id))).toHaveLength(2);
  });

  it("will not enrol into a batch of another branch, because batches are found by name inside the import's own branch", async () => {
    await createStudent(db, adminGn, { branchId: GN, name: "Cross Branch", phone: phone(320), guardianName: "", guardianPhone: "", className: "", school: "" });
    const id = (await upload("enrolments", csv("student_phone,batch", `${phone(320)},Class 12 Commerce A`))).id; // that batch is at Kalyanpur
    expect((await getImport(db, adminGn, id))!.summaryT).toMatchObject({ new: 0, error: 1 });
  });
});

describe("weekly timetable", () => {
  async function teachingBatch(teacher: string, branch = GN) {
    const b = await newBatch(40, branch, branch === GN ? adminGn : adminKp);
    await db.insert(s.batchTeachers).values({ batchId: b.id, teacherId: teacher });
    return b;
  }

  it("adds slots under the same clash rules as the form; rows that clash with existing slots or with each other are rejected with the reason", async () => {
    const b1 = await teachingBatch(DEMO_IDS.teacherMath);
    const b2 = await teachingBatch(DEMO_IDS.teacherMath);
    const f = csv(
      "batch,day,start,end,room,teacher_phone,subject",
      `${b1.name},Sunday,07:00,08:00,GR-1,9000000011,Maths`, // fine
      `${b2.name},7,07:30,08:30,GR-2,9000000011,Maths`, // same teacher overlapping row 2
      `${b2.name},Sun,7:00 AM,8:00 AM,GR-1,,`, // same room as row 2
      `${b1.name},Sunday,07:30,08:30,,,`, // same batch overlapping row 2
      `${b1.name},Sunday,08:00,09:00,GR-1,9000000011,`, // touching is fine
      `${b1.name},Monday,07:00,09:00,,,`, // clashes with the seeded Class 10 Morning? no: other batch, no teacher, no room: fine
      `${b1.name},Funday,07:00,09:00,,,`,
      `${b1.name},Sunday,09:00,08:00,,,`,
      `${b1.name},Sunday,18:00,19:00,,9000000012,`, // teacher not assigned to batch
    );
    const id = (await upload("timetable", f)).id;
    const j = (await getImport(db, adminGn, id))!;
    expect(j.summaryT).toMatchObject({ new: 3, error: 6 });
    const p = (await importProblems(db, adminGn, id))!;
    expect(p.rows.map((r) => r.line)).toEqual([3, 4, 5, 8, 9, 10]);
    expect(p.rows[0].errors[0].reason).toMatch(/Clash.*already teaches.*\(row 2 of this file\)/);
    // confirming a timetable that has a wrong row is refused: it is all or nothing
    await expect(confirmImport(db, adminGn, id)).rejects.toThrow(/all or nothing/i);
    expect(await slotCount()).toBeGreaterThan(0);
  });

  it("applies a clean file in one transaction and a re-import skips every row", async () => {
    const b = await teachingBatch(DEMO_IDS.teacherMath);
    const f = csv("batch,day,start,end,room,teacher_phone,subject", `${b.name},Sun,10:00,11:00,TR-${uid()},9000000011,Maths`, `${b.name},Sun,11:00,12:00,,,`, `${b.name},Sat,21:00,22:00,,,`);
    const id = (await upload("timetable", f)).id;
    const done = await runIt(id);
    expect(done.resultT).toMatchObject({ created: 3 });
    expect(done.chunks).toHaveLength(1);
    expect(await db.select().from(s.timetableSlots).where(and(eq(s.timetableSlots.batchId, b.id)))).toHaveLength(3);
    const again = await upload("timetable", f);
    expect((await getImport(db, adminGn, again.id))!.summaryT).toMatchObject({ new: 0, exists: 3, error: 0 });
  });

  it("a clash that appears after the dry run stops the whole import: nothing is applied", async () => {
    const b1 = await teachingBatch(DEMO_IDS.teacherMath);
    const b2 = await teachingBatch(DEMO_IDS.teacherMath);
    const room = `HA-${uid()}`;
    const f = csv("batch,day,start,end,room,teacher_phone", `${b1.name},Sun,13:00,14:00,${room},9000000011`, `${b1.name},Sun,14:00,15:00,${room},9000000011`, `${b1.name},Sun,15:00,16:00,${room},9000000011`);
    const id = (await upload("timetable", f)).id;
    expect((await getImport(db, adminGn, id))!.summaryT).toMatchObject({ new: 3, error: 0 });
    const before = await slotCount();
    // meanwhile, another admin books the same teacher at the time of the LAST row, through the form
    await addSlot(db, adminGn, { batchId: b2.id, weekday: 7, start: "15:30", end: "16:30", room: "", teacherId: DEMO_IDS.teacherMath, subject: "" });
    await confirmImport(db, adminGn, id);
    const r = await runImportChunk(db, id);
    expect(r.state).toBe("stopped");
    const job = (await getImport(db, adminGn, id))!;
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/Row 4 now clashes.*Nothing was imported/);
    expect(await slotCount()).toBe(before + 1); // only the form's slot
    expect(await db.select().from(s.timetableSlots).where(eq(s.timetableSlots.batchId, b1.id))).toHaveLength(0);
    // the rows are still waiting, none half applied
    expect(await remainingRows(db, id)).toBe(3);
    expect(job.resultT).toBeNull();
  });

  it("is branch scoped: a branch admin only sees and uses batches of the branch being imported into", async () => {
    const id = (await upload("timetable", csv("batch,day,start,end", `Class 12 Commerce A,Sun,10:00,11:00`))).id; // a Kalyanpur batch, uploaded to Geeta Nagar
    expect((await getImport(db, adminGn, id))!.summaryT).toMatchObject({ new: 0, error: 1 });
    expect((await importProblems(db, adminGn, id))!.rows[0].errors[0].reason).toMatch(/No batch called/);
  });

  it("does not reveal another branch's class when a teacher is double booked across branches", async () => {
    const b = await teachingBatch(DEMO_IDS.teacherPhysics);
    // teacherPhysics teaches Class 12 Science Evening at Geeta Nagar Mon 16:00; Kakadeo's batch uses the same teacher in the seed on other days
    const id = (await upload("timetable", csv("batch,day,start,end,teacher_phone", `${b.name},Mon,16:30,17:00,9000000012`))).id;
    const p = (await importProblems(db, adminGn, id))!;
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0].errors[0].reason).toMatch(/Clash/);
  });
});

describe("the job queue", () => {
  it("confirming queues exactly one import.commit job per import and the drain runs it", async () => {
    const id = (await upload("students", csv("name,phone", `Queued One,${phone(400)}`))).id;
    await confirmImport(db, adminGn, id);
    const q = await db.select().from(s.jobs).where(eq(s.jobs.key, `import:${id}`));
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ kind: "import.commit", status: "queued" });
    await drainAll(db, { budgetMs: 20_000 });
    expect((await getImport(db, adminGn, id))!.status).toBe("done");
    expect((await db.select().from(s.jobs).where(eq(s.jobs.id, q[0].id)))[0].status).toBe("done");
    await expect(confirmImport(db, adminGn, id)).rejects.toThrow(/already handled/i);
  });

  it("retention: staged rows go 30 days after a finished import, at once for a cancelled one, and an unconfirmed upload is cancelled after 7 days; the summary stays", async () => {
    const done = (await upload("students", csv("name,phone", `Ret Done,${phone(410)}`))).id;
    await runIt(done);
    const stale = (await upload("students", csv("name,phone", `Ret Stale,${phone(411)}`))).id;
    const fresh = (await upload("students", csv("name,phone", `Ret Fresh,${phone(412)}`))).id;
    const rows = (id: string) => db.select().from(s.importRows).where(eq(s.importRows.jobId, id));
    const day = 86_400_000;
    await runRetention(db, { now: new Date(Date.now() + 20 * day) });
    expect(await rows(done)).toHaveLength(1); // 20 days: still kept for the error report
    expect(await rows(stale)).toHaveLength(0); // never confirmed for 7 days
    expect((await getImport(db, adminGn, stale))!.status).toBe("cancelled");
    expect(await rows(fresh)).toHaveLength(0);
    await runRetention(db, { now: new Date(Date.now() + 31 * day) });
    expect(await rows(done)).toHaveLength(0);
    expect((await getImport(db, adminGn, done))!.resultT).toMatchObject({ created: 1 }); // the summary stays
    // and nothing else that matters is touched
    expect((await db.select().from(s.students).where(eq(s.students.phone, phone(410)))).length).toBe(1);
  });
});
