import { addDays } from "@/lib/money";
import { paperId } from "@/db/exam-config";
import { shiftSampleDay } from "@/db/exam-live";
import { studentContext } from "@/server/access";
import { listRooms, roomFor } from "@/server/live-classes";
import { publishResults, startAttempt, studentTests, submitAttempt } from "@/server/tests";
import { beforeAll, expect, it, vi } from "vitest";
import { requestAdmissionAction } from "@/actions/public";
import { and, eq } from "drizzle-orm";
import { createTestDb, schema as s, type DB } from "@/db";
import { branchId, examId, groups, pilotAccounts, studentId } from "@/db/exam-config";
import { seedExam } from "@/db/seed-exam";
import { toActionError } from "@/lib/action";
import { todayIST } from "@/lib/money";
import { feeChoices } from "@/server/store-products";
import { issueBill } from "@/server/store-bills";
import { reverseBill } from "@/server/store-orders";
import { setEnrolmentFee } from "@/server/fees";
import { makeScope } from "@/server/scope";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import { confirmPending } from "@/server/ai/agent/pending";
import { ownerQueue } from "@/server/ai/agent/brief";
import { listInbox, unreadCount, remindFamily } from "@/server/notifications";
import { linkParent, unlinkParent } from "@/server/parents";
import type { Snapshot } from "@/lib/live";
import { roomCommand } from "@/server/live-room";

let db: DB;
vi.mock("@/lib/auth", () => ({ clientIp: async () => "local-review" }));
vi.mock("@/db", async original => ({ ...await original<typeof import("@/db")>(), getDb: () => db }));
const [owner, desk, teacher, student, parent] = pilotAccounts.map(u => makeScope({ ...u, branchIds: [branchId] }));
const ctx = (scope = owner) => ({ db, scope, ip: "", llm: scriptedLlm() });
const room = examId(9000);
beforeAll(async () => {
  db = await createTestDb(false);
  await seedExam(db, async () => {});
}, 240000);

it("invalidates a doubt preview when the host loses the batch", async () => {
  const queue = await ownerQueue(ctx(), branchId);
  const card = queue.cards.find(x => x.preview.lines[0].label === "Doubt" && x.preview.title.includes("Squares"))!;
  const removed = await db.delete(s.batchTeachers).where(and(eq(s.batchTeachers.teacherId, teacher.userId), eq(s.batchTeachers.batchId, groups[0].id))).returning();
  try {
    expect((await confirmPending(db, owner, card.actionId)).ok).toBe(false);
    expect((await listInbox(db, teacher.userId)).rows.some(r => r.body === card.preview.lines[0].value)).toBe(false);
  } finally { await db.insert(s.batchTeachers).values(removed); }
});

it("hides unlinked fee reminders and keeps the sibling inbox and count", async () => {
  const kid = studentId(1);
  await linkParent(db, desk, kid, { name: parent.userName, phone: pilotAccounts[4].phone, password: "" });
  await remindFamily(db, owner, branchId, studentId(0), "Fees reminder", "First child");
  await remindFamily(db, owner, branchId, kid, "Fees reminder", "Second child");
  const inbox = async () => (await listInbox(db, parent.userId)).rows.map(r => r.body);
  expect(await inbox()).toContain("Second child");
  const count = await unreadCount(db, parent.userId);
  await unlinkParent(db, desk, kid, parent.userId);
  expect(await inbox()).not.toContain("Second child");
  expect(await inbox()).toContain("First child");
  expect(await unreadCount(db, parent.userId)).toBeLessThan(count);
});

it("shows classmates the same short name in chat and People", async () => {
  const other = { ...student, userId: examId(3010) };
  const sync = (scope: typeof student) => roomCommand(db, scope, room, { type: "sync", heartbeat: true, after: 0 }) as Promise<Snapshot>;
  const own = await sync(student);
  const seen = await sync(other);
  const staff = await sync(teacher);
  const name = (v: typeof seen) => v.messages.find(m => m.userId === student.userId)!.name;
  expect(name(seen)).toBe(seen.people.find(p => p.id === student.userId)!.name);
  expect(name(own)).toBe(name(staff));
  expect(name(staff)).not.toBe(name(seen));
});

const issueFee = (line: Awaited<ReturnType<typeof feeChoices>>[number], paid: number) =>
  issueBill(db, desk, { name: "", phone: "", token: crypto.randomUUID(), mode: "cash", studentId: studentId(0), lines: [line], paid, round: false });

