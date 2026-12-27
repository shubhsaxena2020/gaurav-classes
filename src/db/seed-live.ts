import type { DB } from "./index";
import { liveClasses, liveEvents, liveMessages } from "./schema";
import { todayIST } from "@/lib/money";

/** Called only while creating the fictional demo centre. */
export async function seedLive(db: DB, ids: { geeta: string; teacherMath: string; batchGnMaths10: string; student: string }) {
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * 60000);
  const later = new Date(Math.min(now + 75 * 60000, +new Date(todayIST() + "T23:59:59+05:30")));
  const common = { batchId: ids.batchGnMaths10, branchId: ids.geeta, hostId: ids.teacherMath, source: "board" as const };
  const [live] = await db.insert(liveClasses).values([
    { ...common, id: "00000000-0000-4000-8000-000000026001", title: "Speed maths · Squaring numbers", plannedAt: ago(21), startedAt: ago(21), question: "Which is 65²?  A 4025   B 4225   C 4325   D 4425", pollId: crypto.randomUUID() },
    { ...common, id: "00000000-0000-4000-8000-000000026002", title: "Ratios and percentages", plannedAt: later },
  ]).returning();
  const room = { branchId: ids.geeta, classId: live.id, userId: ids.teacherMath };
  const text = (x: number, y: number, label: string, ink = "#1a1a1d") => ({ ...room, kind: "stroke", body: { tool: "text", page: 1, points: [x, y], text: label, ink } });
  await db.insert(liveMessages).values([
    text(80, 95, "Square any number ending in 5", "#c62828"),
    text(80, 220, "35² = (3 × 4) × 100 + 25"),
    text(170, 310, "= 1200 + 25"),
    text(170, 400, "= 1225", "#17693d"),
    { ...room, kind: "stroke", body: { tool: "rectangle", ink: "#17693d", points: [145, 340, 362, 425], page: 1 } },
    text(80, 550, "Your turn    65² = ?", "#c62828"),
    { ...room, kind: "chat", body: { text: "Multiply the first digit by the next number. Then append 25." } },
    { ...room, userId: ids.student, kind: "doubt", body: { text: "Does this work for 105 too?" } },
  ]);
  const entries = ["class_started", "payment_recorded", "student_added", "admission_requested", "test_submitted", "notice_posted", "test_submitted", "admission_requested", "payment_recorded", "attendance_saved"];
  await db.insert(liveEvents).values(entries.map((kind, i) => ({ branchId: ids.geeta, kind, createdAt: ago([21, 20, 18, 17, 15, 13, 10, 8, 5, 1][i]),
    audience: i ? "admins" : "batch", payload: i ? {} : { classId: live.id, batchId: live.batchId } })));
}
