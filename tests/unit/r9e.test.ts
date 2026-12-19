/** R9 (agent e): every write path that takes a branch id refuses an archived (merged) branch, like the other M13 paths. */
import { beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS } from "@/db/seed";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { createStudent } from "@/server/students";
import { createImport } from "@/server/imports";
import { applyBulk, previewBulk } from "@/server/bulk";
import { closeCashDay } from "@/server/fees";
import { previewClosure, publishClosure } from "@/server/closures";
import { importQuestions } from "@/server/tests";
import { addSourceDocument } from "@/server/ai/testgen/bank";
import { addKeyContact } from "@/server/contacts";
import { addDays, todayIST } from "@/lib/money";

let db: DB;
let owner: Scope;
const OLD = DEMO_IDS.kalyanpur; // merged into the single centre: inactive row kept for history
const LIVE = DEMO_IDS.geeta;
const GONE = /no longer in use/;

beforeAll(async () => {
  db = await createTestDb(true);
  owner = makeScope((await loadAuthedUser(db, DEMO_IDS.owner))!);
});

describe("M13 remaining write paths refuse an archived branch", () => {
  it("createStudent", async () => {
    const st = { name: "Archived Kid", phone: "9811111111", guardianName: "", guardianPhone: "", className: "", school: "" };
    await expect(createStudent(db, owner, { ...st, branchId: OLD })).rejects.toThrow(GONE);
    const ok = await createStudent(db, owner, { ...st, branchId: LIVE });
    expect(ok.branchId).toBe(LIVE);
  });
  it("createImport", async () => {
    const bytes = new TextEncoder().encode("name,phone\nA,9822222222\n");
    await expect(createImport(db, owner, { kind: "students", branchId: OLD, fileName: "x.csv", bytes })).rejects.toThrow(GONE);
  });
  it("previewBulk and applyBulk", async () => {
    const input = { branchId: OLD, mode: "shift" as const, dateFrom: addDays(todayIST(), 1), dateTo: addDays(todayIST(), 2), reasonCode: "illness", dayOffset: 1, batchId: DEMO_IDS.progJunior };
    await expect(previewBulk(db, owner, input)).rejects.toThrow(GONE);
    await expect(applyBulk(db, owner, input)).rejects.toThrow(GONE);
  });
  it("closeCashDay", async () => {
    await expect(closeCashDay(db, owner, { branchId: OLD, date: addDays(todayIST(), -3), countedPaise: 0 })).rejects.toThrow(GONE);
    const ok = await closeCashDay(db, owner, { branchId: LIVE, date: addDays(todayIST(), -3), countedPaise: 0 });
    expect(ok.branchId).toBe(LIVE);
  });
  it("previewClosure and publishClosure for one branch", async () => {
    const d = addDays(todayIST(), 3);
    const input = { branchId: OLD as string | null, dateFrom: d, dateTo: d, title: "Stale", kind: "holiday" as const };
    await expect(previewClosure(db, owner, input)).rejects.toThrow(GONE);
    await expect(publishClosure(db, owner, input)).rejects.toThrow(GONE);
  });
  it("importQuestions", async () => {
    await expect(importQuestions(db, owner, { branchId: OLD, subjectId: DEMO_IDS.owner, csv: "x" })).rejects.toThrow(GONE);
  });
  it("addSourceDocument (paper bank)", async () => {
    await expect(addSourceDocument(db, owner, { branchId: OLD, title: "Old paper", text: "Q1. 2+2? (a) 4 (b) 5" })).rejects.toThrow(GONE);
  });
  it("addKeyContact", async () => {
    const p = { role: "Front desk", name: "Asha Verma", phone: "9833333333" };
    await expect(addKeyContact(db, owner, { branchId: OLD, ...p })).rejects.toThrow(GONE);
    await expect(addKeyContact(db, owner, { branchId: LIVE, ...p })).resolves.toBeUndefined();
  });
});
