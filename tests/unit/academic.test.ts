import { describe, it, expect, beforeAll } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { addSubject, createBatch, getBatch, listBatches, listProgrammes, saveProgramme, setBatchActive, updateBatch } from "@/server/academic";
import { DuplicatePhoneError, createStudent, enrolStudent, findDuplicatePhone, getStudent, listEnrolments, listStudents, setEnrolmentStatus, setStudentActive, updateStudent } from "@/server/students";
import { approveRequest, listPublicBatches, listPublicBranches, listRequests, rejectRequest, submitRegistration } from "@/server/admissions";
import { AuthzError, UserError } from "@/lib/errors";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}

const studentInput = (branchId: string, over: Partial<Parameters<typeof createStudent>[2]> = {}) => ({
  branchId,
  name: "Test Student",
  phone: "9111100001",
  guardianName: "",
  guardianPhone: "",
  className: "10",
  school: "",
  ...over,
});

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
});

describe("phase 2 acceptance: batch -> request -> approve -> enrolled", () => {
  it("runs the whole admission flow", async () => {
    const batch = await createBatch(db, adminGeeta, {
      branchId: DEMO_IDS.geeta,
      programmeId: DEMO_IDS.progJunior,
      name: "Class 9 Evening",
      timing: "Mon-Fri 5 PM",
      startDate: "2026-06-01",
      endDate: null,
      capacity: 2,
      teacherIds: [DEMO_IDS.teacherMath],
    });
    // The public form only offers open batches of active branches.
    expect((await listPublicBatches(db)).some((b) => b.id === batch.id)).toBe(true);
    expect((await listPublicBranches(db)).length).toBe(3);

    const req = await submitRegistration(db, { branchId: DEMO_IDS.geeta, batchId: batch.id, name: "Pooja Flow Test", phone: "98 7654 3210", guardianName: "G", guardianPhone: "", className: "9", school: "S", message: "" });
    // Nothing exists yet: a pending request creates no student.
    expect(await listStudents(db, adminGeeta, { q: "Pooja Flow" })).toEqual([]);
    const pending = await listRequests(db, adminGeeta, { status: "pending" });
    expect(pending.find((r) => r.id === req.id)?.phone).toBe("9876543210");

    const res = await approveRequest(db, adminGeeta, req.id);
    expect(res.enrolmentId).toBeTruthy();
    const [stu] = await listStudents(db, adminGeeta, { q: "Pooja Flow" });
    expect(stu.phone).toBe("9876543210");
    expect(stu.activeEnrolments).toBe(1);
    const enrolled = await listEnrolments(db, adminGeeta, { batchId: batch.id });
    expect(enrolled.map((e) => [e.studentName, e.status])).toEqual([["Pooja Flow Test", "active"]]);
    expect((await getBatch(db, adminGeeta, batch.id))!.enrolled).toBe(1);
    // Approved requests leave the pending queue and cannot be approved twice.
    expect((await listRequests(db, adminGeeta, { status: "pending" })).some((r) => r.id === req.id)).toBe(false);
    await expect(approveRequest(db, adminGeeta, req.id)).rejects.toThrow(UserError);
  });

  it("rejects requests for batches of another branch or closed batches", async () => {
    await expect(submitRegistration(db, { branchId: DEMO_IDS.geeta, batchId: DEMO_IDS.batchKpCommerce12, name: "Bad Request", phone: "9222200001", guardianName: "", guardianPhone: "", className: "", school: "", message: "" })).rejects.toThrow(UserError);
    await expect(submitRegistration(db, { branchId: DEMO_IDS.geeta, batchId: null, name: "X", phone: "123", guardianName: "", guardianPhone: "", className: "", school: "", message: "" })).rejects.toThrow(UserError);
  });

  it("a second pending request from the same phone in a branch is refused", async () => {
    const r = { branchId: DEMO_IDS.kakadeo, batchId: null, name: "Twice Twice", phone: "9333300001", guardianName: "", guardianPhone: "", className: "", school: "", message: "" };
    await submitRegistration(db, r);
    await expect(submitRegistration(db, r)).rejects.toThrow(UserError);
  });

  it("enrolment respects capacity and refuses duplicates", async () => {
    const b = await createBatch(db, adminKalyanpur, { branchId: DEMO_IDS.kalyanpur, programmeId: DEMO_IDS.progCommerce, name: "Tiny Batch", timing: "", startDate: null, endDate: null, capacity: 1, teacherIds: [] });
    const a = await createStudent(db, adminKalyanpur, studentInput(DEMO_IDS.kalyanpur, { name: "Cap One", phone: "9444400001" }));
    const c = await createStudent(db, adminKalyanpur, studentInput(DEMO_IDS.kalyanpur, { name: "Cap Two", phone: "9444400002" }));
    await enrolStudent(db, adminKalyanpur, { studentId: a.id, batchId: b.id });
    await expect(enrolStudent(db, adminKalyanpur, { studentId: a.id, batchId: b.id })).rejects.toThrow(/already enrolled/);
    await expect(enrolStudent(db, adminKalyanpur, { studentId: c.id, batchId: b.id })).rejects.toThrow(/full/);
    // Dropping frees the seat; the student can re-join later.
    const [e] = await listEnrolments(db, adminKalyanpur, { studentId: a.id });
    await setEnrolmentStatus(db, adminKalyanpur, e.id, "dropped");
    await enrolStudent(db, adminKalyanpur, { studentId: c.id, batchId: b.id });
    await expect(setEnrolmentStatus(db, adminKalyanpur, e.id, "active")).rejects.toThrow(/full/);
  });

  it("concurrent enrolments cannot oversell the last seat", async () => {
    const b = await createBatch(db, adminKalyanpur, { branchId: DEMO_IDS.kalyanpur, programmeId: DEMO_IDS.progCommerce, name: "Race Batch", timing: "", startDate: null, endDate: null, capacity: 2, teacherIds: [] });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await createStudent(db, adminKalyanpur, studentInput(DEMO_IDS.kalyanpur, { name: `Racer ${i}`, phone: `95555000${i}0` }))).id);
    const results = await Promise.allSettled(ids.map((studentId) => enrolStudent(db, adminKalyanpur, { studentId, batchId: b.id })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect((await getBatch(db, adminKalyanpur, b.id))!.enrolled).toBe(2);
  });
});

