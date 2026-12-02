import { addDays, todayIST } from "@/lib/money";
import { demoStore } from "@/server/storage";
import { makeDemoPdf } from "@/server/storage/pdf";
import type { DB } from "./index";
import { DEMO_IDS } from "./seed";
import { attendanceMarks, attendanceSessions, batches, batchTeachers, chapters, contentItems, enrolments, students, timetableSlots } from "./schema";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Phase 4 demo content: a 40-pupil batch for the "mark 40 in 30 seconds" check, a weekly timetable and three weeks of attendance. */
export async function seedSchedule(db: DB) {
  await db.insert(batches).values({ id: DEMO_IDS.batchGnFoundation9, branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: "Class 9 Foundation", timing: "Mon-Fri, 5:00-6:30 PM", startDate: "2026-04-20", capacity: 45 });
  await db.insert(batchTeachers).values({ batchId: DEMO_IDS.batchGnFoundation9, teacherId: DEMO_IDS.teacherMath });
  const pupils = Array.from({ length: 40 }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    return { id: id(1100 + i), branchId: DEMO_IDS.geeta, name: `Demo Pupil ${n}`, phone: `90000031${n}`, guardianName: `Demo Guardian ${n}`, guardianPhone: `90000041${n}`, className: "9", school: "Demo Public School" };
  });
  await db.insert(students).values(pupils);
  const joined = addDays(todayIST(), -45);
  await db.insert(enrolments).values(pupils.map((p, i) => ({ id: id(1200 + i), studentId: p.id, batchId: DEMO_IDS.batchGnFoundation9, branchId: DEMO_IDS.geeta, joinedOn: joined })));

  const hm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
  const rows: (typeof timetableSlots.$inferInsert)[] = [];
  let n = 0;
  const add = (branchId: string, batchId: string, days: number[], start: string, end: string, room: string, teacherId: string, subject: string) => {
    for (const weekday of days) rows.push({ id: id(1300 + n++), branchId, batchId, weekday, startMin: hm(start), endMin: hm(end), room, teacherId, subject });
  };
  add(DEMO_IDS.geeta, DEMO_IDS.batchGnMaths10, [1, 2, 3, 4, 5, 6], "07:00", "09:00", "Room A", DEMO_IDS.teacherMath, "Maths");
  add(DEMO_IDS.geeta, DEMO_IDS.batchGnFoundation9, [1, 2, 3, 4, 5], "17:00", "18:30", "Room B", DEMO_IDS.teacherMath, "Maths");
  add(DEMO_IDS.geeta, DEMO_IDS.batchGnScience12, [1, 3, 5], "16:00", "17:30", "Lab 1", DEMO_IDS.teacherPhysics, "Physics");
  add(DEMO_IDS.geeta, DEMO_IDS.batchGnScience12, [2, 4, 6], "16:00", "17:30", "Room C", DEMO_IDS.teacherMath, "Maths");
  add(DEMO_IDS.kalyanpur, DEMO_IDS.batchKpCommerce12, [1, 2, 3, 4, 5], "17:00", "19:30", "Hall 1", DEMO_IDS.teacherCommerce, "Accountancy");
  add(DEMO_IDS.kakadeo, DEMO_IDS.batchKdBank, [1, 2, 3, 4, 5, 6], "08:00", "10:00", "Room 1", DEMO_IDS.teacherEnglish, "Reasoning");
  await db.insert(timetableSlots).values(rows);

  // Attendance for the last ~3 weeks of Class 10 Morning (Mon-Sat). Diya misses a lot (low-attendance flag), the demo student rarely.
  let seq = 0;
  for (let back = 1; back <= 24; back++) {
    const date = addDays(todayIST(), -back);
    if (new Date(`${date}T00:00:00Z`).getUTCDay() === 0) continue; // Sunday
    seq++;
    const sid = id(1400 + seq);
    await db.insert(attendanceSessions).values({ id: sid, branchId: DEMO_IDS.geeta, batchId: DEMO_IDS.batchGnMaths10, sessionDate: date, markedBy: DEMO_IDS.teacherMath, markedByName: "Demo Teacher Maths" });
    await db.insert(attendanceMarks).values([
      { sessionId: sid, studentId: DEMO_IDS.stuDemo, branchId: DEMO_IDS.geeta, status: seq % 10 === 0 ? "absent" : "present" },
      { sessionId: sid, studentId: DEMO_IDS.stuAarav, branchId: DEMO_IDS.geeta, status: seq % 5 === 0 ? "late" : "present" },
      { sessionId: sid, studentId: DEMO_IDS.stuDiya, branchId: DEMO_IDS.geeta, status: seq % 3 !== 0 ? "absent" : "present" },
    ]);
  }
}

