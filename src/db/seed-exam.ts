import bcrypt from "bcryptjs";
import { sql } from "drizzle-orm";
import { addDays, todayIST } from "@/lib/money";
import { UserError } from "@/lib/errors";
import { createAnnouncement } from "@/server/announcements";
import { createCertificateRequest, createLeaveRequest } from "@/server/requests";
import { makeScope } from "@/server/scope";
import { formatHm } from "@/server/timetable";
import { demoSeedFile } from "@/server/storage/demo-files";
import type { DB } from "./index";
import * as s from "./schema";
import { DEMO_PASSWORD } from "./seed";
import { account, branchId, courses, demoPhone, desk, examId, groupIndex, groups, owner, pilotAccounts, practice, studentId, teachers, topics, type Subject } from "./exam-config";
import { seedHistory } from "./exam-history";
import { seedExamStore } from "./exam-store";
import { seedExamLive } from "./exam-live";

const names = "Aditi Aman Anjali Prateek Isha Shivam Riya Aditya Shreya Danish Nisha Vivek Priya Ravi Sakshi Ashish Farah Yash Divya Mayank Saumya Akash Pooja Arjun Muskan Rohan Sneha Nikhil Prachi Kunal".split(" ");
const surnames = "Tiwari Yadav Gupta Mishra Verma Singh Maurya Shukla Srivastava Pal Patel Dubey Pandey Tripathi Kushwaha Dixit Sahu Jain Nishad Chaurasia Awasthi Saxena Sharma".split(" ");
const guardians = "Sunita Rajesh Sushila Dinesh Manju Manoj Usha Pankaj Shalini Suresh".split(" ");
const teacherFor = (subject: Subject) => teachers[{
  Maths: 0, Reasoning: 1, English: 2, "GK/GS": 3, Hindi: 2, Physics: 0,
  "Computer awareness": 1, "Banking awareness": 3, "UP general knowledge": 3,
  "English literature": 2, "Data interpretation": 0,
}[subject]];