it("blocks reversal while a later instalment bill is open", async () => {
  const next = async () => (await feeChoices(db, desk, studentId(0)))[0];
  const one = await next();
  const a = await issueFee(one, one.price);
  const b = await issueFee(await next(), 0);
  expect(await reverseBill(db, desk, a.id, "Return fee", false, a.paid).catch(toActionError)).toMatchObject({ billId: b.id });
  await reverseBill(db, desk, b.id, "Cancel later", false, 0);
  await reverseBill(db, desk, a.id, "Return fee", false, a.paid);
  expect((await next()).instalmentId).toBe(one.instalmentId);
});

it("keeps billed instalments intact during a fee change", async () => {
  const [en] = await db.insert(s.enrolments).values({ studentId: studentId(0), branchId, batchId: groups[1].id, joinedOn: todayIST() }).returning();
  const assign = (discountPaise: number) => setEnrolmentFee(db, desk, en.id, { feePlanId: examId(201), discountPaise, discountReason: "Sample adjustment" });
  await assign(0);
  const line = async () => (await feeChoices(db, desk, studentId(0))).find(x => x.enrolmentId === en.id)!;
  const b = await issueFee(await line(), 0);
  expect(await assign(30000).catch(toActionError)).toMatchObject({ billId: b.id });
  expect((await line()).instalmentId).toBe(b.lines[0].instalmentId);
  await reverseBill(db, desk, b.id, "Change fee", false, 0);
  await assign(30000);
  expect((await line()).price).toBe(440000);
});

it("refresh replaces a released practice with one fresh paper", async () => {
  const id = paperId(0, 2);
  const c = (await studentContext(db, student.userId))!;
  const attempt = await startAttempt(db, c, id);
  await submitAttempt(db, c, attempt.id, {});
  const later = new Date(addDays(todayIST(), 8) + "T12:00:00+05:30");
  await publishResults(db, owner, id, true, later);
  const original = () => db.select().from(s.tests).where(eq(s.tests.id, id));
  const before = await original();
  await shiftSampleDay(db, later);
  await shiftSampleDay(db, later);
  expect(await original()).toEqual(before);
  const open = (await studentTests(db, c, later)).filter(t => t.state === "open" && t.batchId === groups[0].id);
  expect(open).toHaveLength(1);
  const bodies = async (testId: string) => (await db.select().from(s.testQuestions).where(eq(s.testQuestions.testId, testId))).map(q => q.body);
  const old = await bodies(id);
  const fresh = await bodies(open[0].id);
  expect(fresh).toHaveLength(8);
  expect(fresh.some(q => old.includes(q))).toBe(false);
});

it("refresh preserves confirmed rooms and the next rehearsal can confirm", async () => {
  const confirm = async (id: string) => {
    await roomCommand(db, owner, id, { type: "end", recording: "" });
    await roomCommand(db, owner, id, { type: "confirm", present: [studentId(0)] });
  };
  await shiftSampleDay(db, new Date());
  await confirm(room);
  const before = await roomFor(db, owner, room);
  await shiftSampleDay(db, new Date());
  await shiftSampleDay(db, new Date());
  expect(await roomFor(db, owner, room)).toEqual(before);
  const matches = async () => (await listRooms(db, student)).filter(r => r.title === before.title);
  expect(await matches()).toHaveLength(1);
  const next = (await matches())[0];
  expect(next.id).not.toBe(room);
  await confirm(next.id);
  expect((await roomFor(db, owner, next.id)).occurrenceId).not.toBe(before.occurrenceId);
  await shiftSampleDay(db, new Date());
  expect(await matches()).toHaveLength(1);
});

it("gives the same public form answer for new, repeated and changed enquiries", async () => {
  const form = new FormData();
  form.set("name", "Sample Applicant");
  form.set("phone", "9000009998");
  form.set("className", "SSC");
  const sent = await requestAdmissionAction({}, form);
  expect(sent.ok).toBe(true);
  expect(await requestAdmissionAction({}, form)).toEqual(sent);
  form.set("className", "Bank");
  expect(await Promise.all([requestAdmissionAction({}, form), requestAdmissionAction({}, form)])).toEqual([sent, sent]);
  expect(await db.$count(s.registrationRequests, eq(s.registrationRequests.phone, "9000009998"))).toBe(2);
});
