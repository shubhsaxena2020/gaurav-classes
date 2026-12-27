import { beforeAll, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, schema as s, type DB } from "@/db";
import { branchId, examId, groups, pilotAccounts, studentId } from "@/db/exam-config";
import { seedExam } from "@/db/seed-exam";
import { makeScope } from "@/server/scope";
import { scriptedLlm } from "@/server/ai/agent/scripted";
import { confirmPending } from "@/server/ai/agent/pending";
import { ownerQueue } from "@/server/ai/agent/brief";
import { listInbox, unreadCount, remindFamily } from "@/server/notifications";
import { linkParent, unlinkParent } from "@/server/parents";
import type { Snapshot } from "@/lib/live";
import { roomCommand } from "@/server/live-room";

let db: DB;
const [owner, desk, teacher, student, parent] = pilotAccounts.map(u => makeScope({ ...u, branchIds: [branchId] }));
const ctx = (scope = owner) => ({ db, scope, ip: "", llm: scriptedLlm() });
const room = examId(9000);
beforeAll(async () => {
  db = await createTestDb(false);
  await seedExam(db, async () => {});
}, 120000);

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