describe("duplicate phone warning", () => {
  it("warns on a repeated phone and allows it once confirmed", async () => {
    await createStudent(db, adminGeeta, studentInput(DEMO_IDS.geeta, { name: "First Sibling", phone: "9666600001" }));
    const err = await createStudent(db, adminGeeta, studentInput(DEMO_IDS.geeta, { name: "Second Sibling", phone: "96666 00001" })).catch((e) => e);
    expect(err).toBeInstanceOf(DuplicatePhoneError);
    expect((err as DuplicatePhoneError).matches.map((m) => m.name)).toEqual(["First Sibling"]);
    const ok = await createStudent(db, adminGeeta, studentInput(DEMO_IDS.geeta, { name: "Second Sibling", phone: "9666600001" }), { confirmDuplicate: true });
    expect(ok.name).toBe("Second Sibling");
    expect(await findDuplicatePhone(db, adminGeeta, "9666600001")).toHaveLength(2);
  });

  it("editing a phone to an existing one warns too; unchanged phones do not", async () => {
    const a = await createStudent(db, adminGeeta, studentInput(DEMO_IDS.geeta, { name: "Edit A", phone: "9666600011" }));
    await createStudent(db, adminGeeta, studentInput(DEMO_IDS.geeta, { name: "Edit B", phone: "9666600012" }));
    await expect(updateStudent(db, adminGeeta, a.id, studentInput(DEMO_IDS.geeta, { name: "Edit A", phone: "9666600012" }))).rejects.toBeInstanceOf(DuplicatePhoneError);
    await updateStudent(db, adminGeeta, a.id, studentInput(DEMO_IDS.geeta, { name: "Edit A renamed", phone: "9666600011" }));
  });

  it("approval warns when the phone already belongs to a student, and can link instead", async () => {
    const existing = await createStudent(db, adminGeeta, studentInput(DEMO_IDS.geeta, { name: "Already Here", phone: "9666600021" }));
    const req = await submitRegistration(db, { branchId: DEMO_IDS.geeta, batchId: DEMO_IDS.batchGnMaths10, name: "Already Here Again", phone: "9666600021", guardianName: "", guardianPhone: "", className: "", school: "", message: "" });
    const row = (await listRequests(db, adminGeeta, { status: "pending" })).find((r) => r.id === req.id)!;
    expect(row.duplicates.map((d) => d.id)).toEqual([existing.id]);
    await expect(approveRequest(db, adminGeeta, req.id)).rejects.toThrow(/already exists/);
    const res = await approveRequest(db, adminGeeta, req.id, { existingStudentId: existing.id });
    expect(res.studentId).toBe(existing.id);
    expect((await listEnrolments(db, adminGeeta, { studentId: existing.id })).length).toBe(1);
  });

  it("the duplicate search never reveals another branch's students", async () => {
    await createStudent(db, adminKalyanpur, studentInput(DEMO_IDS.kalyanpur, { name: "Kalyanpur Only", phone: "9777700001" }));
    expect(await findDuplicatePhone(db, adminGeeta, "9777700001")).toEqual([]);
    // So a Geeta admin can create the same number without a warning (the scope is the boundary).
    await createStudent(db, adminGeeta, studentInput(DEMO_IDS.geeta, { name: "Geeta Same Number", phone: "9777700001" }));
  });
});

