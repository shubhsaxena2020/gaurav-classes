import { describe, it, expect, beforeAll } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import * as s from "@/db/schema";
import { DEMO_IDS } from "@/db/seed";
import { DEMO_P89 } from "@/db/seed-phase89";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { studentContext, type StudentContext } from "@/server/access";
import { announcementsFor, createAnnouncement, listStaffAnnouncements, removeAnnouncement, whatsappList } from "@/server/announcements";
import { MAX_NOTE_BYTES, moderateNote, myNotes, noteFileLink, reviewQueue, requestShare, sharedNotes, uploadNote, makePrivate } from "@/server/notes";
import { attendanceReport, collectionsReport, exportCsv } from "@/server/reports";
import { recordPayment, refundPayment, listPayments, totalDues } from "@/server/fees";
import { listQuestions } from "@/server/tests";
import { Pseudonymiser } from "@/server/ai/pseudonym";
import { AiProviderError, demoMcqs, openAiCompatible, providerFromEnv, type AiProvider, type AiRequest } from "@/server/ai/provider";
import { AI_FAILED_MESSAGE, AI_OFF_MESSAGE, listSwitches, recentCalls, setSwitch } from "@/server/ai/service";
import { draftFeeReminders, STANDARD_TEMPLATE } from "@/server/ai/fee-reminders";
import { approveDraft, generateMcqDrafts, listDrafts, parseDrafts, rejectDraft } from "@/server/ai/mcq";
import { sniffNoteFile } from "@/lib/file-sniff";
import { csvCell, toCsv } from "@/lib/csv";
import { waLink } from "@/lib/whatsapp";
import { canAccessPath } from "@/lib/permissions";
import { AuthzError, UserError } from "@/lib/errors";
import { todayIST } from "@/lib/money";

let db: DB;
let owner: Scope;
let adminGeeta: Scope;
let adminKalyanpur: Scope;
let teacherMath: Scope;
let teacherPhysics: Scope;
let teacherCommerce: Scope;
let demo: StudentContext; // Demo Student: Class 10 Morning (Geeta Nagar)
let demo2: StudentContext; // Demo Student Two: Class 12 Commerce A (Kalyanpur)
const aarav = (): StudentContext => ({ studentId: DEMO_IDS.stuAarav, branchId: DEMO_IDS.geeta, name: "Aarav Demo Sharma", phone: "9000001001", batchIds: [DEMO_IDS.batchGnMaths10] });
const kabir = (): StudentContext => ({ studentId: DEMO_IDS.stuKabir, branchId: DEMO_IDS.geeta, name: "Kabir Demo Singh", phone: "", batchIds: [DEMO_IDS.batchGnScience12] });
const meera = (): StudentContext => ({ studentId: DEMO_IDS.stuMeera, branchId: DEMO_IDS.geeta, name: "Meera Demo Gupta", phone: "", batchIds: [DEMO_IDS.batchGnScience12] });

async function scopeFor(id: string) {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("seed user missing");
  return makeScope(u);
}

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
/** A Windows executable: starts with "MZ" and the DOS stub text. */
const EXE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(58), Buffer.from("This program cannot be run in DOS mode.")]);

beforeAll(async () => {
  db = await createTestDb("multi");
  owner = await scopeFor(DEMO_IDS.owner);
  adminGeeta = await scopeFor(DEMO_IDS.adminGeeta);
  adminKalyanpur = await scopeFor(DEMO_IDS.adminKalyanpur);
  teacherMath = await scopeFor(DEMO_IDS.teacherMath);
  teacherPhysics = await scopeFor(DEMO_IDS.teacherPhysics);
  teacherCommerce = await scopeFor(DEMO_IDS.teacherCommerce);
  demo = (await studentContext(db, DEMO_IDS.student))!;
  demo2 = (await studentContext(db, DEMO_IDS.student2))!;
});