export async function seedExam(db: DB, loadStore = seedExamStore) {
  await db.transaction(async (raw) => {
    const tx = raw as unknown as DB;
    await tx.execute(sql`lock table users, branches, programmes in share row exclusive mode`);
    if ((await tx.select({ id: s.users.id }).from(s.users).limit(1)).length) throw new UserError("Database already has users. No changes made.");
    if ((await tx.select({ id: s.branches.id }).from(s.branches).limit(1)).length || (await tx.select({ id: s.programmes.id }).from(s.programmes).limit(1)).length) {
      throw new UserError("Use an empty, migrated pitch database.");
    }
    const today = todayIST();
    const day = (offset: number) => addDays(today, offset);
    const phone = "9956309638";
    await tx.insert(s.branches).values({ id: branchId, name: "Gaurav Classes", code: "GC", address: "To be confirmed", phone, receiptPrefix: "GC", upiVpa: "sample.do-not-pay@invalid", upiName: "Sample only" });
    const learners = Array.from({ length: 180 }, (_, i) => {
      const first = names[i % names.length];
      const alternateSurname = ["Danish", "Farah"].includes(first);
      const last = alternateSurname ? ["Khan", "Ansari", "Siddiqui", "Ali", "Sheikh", "Mirza"][Math.floor(i / names.length)] : surnames[(i * 7) % surnames.length];
      const name = first + " " + last;
      const guardianName = (alternateSurname ? "Salma" : guardians[i % guardians.length]) + " " + last;
      const student = account(i ? 3000 + i : 21, "student", name);
      const parent = account(i ? 4000 + i : 31, "parent", guardianName);
      const batch = groups[groupIndex(i)];
      const joined = i < 10 ? -94 : -94 + (i * 37) % 86;
      return { student, parent, joined, batch, row: {
        id: studentId(i), branchId, userId: student.id, name, phone: student.phone, guardianName, guardianPhone: parent.phone,
        className: courses[batch.course].name, createdAt: new Date(day(joined) + "T09:00:00+05:30"),
      } };
    });
    const families = learners.filter((_, i) => i % 3 === 0);
    const users = [owner, desk, ...teachers, ...learners.map(l => l.student), ...families.map(l => l.parent)];
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
    await tx.insert(s.users).values(users.map(u => ({ ...u, passwordHash })));
    await tx.insert(s.aiSwitches).values({ branchId, feature: "assistant", enabled: true, updatedBy: owner.id });
    await tx.insert(s.userBranches).values(users.slice(1).map(u => ({ userId: u.id, branchId })));
    await tx.insert(s.branchContacts).values({ branchId, officePhone: phone, timings: "Sample · 06:00 to 21:00" });
    await tx.insert(s.branchKeyContacts).values({ branchId, role: "Front desk", name: desk.name, phone: desk.phone });
    await tx.insert(s.programmes).values(courses.map(({ name, description }, i) => ({ id: examId(100 + i), name, description })));
    const subjects = courses.flatMap((c, i) => c.subjects.map((name, j) => ({ id: examId(500 + i * 10 + j), programmeId: examId(100 + i), name })));
    await tx.insert(s.subjects).values(subjects);
    const plans = courses.map((c, i) => ({ id: examId(200 + i), branchId, name: c.name + " · Sample", totalPaise: c.fee * 100, instalments: 3, gapDays: 45 }));
    await tx.insert(s.feePlans).values(plans);
    await tx.insert(s.batches).values(groups.map(({ id, course, startMin, name }) => ({
      id, branchId, programmeId: examId(100 + course), name, timing: `Daily · ${formatHm(startMin)}–${formatHm(startMin + 90)}`,
      capacity: [30, 24, 28, 20, 22, 26, 20, 24][course], feePlanId: plans[course].id, startDate: day(-95), endDate: day(90),
    })));
    await tx.insert(s.batchTeachers).values(groups.flatMap(g => [...new Set(courses[g.course].subjects.map(teacherFor))].map(t => ({ batchId: g.id, teacherId: t.id }))));
    await tx.insert(s.timetableSlots).values(groups.flatMap((g, i) => Array.from({ length: 7 }, (_, j) => {
      const list = courses[g.course].subjects;
      const subject = list[(i + j) % list.length];
      return { branchId, batchId: g.id, weekday: j + 1, startMin: g.startMin, endMin: g.startMin + 90, room: "Hall " + (1 + i % 2), teacherId: teacherFor(subject).id, subject };
    })));
    await tx.insert(s.students).values(learners.map(l => l.row));
    await tx.insert(s.parentLinks).values(families.map(l => ({ branchId, parentUserId: l.parent.id, studentId: l.row.id })));
    await seedHistory(tx, today, learners.map(l => l.joined), plans);
    await tx.update(s.timetableOccurrences).set({ teacherId: null }).where(sql`batch_id = ${groups[1].id} and date = ${day(1)}`);
    await tx.insert(s.storeProducts).values({ branchId, name: "Sample · SSC arithmetic workbook", kind: "Book", stock: 2, price: 15000, mrp: 15000 });
    const classId = examId(98001);
    const hostId = teachers[0].id;
    await tx.insert(s.liveClasses).values({ id: classId, branchId, batchId: groups[0].id, hostId,
      title: "Sample · Successive discounts", source: "board", plannedAt: new Date(day(-1) + "T06:00:00+05:30"),
      startedAt: new Date(day(-1) + "T06:00:00+05:30"), endedAt: new Date(day(-1) + "T07:00:00+05:30") });
    await tx.insert(s.liveMessages).values([
      { branchId, classId, userId: hostId, kind: "stroke", body: { tool: "text", ink: "#1a1a1d", points: [50, 80], page: 1, text: "Successive discounts change the base. Start at 100. After 10% off, 90 remains. Another 20% off leaves 72." } },
      { branchId, classId, userId: learners[0].student.id, kind: "doubt", body: { text: "Why can't we add the two discounts?" } },
      { branchId, classId, userId: hostId, kind: "chat", body: { text: "Multiply the remaining fractions. Compare the final price with the original price." } },
    ]);
    await seedLearning(tx, day);
    const now = new Date();
    await loadStore(tx, learners.map(l => l.row), now);
    const scope = makeScope({ ...owner, branchIds: [] });
    await createAnnouncement(tx, scope, { target: "branch", branchId, title: "Timed practice is open", body: "Open Tests for a fresh set. Keep rough paper ready and check the penalty for wrong answers before starting.", category: "exam", pinned: true });
    await createAnnouncement(tx, scope, { target: "batch", batchId: groups[0].id, title: "Bring your error log", body: "We will compare two ways to solve the train problem. Mark the step where you converted the units." });
    await seedExamLive(tx, now);
  });
}