describe("branch isolation for academic data", () => {
  it("a branch admin sees only their own batches, students, enrolments and requests", async () => {
    const batches = await listBatches(db, adminGeeta);
    expect(batches.every((b) => b.branchId === DEMO_IDS.geeta)).toBe(true);
    expect((await listStudents(db, adminGeeta, { limit: 1000 })).every((x) => x.branchId === DEMO_IDS.geeta)).toBe(true);
    expect((await listEnrolments(db, adminGeeta)).every((e) => e.branchId === DEMO_IDS.geeta)).toBe(true);
    expect((await listRequests(db, adminGeeta)).every((r) => r.branchId === DEMO_IDS.geeta)).toBe(true);
    expect((await listRequests(db, adminKalyanpur)).some((r) => r.name === "Tanvi Demo Agarwal")).toBe(false);
    expect((await listBatches(db, owner)).map((b) => b.branchId)).toEqual(expect.arrayContaining([DEMO_IDS.geeta, DEMO_IDS.kalyanpur, DEMO_IDS.kakadeo]));
  });

  it("reads of another branch's rows return null / nothing", async () => {
    expect(await getBatch(db, adminGeeta, DEMO_IDS.batchKpCommerce12)).toBeNull();
    expect(await getStudent(db, adminGeeta, DEMO_IDS.stuRohan)).toBeNull();
    expect(await getStudent(db, adminGeeta, "not-a-uuid")).toBeNull();
    expect(await listStudents(db, adminGeeta, { branchId: DEMO_IDS.kalyanpur })).toEqual([]);
    expect(await listEnrolments(db, adminGeeta, { studentId: DEMO_IDS.stuRohan })).toEqual([]);
    expect(await listEnrolments(db, adminGeeta, { batchId: DEMO_IDS.batchKpCommerce12 })).toEqual([]);
  });

  it("writes to another branch are refused and change nothing", async () => {
    await expect(createBatch(db, adminGeeta, { branchId: DEMO_IDS.kalyanpur, programmeId: DEMO_IDS.progJunior, name: "Rogue", timing: "", startDate: null, endDate: null, capacity: 10, teacherIds: [] })).rejects.toThrow(AuthzError);
    await expect(updateBatch(db, adminGeeta, DEMO_IDS.batchKpCommerce12, { branchId: DEMO_IDS.kalyanpur, programmeId: DEMO_IDS.progCommerce, name: "Hacked", timing: "", startDate: null, endDate: null, capacity: 35, teacherIds: [] })).rejects.toThrow();
    await expect(setBatchActive(db, adminGeeta, DEMO_IDS.batchKpCommerce12, false)).rejects.toThrow(UserError);
    await expect(createStudent(db, adminGeeta, studentInput(DEMO_IDS.kalyanpur, { name: "Rogue Student", phone: "9888800001" }))).rejects.toThrow(AuthzError);
    await expect(updateStudent(db, adminGeeta, DEMO_IDS.stuRohan, studentInput(DEMO_IDS.kalyanpur, { name: "Hacked", phone: "9000001005" }))).rejects.toThrow(UserError);
    await expect(setStudentActive(db, adminGeeta, DEMO_IDS.stuRohan, false)).rejects.toThrow(UserError);
    await expect(enrolStudent(db, adminGeeta, { studentId: DEMO_IDS.stuRohan, batchId: DEMO_IDS.batchGnMaths10 })).rejects.toThrow(UserError);
    await expect(enrolStudent(db, adminGeeta, { studentId: DEMO_IDS.stuAarav, batchId: DEMO_IDS.batchKpCommerce12 })).rejects.toThrow(UserError);
    const [e] = await listEnrolments(db, adminKalyanpur, { studentId: DEMO_IDS.stuRohan });
    await expect(setEnrolmentStatus(db, adminGeeta, e.id, "dropped")).rejects.toThrow(UserError);
    const reqs = await listRequests(db, adminKalyanpur, { status: "pending" });
    const foreign = reqs.find((r) => r.name === "Yash Demo Dubey")!;
    await expect(approveRequest(db, adminGeeta, foreign.id)).rejects.toThrow(UserError);
    await expect(rejectRequest(db, adminGeeta, foreign.id, "no")).rejects.toThrow(UserError);
    const [row] = await db.select().from(s.batches).where(eq(s.batches.id, DEMO_IDS.batchKpCommerce12));
    expect(row.name).toBe("Class 12 Commerce A");
    expect(row.active).toBe(true);
    expect((await getStudent(db, adminKalyanpur, DEMO_IDS.stuRohan))!.active).toBe(true);
  });

  it("an enrolment cannot link a student to a batch of a different branch even for the super admin", async () => {
    await expect(enrolStudent(db, owner, { studentId: DEMO_IDS.stuRohan, batchId: DEMO_IDS.batchGnMaths10 })).rejects.toThrow(/different branch/);
  });

  it("only the super admin writes the programme catalogue; everyone reads it", async () => {
    expect((await listProgrammes(db, adminGeeta)).length).toBeGreaterThanOrEqual(4);
    await expect(saveProgramme(db, adminGeeta, { name: "Rogue programme", description: "" })).rejects.toThrow(AuthzError);
    await expect(addSubject(db, adminGeeta, DEMO_IDS.progJunior, "Rogue subject")).rejects.toThrow(AuthzError);
    const p = await saveProgramme(db, owner, { name: "Olympiad Prep", description: "" });
    await addSubject(db, owner, p.id, "Mental Ability");
    await expect(saveProgramme(db, owner, { name: "olympiad prep", description: "" })).rejects.toThrow(UserError);
    expect((await listProgrammes(db, adminGeeta)).find((x) => x.id === p.id)!.subjects.map((x) => x.name)).toEqual(["Mental Ability"]);
  });

  it("batch teachers must work in the batch's branch", async () => {
    await expect(createBatch(db, adminGeeta, { branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: "Wrong Teacher", timing: "", startDate: null, endDate: null, capacity: 10, teacherIds: [DEMO_IDS.teacherCommerce] })).rejects.toThrow(/does not work/);
  });

  it("request approval and rejection are audited without personal data", async () => {
    const req = await submitRegistration(db, { branchId: DEMO_IDS.geeta, batchId: null, name: "Audit Subject", phone: "9999900099", guardianName: "", guardianPhone: "", className: "", school: "", message: "" });
    await rejectRequest(db, adminGeeta, req.id, "Not a fit");
    const rows = await db.select().from(s.auditLog).where(eq(s.auditLog.entityId, req.id));
    expect(rows.map((r) => r.action).sort()).toEqual(["request.reject", "request.submit"]);
    expect(JSON.stringify(rows)).not.toContain("Audit Subject");
    expect(JSON.stringify(rows)).not.toContain("9999900099");
  });
});