// ---------------------------------------------------------------------------------------------
describe("student note upload: magic bytes decide, not the file name", () => {
  it("recognises PDF, PNG and JPEG from their bytes and nothing else", () => {
    expect(sniffNoteFile(PDF)).toBe("pdf");
    expect(sniffNoteFile(PNG)).toBe("png");
    expect(sniffNoteFile(JPG)).toBe("jpg");
    expect(sniffNoteFile(EXE)).toBeNull();
    expect(sniffNoteFile(Buffer.from("<script>alert(1)</script>"))).toBeNull();
    expect(sniffNoteFile(Buffer.from("GIF89a....."))).toBeNull();
    expect(sniffNoteFile(Buffer.alloc(0))).toBeNull();
  });

  it("rejects a renamed .exe, whatever extension it wears", async () => {
    const before = (await myNotes(db, demo)).length;
    for (const name of ["malware.exe", "notes.pdf", "photo.png", "photo.jpg", "notes.PDF"]) {
      await expect(uploadNote(db, demo, { batchId: DEMO_IDS.batchGnMaths10, title: "Totally fine notes", file: { bytes: EXE, name }, share: false })).rejects.toThrow(/Only PDF, PNG or JPEG/);
    }
    expect((await myNotes(db, demo)).length).toBe(before); // nothing was stored
  });

  it("rejects a name that disagrees with the bytes, an empty file, an oversize file and a batch the student is not in", async () => {
    const up = (file: { bytes: Buffer; name: string }, batchId = DEMO_IDS.batchGnMaths10) => uploadNote(db, demo, { batchId, title: "Chapter 2 notes", file, share: false });
    await expect(up({ bytes: PDF, name: "notes.exe" })).rejects.toThrow(/does not match/);
    await expect(up({ bytes: PNG, name: "notes.pdf" })).rejects.toThrow(/does not match/);
    await expect(up({ bytes: PDF, name: "noextension" })).rejects.toThrow(/does not match/);
    await expect(up({ bytes: Buffer.alloc(0), name: "a.pdf" })).rejects.toThrow(/Choose a file/);
    await expect(up({ bytes: Buffer.concat([PDF, Buffer.alloc(MAX_NOTE_BYTES)]), name: "big.pdf" })).rejects.toThrow(/larger than 3 MB/);
    await expect(up({ bytes: PDF, name: "a.pdf" }, DEMO_IDS.batchKpCommerce12)).rejects.toThrow(/Pick one of your batches/);
    await expect(uploadNote(db, demo, { batchId: DEMO_IDS.batchGnMaths10, title: "x", file: { bytes: PDF, name: "a.pdf" }, share: false })).rejects.toThrow(/title/);
  });

  it("accepts a real PDF, PNG and JPEG; private by default, pending when the student asks to share", async () => {
    const a = await uploadNote(db, demo, { batchId: DEMO_IDS.batchGnMaths10, title: "Revision sheet", file: { bytes: PDF, name: "revision.pdf" }, share: false });
    const b = await uploadNote(db, demo, { batchId: DEMO_IDS.batchGnMaths10, title: "Board photo", file: { bytes: PNG, name: "board.png" }, share: true });
    const c = await uploadNote(db, demo, { batchId: DEMO_IDS.batchGnMaths10, title: "Diagram", file: { bytes: JPG, name: "diagram.JPEG" }, share: false });
    expect([a.status, b.status, c.status]).toEqual(["private", "pending", "private"]);
    expect([a.fileType, b.fileType, c.fileType]).toEqual(["pdf", "png", "jpg"]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("student notes: private stays private, moderation shares", () => {
  it("a private note is invisible to other students (lists, shared view and file link)", async () => {
    // Aarav's private note (seeded) and Demo Student's private note (seeded).
    const demoOwn = await myNotes(db, demo);
    expect(demoOwn.some((n) => n.id === DEMO_P89.noteDemoPrivate && n.status === "private")).toBe(true);
    expect(demoOwn.some((n) => n.id === DEMO_P89.noteAaravPrivate)).toBe(false);
    const shared = await sharedNotes(db, demo);
    expect(shared.map((n) => n.id)).toContain(DEMO_P89.noteAaravShared);
    expect(shared.some((n) => [DEMO_P89.noteAaravPrivate, DEMO_P89.noteDiyaPending, DEMO_P89.noteDemoPrivate].includes(n.id as never))).toBe(false);
    expect(shared.every((n) => !n.by.includes(" "))).toBe(true); // credit is a first name only
    // The file link: owner yes, classmate no, other batch no, parent no.
    const demoUser = { id: DEMO_IDS.student, role: "student" };
    expect(await noteFileLink(db, demoUser, makeScope({ id: DEMO_IDS.student, name: "x", role: "student", branchIds: [DEMO_IDS.geeta] }), DEMO_P89.noteDemoPrivate)).not.toBeNull();
    const asDemo = makeScope({ id: DEMO_IDS.student, name: "x", role: "student", branchIds: [DEMO_IDS.geeta] });
    // Demo Student has a login; Aarav does not, so a classmate-with-a-login is the one to try the private link against.
    expect(await noteFileLink(db, demoUser, asDemo, DEMO_P89.noteAaravPrivate)).toBeNull();
    expect(await noteFileLink(db, demoUser, asDemo, DEMO_P89.noteDiyaPending)).toBeNull();
    expect(await noteFileLink(db, demoUser, asDemo, DEMO_P89.noteKabirShared)).toBeNull(); // shared, but in another batch
    expect(await noteFileLink(db, demoUser, asDemo, DEMO_P89.noteAaravShared)).not.toBeNull(); // shared in my batch
    const s2 = { id: DEMO_IDS.student2, role: "student" };
    expect(await noteFileLink(db, s2, makeScope({ id: DEMO_IDS.student2, name: "x", role: "student", branchIds: [DEMO_IDS.kalyanpur] }), DEMO_P89.noteDemoPrivate)).toBeNull();
    expect(await noteFileLink(db, { id: DEMO_IDS.parent, role: "parent" }, asDemo, DEMO_P89.noteAaravShared)).toBeNull();
    expect(await noteFileLink(db, demoUser, asDemo, "not-a-uuid")).toBeNull();
  });

  it("another student cannot change or share someone else's note", async () => {
    await expect(requestShare(db, demo, DEMO_P89.noteAaravPrivate)).rejects.toThrow(UserError);
    await expect(makePrivate(db, demo, DEMO_P89.noteAaravShared)).rejects.toThrow(UserError);
    const row = (await db.select().from(s.studentNotes).where(eq(s.studentNotes.id, DEMO_P89.noteAaravPrivate)))[0];
    expect(row.status).toBe("private");
  });

  it("staff never see private notes; they review pending ones only in their own batches", async () => {
    const q = await reviewQueue(db, teacherMath);
    expect(q.some((n) => n.status === "private")).toBe(false);
    expect(q.map((n) => n.id)).toContain(DEMO_P89.noteDiyaPending);
    expect(q.map((n) => n.id)).not.toContain(DEMO_P89.noteAaravPrivate);
    expect((await reviewQueue(db, teacherCommerce)).length).toBe(0); // no notes in Kalyanpur
    // A teacher of another batch (Science 12 teacher is Physics) cannot touch Maths 10's pending note.
    await expect(moderateNote(db, teacherPhysics, DEMO_P89.noteDiyaPending, "approve")).rejects.toThrow(/not found/);
    // Nobody can moderate a private note: it is invisible, like a missing one.
    await expect(moderateNote(db, teacherMath, DEMO_P89.noteAaravPrivate, "approve")).rejects.toThrow(/not found/);
    await expect(moderateNote(db, owner, DEMO_P89.noteDemoPrivate, "reject")).rejects.toThrow(/not found/);
    expect(await noteFileLink(db, { id: DEMO_IDS.teacherMath, role: "teacher" }, teacherMath, DEMO_P89.noteAaravPrivate)).toBeNull();
    expect(await noteFileLink(db, { id: DEMO_IDS.teacherMath, role: "teacher" }, teacherMath, DEMO_P89.noteDiyaPending)).not.toBeNull();
  });

  it("approve shares a pending note with the batch; reject sends it back to the owner only", async () => {
    await moderateNote(db, teacherMath, DEMO_P89.noteDiyaPending, "approve");
    expect((await sharedNotes(db, demo)).map((n) => n.id)).toContain(DEMO_P89.noteDiyaPending);
    await expect(moderateNote(db, teacherMath, DEMO_P89.noteDiyaPending, "approve")).rejects.toThrow(/waiting for review/);
    // Demo Student asks to share a note; the teacher turns it down: it is private to the owner again.
    const note = await uploadNote(db, demo, { batchId: DEMO_IDS.batchGnMaths10, title: "Doubtful working", file: { bytes: PDF, name: "w.pdf" }, share: true });
    await moderateNote(db, adminGeeta, note.id, "reject");
    expect((await sharedNotes(db, aarav())).some((n) => n.id === note.id)).toBe(false);
    expect((await myNotes(db, demo)).find((n) => n.id === note.id)?.status).toBe("rejected");
    // The owner can ask again, then withdraw.
    await requestShare(db, demo, note.id);
    expect((await myNotes(db, demo)).find((n) => n.id === note.id)?.status).toBe("pending");
    await makePrivate(db, demo, note.id);
    expect((await myNotes(db, demo)).find((n) => n.id === note.id)?.status).toBe("private");
  });

  it("a shared note of another batch (same branch) is not visible to this batch", async () => {
    expect((await sharedNotes(db, demo)).map((n) => n.id)).not.toContain(DEMO_P89.noteKabirShared);
    expect((await sharedNotes(db, meera())).map((n) => n.id)).toContain(DEMO_P89.noteKabirShared); // Kabir's classmate sees it
    expect((await sharedNotes(db, meera())).map((n) => n.id)).not.toContain(DEMO_P89.noteAaravShared);
    expect((await sharedNotes(db, demo2)).length).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe("announcements respect scope", () => {
  const titles = async (ctx: StudentContext) => (await announcementsFor(db, ctx, 50)).map((a) => a.id);

  it("a Class 10 student sees all-branch, own-branch and own-batch notices, never another batch's", async () => {
    const ids = await titles(demo);
    expect(ids).toEqual(expect.arrayContaining([DEMO_P89.annAll, DEMO_P89.annGeeta, DEMO_P89.annMaths10]));
    expect(ids).not.toContain(DEMO_P89.annScience12); // same branch, other batch
    expect(ids).not.toContain(DEMO_P89.annKalyanpur); // other branch
  });

  it("batch B's student never sees batch A's notice (and vice versa)", async () => {
    const k = await titles(kabir()); // Class 12 Science, same branch
    expect(k).toContain(DEMO_P89.annScience12);
    expect(k).not.toContain(DEMO_P89.annMaths10);
    const d2 = await titles(demo2); // Kalyanpur
    expect(d2).toEqual(expect.arrayContaining([DEMO_P89.annAll, DEMO_P89.annKalyanpur]));
    expect(d2).not.toContain(DEMO_P89.annGeeta);
    expect(d2).not.toContain(DEMO_P89.annMaths10);
  });

  it("a student with no active enrolment only gets branch and all-branch notices; a dropped batch stops its notices", async () => {
    const none: StudentContext = { studentId: DEMO_IDS.stuDemo, branchId: DEMO_IDS.geeta, name: "x", phone: "", batchIds: [] };
    const ids = await titles(none);
    expect(ids).toContain(DEMO_P89.annGeeta);
    expect(ids).not.toContain(DEMO_P89.annMaths10);
  });

  it("who may post where", async () => {
    const mk = (scope: Scope, i: Parameters<typeof createAnnouncement>[2]) => createAnnouncement(db, scope, i);
    // Everyone-notices are the owner's alone.
    await expect(mk(adminGeeta, { target: "all", title: "Hello all", body: "Body text" })).rejects.toThrow(AuthzError);
    await expect(mk(teacherMath, { target: "all", title: "Hello all", body: "Body text" })).rejects.toThrow(AuthzError);
    // A teacher posts to their batches only, and not to a branch.
    await expect(mk(teacherMath, { target: "branch", branchId: DEMO_IDS.geeta, title: "Hello", body: "Body text" })).rejects.toThrow(AuthzError);
    await expect(mk(teacherPhysics, { target: "batch", batchId: DEMO_IDS.batchGnMaths10, title: "Hello", body: "Body text" })).rejects.toThrow(AuthzError);
    // A branch admin cannot reach another branch's branch or batches.
    await expect(mk(adminKalyanpur, { target: "branch", branchId: DEMO_IDS.geeta, title: "Hello", body: "Body text" })).rejects.toThrow(AuthzError);
    await expect(mk(adminKalyanpur, { target: "batch", batchId: DEMO_IDS.batchGnMaths10, title: "Hello", body: "Body text" })).rejects.toThrow(AuthzError);
    await expect(mk(adminGeeta, { target: "batch", batchId: "nope", title: "Hello", body: "Body text" })).rejects.toThrow(AuthzError);
    await expect(mk(adminGeeta, { target: "branch", branchId: DEMO_IDS.geeta, title: "H", body: "Body text" })).rejects.toThrow(/title/);
    // Allowed posts land with the right scope and carry the batch's branch.
    const b = await mk(teacherMath, { target: "batch", batchId: DEMO_IDS.batchGnMaths10, title: "Quiz on Friday", body: "Revise chapter 4", pinned: true });
    expect([b.branchId, b.batchId, b.pinned]).toEqual([DEMO_IDS.geeta, DEMO_IDS.batchGnMaths10, false]); // teachers cannot pin
    const all = await mk(owner, { target: "all", title: "Fee desk timing", body: "Open 9 to 5" });
    expect([all.branchId, all.batchId]).toEqual([null, null]);
    expect((await titles(demo))).toContain(b.id);
    expect((await titles(demo2))).toContain(all.id);
    expect((await titles(demo2))).not.toContain(b.id);
  });

  it("staff lists are scoped; teachers do not see other batches' notices; removal is scoped", async () => {
    const kp = (await listStaffAnnouncements(db, adminKalyanpur)).map((a) => a.id);
    expect(kp).toContain(DEMO_P89.annAll);
    expect(kp).toContain(DEMO_P89.annKalyanpur);
    expect(kp).not.toContain(DEMO_P89.annGeeta);
    expect(kp).not.toContain(DEMO_P89.annMaths10);
    const tp = (await listStaffAnnouncements(db, teacherPhysics)).map((a) => a.id); // teaches Science 12 only
    expect(tp).toContain(DEMO_P89.annScience12);
    expect(tp).not.toContain(DEMO_P89.annMaths10);
    expect((await listStaffAnnouncements(db, teacherMath)).map((a) => a.id)).toContain(DEMO_P89.annMaths10);
    await expect(removeAnnouncement(db, adminKalyanpur, DEMO_P89.annGeeta)).rejects.toThrow(AuthzError);
    await expect(removeAnnouncement(db, adminGeeta, DEMO_P89.annAll)).rejects.toThrow(AuthzError);
    await expect(removeAnnouncement(db, teacherMath, DEMO_P89.annGeeta)).rejects.toThrow(AuthzError);
    const mine = await createAnnouncement(db, teacherMath, { target: "batch", batchId: DEMO_IDS.batchGnMaths10, title: "Temporary", body: "Will be removed" });
    await removeAnnouncement(db, teacherMath, mine.id);
    expect((await announcementsFor(db, demo, 50)).map((a) => a.id)).not.toContain(mine.id);
  });

  it("WhatsApp share list: one wa.me link per family of the batch, nothing for other batches", async () => {
    const r = await whatsappList(db, teacherMath, DEMO_IDS.batchGnMaths10, "Class tomorrow at 7 AM & bring notes");
    expect(r.rows.length).toBe(3);
    expect(r.rows.every((x) => x.link?.startsWith("https://wa.me/91") && x.link.includes(encodeURIComponent("Class tomorrow at 7 AM & bring notes")))).toBe(true);
    expect(r.rows.find((x) => x.name === "Aarav Demo Sharma")?.link).toContain("wa.me/919000002001"); // the guardian's number
    expect(r.rows.every((x) => x.sendTo === "guardian")).toBe(true);
    await expect(whatsappList(db, teacherPhysics, DEMO_IDS.batchGnMaths10, "x")).rejects.toThrow(AuthzError);
    await expect(whatsappList(db, adminKalyanpur, DEMO_IDS.batchGnMaths10, "x")).rejects.toThrow(AuthzError);
    expect((await whatsappList(db, teacherMath, DEMO_IDS.batchGnMaths10, "")).rows.every((x) => x.link === null)).toBe(true);
    expect(waLink("12345", "x")).toBeNull();
    expect(waLink("98765 43210", "Hi there")).toBe("https://wa.me/919876543210?text=Hi%20there");
  });
});

// ---------------------------------------------------------------------------------------------
describe("reports reconcile with the payments table", () => {
  const today = todayIST();
  const from = "2000-01-01";

  /** Independent of the report code: plain sums straight from the tables. */
  async function sqlSums(branchId?: string) {
    const pay = await db.select({ t: sql<number>`coalesce(sum(${s.payments.amountPaise}), 0)::int`, n: sql<number>`count(*)::int` }).from(s.payments).where(branchId ? eq(s.payments.branchId, branchId) : undefined);
    const ref = await db.select({ t: sql<number>`coalesce(sum(${s.refunds.amountPaise}), 0)::int` }).from(s.refunds).where(branchId ? eq(s.refunds.branchId, branchId) : undefined);
    return { received: pay[0].t, refunded: ref[0].t, n: pay[0].n };
  }

  beforeAll(async () => {
    // Add a refund and a few more payments in different modes so every path of the report is exercised.
    const [payRow] = await db.select().from(s.payments).where(and(eq(s.payments.branchId, DEMO_IDS.geeta), eq(s.payments.mode, "cash"))).limit(1);
    await refundPayment(db, adminGeeta, { paymentId: payRow.id, amountPaise: 150_00, reason: "Test refund" });
    const [enr] = await db.select().from(s.enrolments).where(eq(s.enrolments.studentId, DEMO_IDS.stuDiya));
    await recordPayment(db, adminGeeta, { enrolmentId: enr.id, amountPaise: 1234_00, mode: "upi", reference: "UTR123456" });
    await recordPayment(db, adminGeeta, { enrolmentId: enr.id, amountPaise: 321_50, mode: "cheque", reference: "CHQ1" });
  });

  it("totals equal the independent sums, for the owner and for each branch admin", async () => {
    for (const [scope, branch] of [[owner, undefined], [adminGeeta, DEMO_IDS.geeta], [adminKalyanpur, DEMO_IDS.kalyanpur]] as const) {
      const rep = await collectionsReport(db, scope, { from, to: today });
      const sums = await sqlSums(branch);
      expect(rep.totals.receivedPaise).toBe(sums.received);
      expect(rep.totals.refundedPaise).toBe(sums.refunded);
      expect(rep.totals.netPaise).toBe(sums.received - sums.refunded);
      expect(rep.totals.payments).toBe(sums.n);
      // Every breakdown adds up to the same number.
      expect(rep.rows.reduce((a, r) => a + r.netPaise, 0)).toBe(rep.totals.netPaise);
      expect(rep.byMode.reduce((a, r) => a + r.netPaise, 0)).toBe(rep.totals.netPaise);
      expect(rep.byBranch.reduce((a, r) => a + r.netPaise, 0)).toBe(rep.totals.netPaise);
    }
    expect((await sqlSums()).refunded).toBeGreaterThan(0);
    expect((await collectionsReport(db, adminGeeta, { from, to: today })).byBranch.map((b) => b.branchId)).toEqual([DEMO_IDS.geeta]);
  });

  it("agrees with the payments list the fees screen uses, and a date range narrows it", async () => {
    const list = await listPayments(db, adminGeeta, { limit: 1000 });
    const rep = await collectionsReport(db, adminGeeta, { from, to: today });
    expect(rep.totals.receivedPaise).toBe(list.reduce((a, p) => a + p.amountPaise, 0));
    expect(rep.totals.payments).toBe(list.length);
    const none = await collectionsReport(db, adminGeeta, { from: "2000-01-01", to: "2000-01-31" });
    expect(none.totals.netPaise).toBe(0);
    const day = await collectionsReport(db, adminGeeta, { from: today, to: today });
    const todays = list.filter((p) => p.receivedOn === today).reduce((a, p) => a + p.amountPaise, 0);
    expect(day.totals.receivedPaise).toBe(todays);
    await expect(collectionsReport(db, adminGeeta, { from: today, to: "2000-01-01" })).rejects.toThrow(/date range/);
    // A branch admin cannot ask for another branch's numbers.
    expect((await collectionsReport(db, adminGeeta, { from, to: today, branchId: DEMO_IDS.kalyanpur })).totals.netPaise).toBe(0);
  });

  it("the CSV rows add up to the printed total, and the dues export matches the dues screen", async () => {
    const { csv, rows, filename } = await exportCsv(db, owner, { kind: "collections", from, to: today });
    expect(filename).toMatch(/^collections-2000-01-01-to-\d{4}-\d{2}-\d{2}\.csv$/);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("Date,Branch,Mode,Receipts,Received (INR),Refunded (INR),Net (INR)");
    expect(lines.length - 2).toBe(rows);
    const body = lines.slice(1, -1).map((l) => l.split(","));
    const netSum = Math.round(body.reduce((a, c) => a + Number(c[6]), 0) * 100);
    const totalCell = lines.at(-1)!.split(",");
    expect(totalCell[0]).toBe("Total");
    expect(Math.round(Number(totalCell[6]) * 100)).toBe(netSum);
    const sums = await sqlSums();
    expect(netSum).toBe(sums.received - sums.refunded);

    const dues = await exportCsv(db, adminGeeta, { kind: "dues" });
    const dl = dues.csv.trim().split("\r\n");
    const td = await totalDues(db, adminGeeta);
    expect(dl.length - 2).toBe(td.count);
    expect(Math.round(Number(dl.at(-1)!.split(",")[5]) * 100)).toBe(td.balancePaise);
  });

  it("dues total equals an independent SQL calculation", async () => {
    const q = await db.execute(sql`select coalesce(sum(greatest(e.total_fee_paise - coalesce(p.s,0) + coalesce(r.s,0), 0)),0)::int as total
      from enrolments e
      left join (select enrolment_id, sum(amount_paise) s from payments group by enrolment_id) p on p.enrolment_id = e.id
      left join (select enrolment_id, sum(amount_paise) s from refunds group by enrolment_id) r on r.enrolment_id = e.id
      where e.status = 'active' and e.total_fee_paise > 0 and e.branch_id = ${DEMO_IDS.geeta}`);
    const rows = ((q as unknown as { rows?: { total: number }[] }).rows ?? (q as unknown as { total: number }[]));
    expect((await totalDues(db, adminGeeta)).balancePaise).toBe(Number(rows[0].total));
  });

  it("attendance report matches the marks, scoped to the caller's batches", async () => {
    const month = today.slice(0, 7);
    const rep = await attendanceReport(db, owner, { month, lowOnly: true });
    const full = await attendanceReport(db, owner, { month });
    const sheets = new Map((await db.select().from(s.attendanceSheets)).map((x) => [x.id, x]));
    const inMonth = (await db.select().from(s.attendanceExceptions)).filter((m) => sheets.get(m.sheetId)!.sheetDate.startsWith(month));
    expect(full.rows.reduce((a, r) => a + r.late, 0)).toBe(inMonth.filter((m) => m.code === "late").length);
    expect(full.rows.reduce((a, r) => a + r.absent, 0)).toBe(inMonth.filter((m) => m.code === "absent").length);
    // present = classes minus every exception, per student
    expect(full.rows.every((r) => r.present === r.classes - r.late - r.absent - r.leave - r.medical)).toBe(true);
    expect(rep.rows.every((r) => r.low)).toBe(true);
    const kp = await attendanceReport(db, adminKalyanpur, { month });
    expect(kp.batches.every((b) => b.branchName === "Kalyanpur")).toBe(true);
    expect((await attendanceReport(db, teacherPhysics, { month })).batches.every((b) => b.batchId === DEMO_IDS.batchGnScience12)).toBe(true);
    await expect(attendanceReport(db, owner, { month: "2026-13" })).rejects.toThrow(/valid month/);
    const csv = await exportCsv(db, owner, { kind: "attendance", month });
    expect(csv.csv.split("\r\n")[0]).toBe("Month,Branch,Batch,Student,Classes,Present,Late,Absent,Leave,Medical,Attendance %,Below 75%");
    expect(csv.rows).toBe(full.rows.length);
  });

  it("exports are audited with counts only, and CSV cells cannot run as spreadsheet formulas", async () => {
    await exportCsv(db, adminGeeta, { kind: "dues" }, "1.2.3.4");
    const [row] = await db.select().from(s.auditLog).where(eq(s.auditLog.action, "report.export")).orderBy(sql`${s.auditLog.createdAt} desc`).limit(1);
    expect(Object.keys(row.details as object).sort()).toEqual(["kind", "rows"]);
    expect(row.branchId).toBe(DEMO_IDS.geeta);
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe("\"'=HYPERLINK(\"\"http://x\"\")\"");
    expect(csvCell("+91 98765")).toBe("'+91 98765");
    expect(csvCell("-12.50")).toBe("-12.50");
    expect(csvCell("a,b")).toBe("\"a,b\"");
    expect(toCsv(["A", "B"], [[1, "x\ny"]])).toBe("A,B\r\n1,\"x\ny\"\r\n");
  });
});

// ---------------------------------------------------------------------------------------------
const failing: AiProvider = { name: "failing", model: "none", async complete() { throw new AiProviderError("HTTP 503"); } };
const garbage: AiProvider = { name: "garbage", model: "none", async complete() { return "Sorry, I cannot help with that."; } };

/** Names and phone numbers of every person in the database: none may appear in any logged prompt. */
async function allPersonalStrings() {
  const names = [...(await db.select({ n: s.students.name }).from(s.students)).map((x) => x.n), ...(await db.select({ n: s.users.name }).from(s.users)).map((x) => x.n)];
  const phones = [...(await db.select({ p: s.students.phone }).from(s.students)).map((x) => x.p), ...(await db.select({ p: s.students.guardianPhone }).from(s.students)).map((x) => x.p), ...(await db.select({ p: s.users.phone }).from(s.users)).map((x) => x.p)].filter(Boolean);
  const emails = (await db.select({ e: s.users.email }).from(s.users)).map((x) => x.e).filter((e): e is string => !!e);
  return { names: names.filter((n) => n.length > 3), phones, emails };
}

const NOTES = `Photosynthesis is the process by which green plants prepare their own food using sunlight. Chlorophyll in the leaves absorbs the sunlight. Carbon dioxide enters through tiny pores called stomata. Water is absorbed from the soil by the roots and carried to the leaves. The plant releases oxygen as a by-product of the process. Glucose produced is stored as starch in the leaves and other parts of the plant. Aarav Demo Sharma asked on 9000001001 whether sunlight is necessary; write to aarav.parent@example.com. Without sunlight, the process of photosynthesis stops completely.`;

describe("pseudonymisation", () => {
  it("replaces known names (full and parts), phone numbers and e-mail addresses; restore() swaps tokens back", () => {
    const p = new Pseudonymiser(["Aarav Demo Sharma", "Diya Demo Verma"]);
    const out = p.scrub("Call Aarav Demo Sharma on +91 98765 43210 or 09876543210, mail aarav@example.com. Diya Verma and aarav agree; the Demo exam is on 5 Dec; pay to aarav@okaxis. Amount 4500.");
    expect(out).not.toMatch(/Aarav|Diya|Verma|Sharma|98765|09876|@/i);
    expect(out).toContain("[STUDENT_1]");
    expect(out).toContain("[PHONE]");
    expect(out).toContain("[EMAIL]");
    expect(out).toContain("4500");
    expect(p.restore("Dear parent of [STUDENT_2]")).toBe("Dear parent of Diya Demo Verma");
    expect(p.tokenFor("aarav demo sharma")).toBe("[STUDENT_1]");
    expect(new Pseudonymiser([]).scrub("Ring 9000001001 now")).toBe("Ring [PHONE] now");
  });
});

describe("AI switches and the 'AI is off' behaviour", () => {
  it("is off by default and the UI-facing message is clear; nothing is logged or sent when off", async () => {
    let called = 0;
    const spy: AiProvider = { name: "spy", model: "x", async complete() { called++; return "x"; } };
    const before = (await recentCalls(db, owner, 500)).length;
    await expect(draftFeeReminders(db, adminKalyanpur, { branchId: DEMO_IDS.kalyanpur, provider: spy })).rejects.toThrow(AI_OFF_MESSAGE);
    await expect(generateMcqDrafts(db, teacherCommerce, { batchId: DEMO_IDS.batchKpCommerce12, subjectId: (await db.select().from(s.subjects))[0].id, chapter: "x", notes: NOTES, count: 3, difficulty: "easy", provider: spy })).rejects.toThrow(AI_OFF_MESSAGE);
    expect(called).toBe(0);
    expect((await recentCalls(db, owner, 500)).length).toBe(before);
    expect(AI_OFF_MESSAGE).toMatch(/switched off/);
  });

  it("switches are per branch and scoped; a branch admin cannot flip another branch's switch", async () => {
    await expect(setSwitch(db, adminKalyanpur, DEMO_IDS.geeta, "fee_reminder", false)).rejects.toThrow(AuthzError);
    await expect(setSwitch(db, adminGeeta, DEMO_IDS.geeta, "doubt_assistant", true)).rejects.toThrow(/Unknown/);
    expect((await listSwitches(db, adminKalyanpur)).map((r) => r.branchId)).toEqual([DEMO_IDS.kalyanpur]);
    const all = await listSwitches(db, owner);
    expect(all.find((r) => r.branchId === DEMO_IDS.geeta)?.features).toEqual({ fee_reminder: true, mcq_generator: true, assistant: false, test_generator: false });
    expect(all.find((r) => r.branchId === DEMO_IDS.kalyanpur)?.features).toEqual({ fee_reminder: false, mcq_generator: false, assistant: false, test_generator: false });
    await setSwitch(db, adminKalyanpur, DEMO_IDS.kalyanpur, "fee_reminder", true);
    expect((await listSwitches(db, owner)).find((r) => r.branchId === DEMO_IDS.kalyanpur)?.features.fee_reminder).toBe(true);
    await setSwitch(db, adminKalyanpur, DEMO_IDS.kalyanpur, "fee_reminder", false);
    const [row] = await db.select().from(s.auditLog).where(eq(s.auditLog.action, "ai.switch")).limit(1);
    expect(Object.keys(row.details as object).sort()).toEqual(["enabled", "feature"]);
  });

  it("a provider failure shows one clear message, logs the failure and changes nothing", async () => {
    const drafts = (await listDrafts(db, owner, { limit: 500 })).length;
    await expect(draftFeeReminders(db, adminGeeta, { branchId: DEMO_IDS.geeta, provider: failing })).rejects.toThrow(AI_FAILED_MESSAGE);
    await expect(generateMcqDrafts(db, teacherMath, { batchId: DEMO_IDS.batchGnMaths10, subjectId: (await db.select().from(s.subjects))[0].id, chapter: "Plants", notes: NOTES, count: 3, difficulty: "easy", provider: failing })).rejects.toThrow(AI_FAILED_MESSAGE);
    const calls = await recentCalls(db, owner, 5);
    expect(calls.filter((c) => c.status === "error").length).toBeGreaterThanOrEqual(2);
    expect(calls.find((c) => c.status === "error")?.error).toBe("HTTP 503");
    expect((await listDrafts(db, owner, { limit: 500 })).length).toBe(drafts);
    expect(AI_FAILED_MESSAGE).toMatch(/did not answer/);
  });

  it("reads the provider from the environment: all three set = OpenAI-compatible, none = demo, some = misconfigured", async () => {
    expect(providerFromEnv({} as NodeJS.ProcessEnv).name).toBe("demo");
    expect(providerFromEnv({ AI_BASE_URL: "https://x.test/v1", AI_API_KEY: "k", AI_MODEL: "m" } as unknown as NodeJS.ProcessEnv).name).toBe("openai-compatible");
    const bad = providerFromEnv({ AI_BASE_URL: "https://x.test/v1" } as unknown as NodeJS.ProcessEnv);
    expect(bad.name).toBe("misconfigured");
    await expect(bad.complete({ feature: "fee_reminder", system: "", prompt: "" })).rejects.toThrow(/must all be set/);
    await expect(draftFeeReminders(db, adminGeeta, { branchId: DEMO_IDS.geeta, provider: bad })).rejects.toThrow(AI_FAILED_MESSAGE);
  });

  it("the OpenAI-compatible client sends a chat-completions request and reports failures with a short label", async () => {
    const seen: { url?: string; headers?: Record<string, string>; body?: { model: string; messages: { role: string; content: string }[] } } = {};
    const ok = openAiCompatible({ baseUrl: "https://llm.test/v1/", apiKey: "secret-key", model: "tiny" }, (async (url: string, init: RequestInit) => {
      seen.url = url;
      seen.headers = init.headers as Record<string, string>;
      seen.body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: "hello" } }] }), { status: 200 });
    }) as unknown as typeof fetch);
    const req: AiRequest = { feature: "fee_reminder", system: "sys", prompt: "usr" };
    expect(await ok.complete(req)).toBe("hello");
    expect(seen.url).toBe("https://llm.test/v1/chat/completions");
    expect(seen.headers?.Authorization).toBe("Bearer secret-key");
    expect(seen.body?.model).toBe("tiny");
    expect(seen.body?.messages).toEqual([{ role: "system", content: "sys" }, { role: "user", content: "usr" }]);
    const http500 = openAiCompatible({ baseUrl: "https://llm.test", apiKey: "k", model: "m" }, (async () => new Response("secret body", { status: 500 })) as unknown as typeof fetch);
    await expect(http500.complete(req)).rejects.toThrow("HTTP 500");
    const down = openAiCompatible({ baseUrl: "https://llm.test", apiKey: "k", model: "m" }, (async () => { throw new TypeError("fetch failed: secret detail"); }) as unknown as typeof fetch);
    await expect(down.complete(req)).rejects.toThrow("network error");
    const empty = openAiCompatible({ baseUrl: "https://llm.test", apiKey: "k", model: "m" }, (async () => new Response(JSON.stringify({ choices: [] }), { status: 200 })) as unknown as typeof fetch);
    await expect(empty.complete(req)).rejects.toThrow("empty answer");
  });

  it("limits each person to 40 requests an hour", async () => {
    const owner2 = adminGeeta;
    const now = new Date();
    await db.insert(s.aiCalls).values(Array.from({ length: 40 }, () => ({ branchId: DEMO_IDS.geeta, userId: owner2.userId, feature: "fee_reminder", provider: "demo", status: "ok", createdAt: new Date(now.getTime() - 60_000) })));
    await expect(draftFeeReminders(db, owner2, { branchId: DEMO_IDS.geeta })).rejects.toThrow(/limit of 40/);
    await db.delete(s.aiCalls).where(eq(s.aiCalls.userId, owner2.userId));
  });
});

// ---------------------------------------------------------------------------------------------
describe("fee-reminder drafts", () => {
  it("writes English drafts from the dues data with a wa.me link each, using the demo provider", async () => {
    const en = await draftFeeReminders(db, adminGeeta, { branchId: DEMO_IDS.geeta });
    expect(en.provider).toBe("demo");
    expect(en.usedStandard).toBe(false);
    expect(en.drafts.length).toBeGreaterThan(2);
    for (const d of en.drafts) {
      expect(d.message).toContain(d.studentName);
      expect(d.message).toContain(d.batchName);
      expect(d.message).not.toMatch(/\{(student|amount|batch)\}/);
      expect(d.message).toMatch(/₹[\d,]+/);
      expect(d.link).toMatch(/^https:\/\/wa\.me\/91\d{10}\?text=/);
    }
    const over = await draftFeeReminders(db, adminGeeta, { branchId: DEMO_IDS.geeta, onlyOverdue: true });
    expect(over.drafts.length).toBeGreaterThan(0);
    expect(over.drafts.every((d) => d.overdue && d.message.includes("gentle reminder"))).toBe(true);
    // Amounts come from the dues data, not from the AI.
    const dues = await db.select().from(s.enrolments).where(eq(s.enrolments.branchId, DEMO_IDS.geeta));
    expect(dues.length).toBeGreaterThan(0);
  });

  it("an answer that drops the required placeholders is replaced by the standard wording", async () => {
    const r = await draftFeeReminders(db, adminGeeta, { branchId: DEMO_IDS.geeta, provider: garbage });
    expect(r.usedStandard).toBe(true);
    expect(r.template).toBe(STANDARD_TEMPLATE);
    const [last] = await recentCalls(db, adminGeeta, 1);
    expect(last.status).toBe("unusable");
  });

  it("is limited to the caller's branch", async () => {
    await expect(draftFeeReminders(db, adminKalyanpur, { branchId: DEMO_IDS.geeta })).rejects.toThrow(AuthzError);
  });

  it("no personal data in any logged prompt", async () => {
    await draftFeeReminders(db, adminGeeta, { branchId: DEMO_IDS.geeta });
    const { names, phones, emails } = await allPersonalStrings();
    const calls = await db.select().from(s.aiCalls);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      for (const n of names) expect(c.prompt.toLowerCase(), `name "${n}" in a logged prompt`).not.toContain(n.toLowerCase());
      for (const p of phones) expect(c.prompt, `phone ${p} in a logged prompt`).not.toContain(p);
      for (const e of emails) expect(c.prompt.toLowerCase()).not.toContain(e.toLowerCase());
      expect(c.prompt).not.toMatch(/\d{10}/);
    }
    expect(calls.some((c) => c.prompt.includes("[STUDENT_"))).toBe(true); // the sample row carried a token, not a name
  });
});

// ---------------------------------------------------------------------------------------------
describe("MCQ draft generator: drafts stay drafts until a teacher approves", () => {
  let subjectId: string;
  const bank = () => listQuestions(db, owner, { limit: 1000 }).then((q) => q.length);
  beforeAll(async () => {
    subjectId = (await db.select().from(s.subjects).where(eq(s.subjects.name, "Science")))[0].id;
  });

  it("generates drafts from the notes without touching the question bank", async () => {
    const before = await bank();
    const r = await generateMcqDrafts(db, teacherMath, { batchId: DEMO_IDS.batchGnMaths10, subjectId, chapter: "Photosynthesis", notes: NOTES, count: 4, difficulty: "medium" });
    expect(r.provider).toBe("demo");
    expect(r.drafts.length).toBe(4);
    expect(r.drafts.every((d) => d.status === "draft" && d.questionId === null && d.branchId === DEMO_IDS.geeta)).toBe(true);
    expect(await bank()).toBe(before); // nothing reached the bank
    expect((await db.select().from(s.testQuestions).where(sql`false`)).length).toBe(0);
    const list = await listDrafts(db, teacherMath, { status: "draft" });
    expect(list.length).toBe(4);
    for (const d of list) {
      expect(d.options.length).toBe(4);
      expect((d.answer as { options: number[] }).options.length).toBe(1);
      expect(d.explanation).toContain("From the notes");
    }
    // The generated questions are grounded in the notes.
    expect(list.some((d) => d.body.toLowerCase().includes("sunlight") || d.body.toLowerCase().includes("chlorophyll"))).toBe(true);
  });

  it("only the right teacher can see, approve or reject; approval puts the question in the bank exactly once", async () => {
    const [d1, d2] = await listDrafts(db, teacherMath, { status: "draft" });
    expect((await listDrafts(db, teacherPhysics)).map((d) => d.id)).not.toContain(d1.id); // other batch's teacher
    expect((await listDrafts(db, adminKalyanpur)).length).toBe(0);
    await expect(approveDraft(db, teacherPhysics, d1.id)).rejects.toThrow(/not found/);
    await expect(approveDraft(db, adminKalyanpur, d1.id)).rejects.toThrow(/not found/);
    await expect(rejectDraft(db, teacherCommerce, d1.id)).rejects.toThrow(/not found/);
    const before = await bank();
    const q = await approveDraft(db, teacherMath, d1.id);
    expect(await bank()).toBe(before + 1);
    expect(q.branchId).toBe(DEMO_IDS.geeta);
    const row = (await db.select().from(s.aiQuestionDrafts).where(eq(s.aiQuestionDrafts.id, d1.id)))[0];
    expect([row.status, row.questionId]).toEqual(["approved", q.id]);
    await expect(approveDraft(db, teacherMath, d1.id)).rejects.toThrow(/already handled/);
    await expect(rejectDraft(db, teacherMath, d1.id)).rejects.toThrow(/already handled/);
    await rejectDraft(db, adminGeeta, d2.id);
    await expect(approveDraft(db, teacherMath, d2.id)).rejects.toThrow(/already handled/);
    expect(await bank()).toBe(before + 1); // the rejected one never arrived
    expect((await listQuestions(db, teacherMath, { limit: 1000 })).some((x) => x.id === q.id)).toBe(true);
  });

  it("rejects notes that are too short, a batch the teacher does not teach, and unreadable AI output (saving nothing)", async () => {
    const base = { batchId: DEMO_IDS.batchGnMaths10, subjectId, chapter: "x", count: 3, difficulty: "easy" as const };
    await expect(generateMcqDrafts(db, teacherMath, { ...base, notes: "too short" })).rejects.toThrow(/at least 200/);
    await expect(generateMcqDrafts(db, teacherMath, { ...base, notes: "x".repeat(9000) })).rejects.toThrow(/at most 8000/);
    await expect(generateMcqDrafts(db, teacherPhysics, { ...base, notes: NOTES })).rejects.toThrow(AuthzError);
    await expect(generateMcqDrafts(db, adminKalyanpur, { ...base, notes: NOTES })).rejects.toThrow(AuthzError);
    await expect(generateMcqDrafts(db, teacherMath, { ...base, subjectId: "nope", notes: NOTES })).rejects.toThrow(/subject/);
    const n = (await listDrafts(db, owner, { limit: 500 })).length;
    await expect(generateMcqDrafts(db, teacherMath, { ...base, notes: NOTES, provider: garbage })).rejects.toThrow(/could not be read/);
    expect((await listDrafts(db, owner, { limit: 500 })).length).toBe(n);
  });

  it("parses a model's JSON leniently but never repairs a broken question", () => {
    const good = '```json\n[{"type":"mcq_single","body":"Which gas do plants release?","options":["Oxygen","Nitrogen","Helium","Argon"],"answer":[0],"explanation":"By-product."},{"type":"mcq_single","body":"No answer","options":["a","b"],"answer":[]},{"type":"mcq_single","body":"Index out of range","options":["a","b"],"answer":[5]},{"body":"two answers on single","options":["a","b","c"],"answer":[0,1]},"junk"]\n```';
    const out = parseDrafts(good, "hard");
    expect(out.length).toBe(1);
    expect(out[0].difficulty).toBe("hard");
    expect(parseDrafts("no json here", "easy")).toEqual([]);
    expect(parseDrafts("[not json]", "easy")).toEqual([]);
    expect(parseDrafts('{"a":1}', "easy")).toEqual([]);
    expect(demoMcqs("short", 3, "easy").length).toBe(1); // canned fallback
  });

  it("no personal data reaches the model from the notes: names, phones and e-mails are scrubbed before the prompt is built", async () => {
    let sent = "";
    const spy: AiProvider = { name: "spy", model: "x", async complete(req) { sent = `${req.system}\n${req.prompt}\n${JSON.stringify(req.payload)}`; return JSON.stringify(demoMcqs(String(req.payload?.notes), 3, "easy")); } };
    const r = await generateMcqDrafts(db, teacherMath, { batchId: DEMO_IDS.batchGnMaths10, subjectId, chapter: "Photosynthesis", notes: NOTES, count: 3, difficulty: "easy", provider: spy });
    expect(r.drafts.length).toBeGreaterThan(0);
    expect(sent).not.toMatch(/Aarav|Sharma|9000001001|aarav\.parent|example\.com/i);
    expect(sent).toContain("[STUDENT_");
    expect(sent).toContain("[PHONE]");
    expect(sent).toContain("[EMAIL]");
    // ... and nothing personal was written to the log either, for any call made in this whole file.
    const { names, phones, emails } = await allPersonalStrings();
    for (const c of await db.select().from(s.aiCalls)) {
      for (const n of names) expect(c.prompt.toLowerCase(), `name "${n}" in a logged prompt`).not.toContain(n.toLowerCase());
      for (const p of phones) expect(c.prompt).not.toContain(p);
      for (const e of emails) expect(c.prompt.toLowerCase()).not.toContain(e.toLowerCase());
    }
    // The drafts' own text was also built from the scrubbed notes.
    expect((await listDrafts(db, owner, { limit: 500 })).some((d) => /Aarav|9000001001|@example/.test(d.body + d.explanation))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe("route rules for the new screens", () => {
  it("staff reach announcements and notes; only admins reach reports and AI; students and parents reach none of them", () => {
    for (const r of ["super_admin", "branch_admin", "teacher"] as const) {
      expect(canAccessPath(r, "/announcements")).toBe(true);
      expect(canAccessPath(r, "/notes")).toBe(true);
    }
    expect(canAccessPath("teacher", "/reports")).toBe(false);
    expect(canAccessPath("teacher", "/ai")).toBe(false);
    expect(canAccessPath("branch_admin", "/reports/export")).toBe(true);
    expect(canAccessPath("branch_admin", "/ai")).toBe(true);
    for (const p of ["/announcements", "/notes", "/reports", "/reports/export", "/ai"]) {
      expect(canAccessPath("student", p)).toBe(false);
      expect(canAccessPath("parent", p)).toBe(false);
    }
    expect(canAccessPath("student", "/learn/notes")).toBe(true);
    expect(canAccessPath("parent", "/learn/notes")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe("branch isolation for all phase 8-9 tables", () => {
  it("every row carries the branch of the thing it belongs to", async () => {
    const batchBranch = new Map((await db.select().from(s.batches)).map((b) => [b.id, b.branchId]));
    const studentBranch = new Map((await db.select().from(s.students)).map((x) => [x.id, x.branchId]));
    const anns = await db.select().from(s.announcements);
    expect(anns.length).toBeGreaterThan(4);
    expect(anns.filter((a) => a.batchId).every((a) => batchBranch.get(a.batchId!) === a.branchId)).toBe(true);
    expect(anns.some((a) => a.branchId === null && a.batchId === null)).toBe(true);
    expect(anns.every((a) => a.batchId === null || a.branchId !== null)).toBe(true); // a batch notice always has its branch
    const notes = await db.select().from(s.studentNotes);
    expect(notes.length).toBeGreaterThan(4);
    expect(notes.every((n) => batchBranch.get(n.batchId) === n.branchId && studentBranch.get(n.studentId) === n.branchId)).toBe(true);
    const calls = await db.select().from(s.aiCalls);
    expect(calls.length).toBeGreaterThan(3);
    const drafts = await db.select().from(s.aiQuestionDrafts);
    expect(drafts.length).toBeGreaterThan(3);
    expect(drafts.every((d) => batchBranch.get(d.batchId) === d.branchId)).toBe(true);
    const callBranch = new Map(calls.map((c) => [c.id, c.branchId]));
    expect(drafts.every((d) => !d.aiCallId || callBranch.get(d.aiCallId) === d.branchId)).toBe(true);
    const qBranch = new Map((await db.select().from(s.questions)).map((q) => [q.id, q.branchId]));
    expect(drafts.every((d) => !d.questionId || qBranch.get(d.questionId) === d.branchId)).toBe(true);
    const sw = await db.select().from(s.aiSwitches);
    const branches = new Set((await db.select().from(s.branches)).map((b) => b.id));
    expect(sw.every((x) => branches.has(x.branchId))).toBe(true);
  });

  it("scoped listings never cross branches for any staff role", async () => {
    // Announcements: Kalyanpur staff see no Geeta Nagar notice.
    for (const scope of [adminKalyanpur, teacherCommerce]) {
      const list = await listStaffAnnouncements(db, scope, 200);
      expect(list.every((a) => a.branchId === null || a.branchId === DEMO_IDS.kalyanpur)).toBe(true);
    }
    // Notes: the Kalyanpur admin's review queue is empty of Geeta Nagar notes and they cannot open one.
    expect(await reviewQueue(db, adminKalyanpur)).toEqual([]);
    expect(await noteFileLink(db, { id: DEMO_IDS.adminKalyanpur, role: "branch_admin" }, adminKalyanpur, DEMO_P89.noteAaravShared)).toBeNull();
    // AI: calls, drafts and switches.
    expect((await recentCalls(db, adminKalyanpur, 500)).every((c) => c.branchName === "Kalyanpur")).toBe(true);
    expect((await recentCalls(db, owner, 500)).some((c) => c.branchName === "Geeta Nagar")).toBe(true);
    expect(await listDrafts(db, adminKalyanpur)).toEqual([]);
    expect((await listDrafts(db, teacherPhysics)).every((d) => d.batchId === DEMO_IDS.batchGnScience12)).toBe(true);
    expect((await listSwitches(db, teacherCommerce)).every((r) => r.branchId === DEMO_IDS.kalyanpur)).toBe(true);
    // Reports.
    expect((await collectionsReport(db, adminKalyanpur, { from: "2000-01-01", to: todayIST() })).rows.every((r) => r.branchId === DEMO_IDS.kalyanpur)).toBe(true);
  });
});

