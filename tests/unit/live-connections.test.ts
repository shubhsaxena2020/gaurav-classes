import { beforeAll, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, type DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { enrolments, students } from "@/db/schema";
import { AuthzError } from "@/lib/errors";
import { safePath } from "@/lib/same-origin";
import { todayIST } from "@/lib/money";
import { makeScope } from "@/server/scope";
import { createRoom, roomFor } from "@/server/live-classes";
import { roomCommand } from "@/server/live-room";
import { listInbox } from "@/server/notifications";
import { saveSubscription, setPushTransport } from "@/server/push";
import { drain } from "@/server/jobs";

const teacher = makeScope({ id: ids.teacherMath, name: "Teacher", role: "teacher", branchIds: [ids.geeta] });
const student = makeScope({ id: ids.student, name: "Student", role: "student", branchIds: [ids.geeta] });
const input = { batchId: ids.batchGnMaths10, title: "Live maths", source: "youtube", link: "abcdefghijk", time: "2099-01-01T15:00" };
let db: DB;
beforeAll(async () => { db = await createTestDb("multi"); });

it("keeps only local sign-in return paths", () => {
  for (const path of ["//outside.test", "/\\outside.test", "/\t/outside.test", "https://outside.test"]) expect(safePath(path, "/home")).toBe("/home");
  expect(safePath("/classes/abc", "/home")).toBe("/classes/abc");
});

it("plans and starts once, includes late enrolments and respects the parent rule and push audience", async () => {
  for (const name of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) vi.stubEnv(name, "test");
  const sent: string[] = [];
  setPushTransport(async t => { sent.push(t.endpoint.split("/").pop()!); return { ok: true }; });
  try {
    for (const id of [ids.student, ids.student2, ids.parent]) await saveSubscription(db, id, {
      endpoint: "https://fcm.googleapis.com/fcm/send/" + id, keys: { p256dh: "a".repeat(32), auth: "b".repeat(32) },
    });
    await db.update(students).set({ active: false }).where(eq(students.id, ids.stuDiya));
    const plan = { ...input, requestId: crypto.randomUUID() };
    const id = await createRoom(db, teacher, plan);
    expect(await createRoom(db, teacher, plan)).toBe(id);
    const notices = async (user: string) => (await listInbox(db, user)).rows.filter(r => r.liveClassId === id).map(r => r.kind);
    expect(await notices(ids.student)).toEqual(["class_planned"]);
    expect(await notices(ids.student2)).toEqual([]);
    expect(await notices(ids.parent)).toEqual(["class_planned"]);
    const other = await createRoom(db, teacher, { ...input, batchId: ids.batchGnScience12 });
    await expect(roomFor(db, student, other)).rejects.toThrow(AuthzError);
    await db.insert(enrolments).values({ batchId: ids.batchGnScience12, studentId: ids.stuDemo, branchId: ids.geeta, joinedOn: todayIST() });
    expect((await roomFor(db, student, other)).id).toBe(other);
    await roomCommand(db, teacher, id, { type: "start" });
    await expect(roomCommand(db, teacher, id, { type: "start" })).rejects.toThrow(/already started/);
    expect(await notices(ids.student)).toEqual(["class_started", "class_planned"]);
    expect(await notices(ids.parent)).toEqual(["class_planned"]);
    await drain(db);
    await drain(db);
    expect(sent.sort()).toEqual([ids.student, ids.student, ids.parent].sort());
    await roomCommand(db, teacher, id, { type: "end", recording: "" });
    expect((await roomFor(db, student, id)).recording).toBe(input.link);
  } finally {
    setPushTransport();
    vi.unstubAllEnvs();
  }
});