/** Phase 5 demo content for two batches (so batch isolation is visible): live, draft and scheduled items, with real tiny PDFs. */
export async function seedContent(db: DB) {
  const files: Record<string, Buffer> = {
    "demo/algebra-notes.pdf": makeDemoPdf("Algebra: linear equations (demo notes)", ["Fictional demo notes for Class 10 Morning.", "1. Solve 2x + 3 = 11  ->  x = 4", "2. Solve 5x - 7 = 3x + 9  ->  x = 8", "Practice: finish exercise 3.1 in your textbook."]),
    "demo/algebra-dpp.pdf": makeDemoPdf("Algebra DPP 1 (demo, draft)", ["Fictional daily practice problems.", "Not visible to students until published."]),
    "demo/accounts-notes.pdf": makeDemoPdf("Partnership accounts (demo notes)", ["Fictional demo notes for Class 12 Commerce A.", "Profit sharing ratio, interest on capital, drawings."]),
  };
  for (const [k, v] of Object.entries(files)) await demoStore.put(k, v, "application/pdf");
  await db.insert(chapters).values([
    { id: id(1501), branchId: DEMO_IDS.geeta, batchId: DEMO_IDS.batchGnMaths10, title: "Algebra", ord: 1 },
    { id: id(1502), branchId: DEMO_IDS.geeta, batchId: DEMO_IDS.batchGnMaths10, title: "Geometry", ord: 2 },
    { id: id(1503), branchId: DEMO_IDS.kalyanpur, batchId: DEMO_IDS.batchKpCommerce12, title: "Partnership accounts", ord: 1 },
  ]);
  const YT = "M7lc1UVf-VE";
  const soon = new Date(Date.now() + 3 * 24 * 3600_000);
  const g = DEMO_IDS.geeta;
  const m10 = DEMO_IDS.batchGnMaths10;
  const kp = DEMO_IDS.kalyanpur;
  const kpb = DEMO_IDS.batchKpCommerce12;
  type Item = typeof contentItems.$inferInsert;
  const it = (n: number, branchId: string, batchId: string, chapter: number, type: Item["type"], title: string, ord: number, extra: Partial<Item>): Item => ({
    id: id(1600 + n), branchId, batchId, chapterId: id(1500 + chapter), type, title, ord, storageKind: "demo", storageRef: "", ...extra,
  });
  await db.insert(contentItems).values([
    it(1, g, m10, 1, "video", "Linear equations in one variable (demo lecture)", 1, { status: "published", storageKind: "youtube", storageRef: YT }),
    it(2, g, m10, 1, "notes", "Algebra notes (PDF)", 2, { status: "published", storageRef: "demo/algebra-notes.pdf", sizeBytes: files["demo/algebra-notes.pdf"].length, allowDownload: true }),
    it(3, g, m10, 1, "dpp", "Algebra DPP 1 (draft)", 3, { status: "draft", storageRef: "demo/algebra-dpp.pdf", sizeBytes: files["demo/algebra-dpp.pdf"].length }),
    it(4, g, m10, 2, "video", "Triangles and similarity (scheduled)", 1, { status: "published", publishAt: soon, storageKind: "youtube", storageRef: YT }),
    it(5, kp, kpb, 3, "notes", "Partnership accounts notes (PDF)", 1, { status: "published", storageRef: "demo/accounts-notes.pdf", sizeBytes: files["demo/accounts-notes.pdf"].length, allowDownload: true }),
    it(6, kp, kpb, 3, "video", "Admission of a partner (demo lecture)", 2, { status: "published", storageKind: "youtube", storageRef: YT }),
  ]);
}