async function seedLearning(db: DB, day: (offset: number) => string) {
  const ago = (days: number) => new Date(day(-days) + "T08:30:00+05:30");
  const units = groups.flatMap(g => courses[g.course].subjects.flatMap(subject => topics[subject].map((title, position) => {
    const teacher = teacherFor(subject);
    const covered = position < 2;
    return { branchId, batchId: g.id, subject, title, position, targetDate: day(position * 8 - 12), createdBy: teacher.id,
      coveredAt: covered ? ago(12 - position * 8) : null, coveredBy: covered ? teacher.id : null, coveredByName: covered ? teacher.name : "" };
  })));
  await db.insert(s.syllabusUnits).values(units);
  const lessons = groups.flatMap((g, i) => [0, 1].map(ord => {
    const english = g.course === 6;
    const subject = english ? "English" : "Maths";
    const teacher = teacherFor(subject);
    const title = topics[subject][ord];
    const storageRef = "demo/" + (english ? ["agreement", "vocabulary"] : ["percentages", "ratio"])[ord] + ".pdf";
    return { branchId, batchId: g.id, ord, title, subject, teacher, storageRef, id: examId(5000 + 2 * i + ord) };
  }));
  await db.insert(s.chapters).values(lessons.map(({ id, batchId, title, ord }) => ({ id, branchId, batchId, title, ord })));
  await db.insert(s.contentItems).values(lessons.map<typeof s.contentItems.$inferInsert>(({ id, batchId, title, teacher, storageRef, ord }, i) => ({
    id: examId(5100 + i), branchId, batchId, chapterId: id, type: ord ? "dpp" : "notes", title: title + (ord ? " practice set" : " revision sheet"), lang: "en", status: "published",
    storageKind: "demo", storageRef, sizeBytes: demoSeedFile(storageRef)!.length, allowDownload: true, createdBy: teacher.id, createdAt: ago(ord ? 1 : 5),
  })));
  await db.insert(s.contentProgress).values({ branchId, studentId: studentId(0), itemId: examId(5100), completed: true });
  await db.insert(s.homework).values(lessons.map(({ batchId, subject, title, teacher, ord }, i) => ({
    id: examId(5200 + i), branchId, batchId, subject, title: ord ? practice[Math.floor(i / 2)][0] : title + " · revision",
    details: ord ? practice[Math.floor(i / 2)][1] : "Read the revision sheet and write two examples of your own.",
    dueOn: day(ord ? 1 + i % 3 : -2), createdAt: ago(ord ? 1 : 5), createdBy: teacher.id, createdByName: teacher.name,
  })));
  await db.insert(s.homeworkDone).values(Array.from({ length: 145 }, (_, i) => {
    const homework = 5200 + 2 * groupIndex(i);
    const done = [{ studentId: studentId(i), homeworkId: examId(homework), doneAt: ago(3) }];
    if (i && i % 7 < 2 + i % 3) done.push({ studentId: studentId(i), homeworkId: examId(homework + 1), doneAt: new Date() });
    return done;
  }).flat());
  await db.insert(s.teacherRemarks).values(groups.map((g, i) => {
    const t = teacherFor(courses[g.course].subjects[0]);
    return { branchId, studentId: studentId(i), teacherId: t.id, teacherName: t.name, createdAt: ago(2),
      body: practice[i][2] };
  }));
  await db.insert(s.wins).values([0, 1].map(i => ({ branchId, studentName: i ? "Aman Shukla" : pilotAccounts[3].name, showName: true, exam: i ? "Bank PO" : "SSC CGL",
    result: i ? "Sample · Completed a week of timed practice" : "Sample · Perfect score in the ratio drill", createdBy: owner.id, createdByName: owner.name, createdAt: ago(3 + i * 5) })));
  await db.insert(s.registrationRequests).values(["Aparna Bajpai", "Naman Rathore", "Anshika Pal", "Mohit Shukla", "Sahil Khan", "Preeti Yadav"].map((name, i) => ({
    branchId, batchId: groups[i].id, name, phone: demoPhone(7000 + i), className: courses[i].name, message: i % 2 ? "Can I attend a trial session this week?" : "Please share the instalment dates.", createdAt: i ? ago(i) : new Date(),
  })));
  const file = "demo/ratio.pdf";
  await db.insert(s.studentNotes).values([0, 10, 20].map<typeof s.studentNotes.$inferInsert>((i) => ({ branchId, batchId: groups[0].id, studentId: studentId(i), title: "Ratio shortcuts", fileType: "pdf", storageKind: "demo", storageRef: file, sizeBytes: demoSeedFile(file)!.length, status: i === 20 ? "shared" : i ? "pending" : "private", reviewedAt: i === 20 ? new Date() : null, reviewedBy: i === 20 ? teachers[0].id : null })));
  await db.insert(s.studentDocuments).values({ branchId, studentId: studentId(0), category: "other", filename: "Practice record.pdf", contentType: "application/pdf", storageKind: "demo", storageKey: file, sizeBytes: demoSeedFile(file)!.length, uploadedBy: pilotAccounts[3].id });
  await createCertificateRequest(db, pilotAccounts[3], { type: "attendance", purpose: "Scholarship application" });
  await createLeaveRequest(db, pilotAccounts[4], { childId: studentId(0), kind: "leave", from: day(3), to: day(3), reason: "University practical exam" });
}
