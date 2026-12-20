/**
 * WP-08 school-operations documents (reduced): single-student reissue of receipts, report cards and certificates.
 * Runs on PGlite with the demo world (three source branches kept) and the 0027 artifact tables.
 * Expected numbers are taken from the screens' own server functions (getReceipt, studentProgress) or worked out by hand, never from the tool.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/db";
import { attempts, auditLog, batchTeachers, branches, tests } from "@/db/schema";
import { harnessArtifacts } from "@/db/harness/artifacts";
import { newRunId } from "@/server/harness/core/ids";
import { validateTool, createRegistry } from "@/server/harness/core/registry";
import { manifestTools } from "@/server/harness/tools/tools.generated";
import { loadAuthorityFromDb } from "@/server/harness/artifacts/acl";
import { deliverArtifact } from "@/server/harness/artifacts/delivery";
import { readForDownload } from "@/server/harness/artifacts/store";
import { fakeCtx } from "@/server/harness/test-kit";
import docReceipt from "@/server/harness/tools/doc-receipt.tool";
import docReportCard from "@/server/harness/tools/doc-report-card.tool";
import docCertificate from "@/server/harness/tools/doc-certificate.tool";
import { OpsOutput } from "@/server/harness/ops/output";
import { getReceipt } from "@/server/fees";
import { studentProgress } from "@/server/progress";
import { studentContextById } from "@/server/access";
import { createCertificateRequest, decideRequest } from "@/server/requests";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { formatDate, formatINR } from "@/lib/money";
import { freshDb, ids, pdfText, REVOKE_BATCH, seedTest } from "./artifacts-helpers";

const PAY_AARAV = "00000000-0000-4000-8000-000000000903"; // Geeta branch, student Aarav (batch Maths 10, teacherMath teaches it)
const PAY_KABIR = "00000000-0000-4000-8000-000000000905"; // Geeta branch, student Kabir (batch Science 12, teacherMath teaches it)
const PAY_ROHAN = "00000000-0000-4000-8000-000000000911"; // Kalyanpur branch
const rs = (p: number) => `Rs ${formatINR(p, { symbol: false })}`;

let db: DB;
beforeAll(async () => { ({ db } = await freshDb()); }, 120_000);

async function ctxFor(actorId: string, runId: ReturnType<typeof newRunId> = newRunId()) {
  const u = await loadAuthedUser(db, actorId);
  const authority = await loadAuthorityFromDb(db)(actorId);
  if (!u || !authority) throw new Error("no such actor");
  return fakeCtx({ db, runId, authority, now: new Date(), deadline: { at: Date.now() + 120_000, signal: new AbortController().signal }, scope: makeScope(u), actor: { actorId, purpose: "ops_docs", inputRefs: [] } });
}
type Run = (ctx: ReturnType<typeof fakeCtx>, input: never) => unknown;
const call = async (tool: { run: unknown; input: { parse(v: unknown): unknown } }, actorId: string, input: unknown, runId?: ReturnType<typeof newRunId>) => OpsOutput.parse(await (tool.run as Run)(await ctxFor(actorId, runId), tool.input.parse(input) as never));
async function textOf(artifactId: string, actorId: string) {
  const d = await readForDownload(db, loadAuthorityFromDb, actorId, artifactId);
  if (!d.ok) throw new Error("download denied: " + d.why);
  return { ...(await pdfText(d.bytes)), d };
}
const joined = (pages: string[]) => pages.join("\n");

describe("registration", () => {
  it("the three tools pass registry validation, are in the generated manifest and take exactly one id (no batch, no list, no zip)", () => {
    for (const t of [docReceipt, docReportCard, docCertificate]) {
      expect(validateTool(t), t.name).toEqual([]);
      expect(manifestTools.map((m) => m.name)).toContain(t.name);
      expect(t.capability).toBe("write_artifact");
    }
    expect(createRegistry(manifestTools).all().length).toBe(manifestTools.length);
    const id = "00000000-0000-4000-8000-0000000000aa";
    expect(() => docReceipt.input.parse({ paymentId: id, paymentIds: [id] })).toThrow();
    expect(() => docReceipt.input.parse({ paymentId: [id] })).toThrow();
    expect(() => docReportCard.input.parse({ studentId: id, batchId: id })).toThrow();
    expect(() => docCertificate.input.parse({ requestId: id, zip: true })).toThrow();
    expect(() => docReportCard.input.parse({ studentId: id, remarks: "Excellent" })).toThrow(); // no model-written text anywhere
  });
  it("the output schema is an opaque reference with a code-owned label; a student name cannot ride in it", () => {
    const id = "art_" + "0".repeat(8) + "-0000-4000-8000-" + "0".repeat(12);
    const ok = { ok: true, artifact: { artifactId: id, kind: "pdf", bytes: 5, name: "Report card" }, downloadPath: "/api/harness/artifacts/x", original: "Report card as of 20 Dec 2026" };
    expect(OpsOutput.parse(ok)).toBeTruthy();
    expect(() => OpsOutput.parse({ ...ok, artifact: { ...ok.artifact, name: "Aarav Demo Sharma report card" } })).toThrow();
    expect(() => OpsOutput.parse({ ...ok, extra: "x" })).toThrow();
  });
});

describe("fee receipt reissue", () => {
  it("an admin reissues one receipt: the PDF carries exactly the issued-receipt figures, the original, who reissued it and when", async () => {
    const adm = await ctxFor(ids.adminGeeta);
    const r = (await getReceipt(db, adm.scope, PAY_AARAV))!;
    const o = await call(docReceipt, ids.adminGeeta, { paymentId: PAY_AARAV });
    if (!o.ok) throw new Error(o.reason);
    expect(o.artifact.name).toBe("Fee receipt copy");
    expect(o.original).toBe(`Receipt ${r.receiptLabel}`);
    const { pages, d } = await textOf(o.artifact.artifactId, ids.adminGeeta);
    const t = joined(pages).replace(/\s+/g, " ");
    for (const v of [r.receiptLabel, r.studentName, rs(r.amountPaise), rs(r.totalFeePaise), rs(r.paidToDatePaise), rs(r.balanceAfterPaise), formatDate(r.receivedOn)]) expect(t, v).toContain(v);
    // property: what was paid to date plus the balance due is the total payable on the receipt
    expect(r.paidToDatePaise + r.balanceAfterPaise).toBe(r.totalFeePaise);
    expect(t).toMatch(/reissued copy of a fee receipt/i);
    expect(t).toContain(`Original: Receipt ${r.receiptLabel}`);
    expect(t).toContain(`Reissued on ${formatDate(new Date().toISOString().slice(0, 10))} by ${adm.scope.userName}`);
    expect(t).toContain("Reissued copy for authorised staff only");
    expect(d.filename).toMatch(/^document-[0-9a-f]{8}\.pdf$/); // generic object name: no student name in the file name
  });
  it("is traceable: one audit row says who, when, which original, which student and which new file", async () => {
    const adm = await ctxFor(ids.adminGeeta);
    const o = await call(docReceipt, ids.adminGeeta, { paymentId: PAY_KABIR });
    if (!o.ok) throw new Error(o.reason);
    const rows = (await db.select().from(auditLog).where(eq(auditLog.action, "harness.ops.reissue"))).filter((r) => (r.details as { artifactId?: string }).artifactId === o.artifact.artifactId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: ids.adminGeeta, userName: adm.scope.userName, entity: "receipt", entityId: PAY_KABIR, branchId: ids.geeta });
    expect(rows[0].createdAt).toBeInstanceOf(Date);
    expect(rows[0].details).toMatchObject({ kind: "receipt", original: o.original, studentId: ids.stuKabir, reissuedFrom: PAY_KABIR });
    expect(JSON.stringify(rows[0].details)).not.toContain("Kabir"); // ids and counters only
    const [art] = await db.select().from(harnessArtifacts).where(eq(harnessArtifacts.id, o.artifact.artifactId));
    expect(art).toMatchObject({ sourceKind: "ops", contentKind: "receipt", sourceId: PAY_KABIR, sourcePerm: "fees.view", sensitivity: "D2", ownerActorId: ids.adminGeeta });
    expect(art.requires).toEqual([`student:${ids.stuKabir}`]);
  });
  it("refuses callers who may not see it, with the same answer as a missing record", async () => {
    const missing = await call(docReceipt, ids.adminGeeta, { paymentId: "00000000-0000-4000-8000-0000000000aa" });
    for (const actor of [ids.teacherMath, ids.student, ids.parent]) expect(await call(docReceipt, actor, { paymentId: PAY_AARAV }), actor).toEqual(expect.objectContaining({ ok: false })); // teachers never see fees
    const otherBranch = await call(docReceipt, ids.adminKalyanpur, { paymentId: PAY_AARAV });
    expect(otherBranch).toEqual(missing);
    expect((await call(docReceipt, ids.adminKalyanpur, { paymentId: PAY_ROHAN })).ok).toBe(true); // their own branch works
    expect((await call(docReceipt, ids.owner, { paymentId: PAY_ROHAN })).ok).toBe(true); // the owner sees every branch
  });
  it("a retry in the same run returns the same file instead of charging a second one", async () => {
    const run = newRunId();
    const a = await call(docReceipt, ids.adminGeeta, { paymentId: PAY_AARAV }, run);
    const b = await call(docReceipt, ids.adminGeeta, { paymentId: PAY_AARAV }, run);
    expect(a.ok && b.ok && a.artifact.artifactId === b.artifact.artifactId).toBe(true);
  });
});

describe("report card", () => {
  it("a teacher of the student's batch gets the card; every shown number equals the Progress screen", async () => {
    const ctx = (await studentContextById(db, ids.stuAarav))!;
    const p = await studentProgress(db, ctx);
    const o = await call(docReportCard, ids.teacherMath, { studentId: ids.stuAarav });
    if (!o.ok) throw new Error(o.reason);
    expect(o.artifact.name).toBe("Report card");
    const t = joined((await textOf(o.artifact.artifactId, ids.teacherMath)).pages).replace(/\s+/g, " ");
    expect(t).toContain("Aarav Demo Sharma");
    expect(t).toMatch(/Original: Report card as of/);
    if (p.tests.length) for (const x of p.tests) { expect(t).toContain(x.title.slice(0, 20)); expect(t).toContain(String(x.percent)); }
    else expect(t).toContain("No published test results yet.");
    for (const m of p.attendance.filter((a) => a.classes > 0)) expect(t).toContain(m.month);
    expect(t).not.toMatch(/remark/i);
  });
  it("shows published results only, with hand-checked numbers", async () => {
    // Hand-built: test "Zeta Hand Check Test" of 4 marks in Aarav's batch. Aarav scored 3 (75 percent), Diya 1; batch average 2 of 4 = 50 percent; Aarav is rank 1 of 2.
    // A second test with results NOT published must not appear.
    const past = new Date(Date.now() - 5 * 86400_000);
    const qs = [{ body: "2 + 2?", options: ["3", "4", "5", "6"], answer: [1], marks: 4 }];
    const t1 = await seedTest(db, REVOKE_BATCH, qs, "Zeta Hand Check Test");
    const t2 = await seedTest(db, REVOKE_BATCH, qs, "Hidden Draft Results Test");
    await db.update(tests).set({ startsAt: past, endsAt: past, resultsPublishedAt: new Date() }).where(eq(tests.id, t1));
    await db.update(tests).set({ startsAt: past, endsAt: past }).where(eq(tests.id, t2));
    const att = (testId: string, studentId: string, score: number) => ({ testId, studentId, batchId: REVOKE_BATCH, branchId: ids.geeta, startedAt: past, deadlineAt: past, submittedAt: past, scoreHundredths: score, correct: 0, wrong: 0, skipped: 0 });
    await db.insert(attempts).values([att(t1, ids.stuAarav, 300), att(t1, ids.stuDiya, 100), att(t2, ids.stuAarav, 400)]);
    const o = await call(docReportCard, ids.teacherMath, { studentId: ids.stuAarav });
    if (!o.ok) throw new Error(o.reason);
    const t = joined((await textOf(o.artifact.artifactId, ids.teacherMath)).pages).replace(/\s+/g, " ");
    expect(t).toContain("Zeta Hand Check Test");
    expect(t).toMatch(/Zeta Hand Check Test.*75.*50.*1 of 2/);
    expect(t).not.toContain("Hidden Draft Results Test");
    // The demo world already holds one published result for Aarav; the card lists it too and the shown average is the mean of the listed scores.
    const before = (await studentProgress(db, (await studentContextById(db, ids.stuAarav))!)).tests.map((x) => x.percent);
    expect(before.sort()).toEqual([50, 75]);
    expect(t).toContain("Average score over the 2 published tests shown: 62.5 percent.");
    const diya = await call(docReportCard, ids.adminGeeta, { studentId: ids.stuDiya });
    if (!diya.ok) throw new Error(diya.reason);
    expect(joined((await textOf(diya.artifact.artifactId, ids.adminGeeta)).pages).replace(/\s+/g, " ")).toMatch(/Zeta Hand Check Test.*25.*50.*2 of 2/);
  });
  it("is refused for a student the caller cannot see, and for students, parents and other-branch admins", async () => {
    const unseen = await call(docReportCard, ids.teacherMath, { studentId: ids.stuRohan }); // Kalyanpur student, not in teacherMath's batches
    expect(unseen).toEqual(await call(docReportCard, ids.teacherMath, { studentId: "00000000-0000-4000-8000-0000000000aa" }));
    expect(unseen.ok).toBe(false);
    for (const actor of [ids.student, ids.parent]) expect((await call(docReportCard, actor, { studentId: ids.stuDemo })).ok, actor).toBe(false);
    expect((await call(docReportCard, ids.adminKalyanpur, { studentId: ids.stuAarav })).ok).toBe(false);
    expect((await call(docReportCard, ids.adminGeeta, { studentId: ids.stuAarav })).ok).toBe(true);
  });
});

describe("certificate reissue", () => {
  let reqId: string;
  beforeAll(async () => {
    const stu = await ctxFor(ids.student);
    const made = await createCertificateRequest(db, { id: ids.student, name: "Demo Student", role: "student" }, { type: "bonafide", purpose: "Bank form" });
    reqId = (made as { id: string }).id;
    const adm = await ctxFor(ids.adminGeeta);
    void stu;
    await decideRequest(db, adm.scope, reqId, { action: "approve" });
  });
  it("an admin reissues an approved certificate: the wording is the frozen one and the original number is printed", async () => {
    const adm = await ctxFor(ids.adminGeeta);
    const o = await call(docCertificate, ids.adminGeeta, { requestId: reqId });
    if (!o.ok) throw new Error(o.reason);
    expect(o.artifact.name).toBe("Certificate copy");
    const t = joined((await textOf(o.artifact.artifactId, ids.adminGeeta)).pages).replace(/\s+/g, " ");
    expect(t).toContain("Bonafide certificate");
    expect(t).toMatch(/This is to certify that Demo Student/);
    expect(t).toContain(`Certificate number ${reqId.slice(0, 8).toUpperCase()}`);
    expect(t).toContain(`by ${adm.scope.userName}`);
    expect(o.original).toBe(`Certificate no. ${reqId.slice(0, 8).toUpperCase()}`);
  });
  it("refuses an unapproved request, other-branch admins, teachers, and the family", async () => {
    const pending = await createCertificateRequest(db, { id: ids.student, name: "Demo Student", role: "student" }, { type: "attendance", purpose: "x" });
    expect((await call(docCertificate, ids.adminGeeta, { requestId: (pending as { id: string }).id })).ok).toBe(false);
    for (const actor of [ids.adminKalyanpur, ids.teacherMath, ids.student, ids.parent]) expect((await call(docCertificate, actor, { requestId: reqId })).ok, actor).toBe(false);
  });
});

describe("download rights are re-read every time", () => {
  it("a teacher unassigned from the student's batch can no longer download the old report card (404, audited)", async () => {
    const o = await call(docReportCard, ids.teacherMath, { studentId: ids.stuAarav });
    if (!o.ok) throw new Error(o.reason);
    expect((await readForDownload(db, loadAuthorityFromDb, ids.teacherMath, o.artifact.artifactId)).ok).toBe(true);
    const u = await loadAuthedUser(db, ids.teacherMath);
    await db.delete(batchTeachers).where(eq(batchTeachers.teacherId, ids.teacherMath));
    const r = await deliverArtifact({ db, authorityFor: loadAuthorityFromDb, user: { id: ids.teacherMath, name: u!.name }, ip: "127.0.0.1" }, o.artifact.artifactId);
    expect(r.status).toBe(404);
    const denied = await readForDownload(db, loadAuthorityFromDb, ids.teacherMath, o.artifact.artifactId);
    expect(denied).toEqual({ ok: false, why: "right_revoked" });
  });
  it("nobody else can download a reissue, and a deactivated branch denies it", async () => {
    const o = await call(docReceipt, ids.adminGeeta, { paymentId: PAY_AARAV });
    if (!o.ok) throw new Error(o.reason);
    for (const actor of [ids.owner, ids.adminKalyanpur, ids.student]) expect((await readForDownload(db, loadAuthorityFromDb, actor, o.artifact.artifactId)).ok, actor).toBe(false);
    expect((await readForDownload(db, loadAuthorityFromDb, ids.adminGeeta, o.artifact.artifactId)).ok).toBe(true);
    await db.update(branches).set({ active: false }).where(eq(branches.id, ids.geeta));
    expect(await readForDownload(db, loadAuthorityFromDb, ids.adminGeeta, o.artifact.artifactId)).toEqual({ ok: false, why: "right_revoked" });
    await db.update(branches).set({ active: true }).where(eq(branches.id, ids.geeta));
  });
});
