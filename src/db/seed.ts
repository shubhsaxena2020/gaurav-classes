import bcrypt from "bcryptjs";
import { addDays, todayIST } from "@/lib/money";
import { applyFeePlanTx, recordPayment, type PaymentMode } from "@/server/fees";
import { makeScope } from "@/server/scope";
import { and, eq, sql } from "drizzle-orm";
import type { DB } from "./index";
import { auditLog, batches, feePlans, batchTeachers, branches, enrolments, programmes, registrationRequests, students, subjects, userBranches, users } from "./schema";

/** Fictional demo data only. Fixed ids so every serverless instance seeds an identical world. */
import { DEMO_PASSWORD } from "@/server/demo-access";
export { DEMO_PASSWORD };

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const DEMO_IDS = {
  geeta: id(101),
  kalyanpur: id(102),
  kakadeo: id(103),
  owner: id(1),
  adminGeeta: id(2),
  adminKalyanpur: id(3),
  teacherMath: id(11),
  teacherPhysics: id(12),
  teacherCommerce: id(13),
  teacherEnglish: id(14),
  student: id(21),
  student2: id(22),
  parent: id(31),
  parent2: id(32),
  progJunior: id(201),
  progCommerce: id(202),
  progScience: id(203),
  progBank: id(204),
  batchGnMaths10: id(301),
  batchGnScience12: id(302),
  batchKpCommerce12: id(303),
  batchKdBank: id(304),
  batchGnFoundation9: id(305),
  stuAarav: id(401),
  stuDiya: id(402),
  stuKabir: id(403),
  stuMeera: id(404),
  stuRohan: id(405),
  stuIshita: id(406),
  stuNeha: id(407),
  stuVivaan: id(408),
  stuDemo: id(409),
  stuDemo2: id(410),
} as const;

export const DEMO_LOGINS = [
  { role: "Owner", phone: "9000000001", email: "owner@demo.gauravclasses.test", name: "Demo Owner" },
  { role: "Centre admin", phone: "9000000002", email: "admin.geeta@demo.gauravclasses.test", name: "Demo Admin Geeta" },
  { role: "Centre admin (second login)", phone: "9000000003", email: "admin.kalyanpur@demo.gauravclasses.test", name: "Demo Admin Kalyanpur" },
  { role: "Teacher", phone: "9000000011", email: "teacher.math@demo.gauravclasses.test", name: "Demo Teacher Maths" },
  { role: "Student", phone: "9000000021", email: "student@demo.gauravclasses.test", name: "Demo Student" },
  { role: "Parent", phone: "9000000031", email: "parent@demo.gauravclasses.test", name: "Demo Parent" },
] as const;

/**
 * `seed(db)` loads the demo world as ONE centre ("Namak Factory"): the three fictional source branches below are created and then folded
 * into the first one by the very SQL of migration 0021, which also exercises that migration (clashing batch names, receipt numbers, cash
 * closes). `seed(db, { multiBranch: true })` keeps the three branches: it is the fixture the unit tests use to prove that scoping still
 * keeps one branch's data from another's (the engine is unchanged; the product just has one branch now).
 */
export async function seed(db: DB, opts: { multiBranch?: boolean } = {}) {
  await seedMultiBranch(db);
  if (opts.multiBranch) return;
  const { migrations } = await import("./migrations.generated");
  const m = migrations.find((x) => x.tag.startsWith("0021_"));
  if (!m) throw new Error("migration 0021 is missing");
  for (const stmt of m.statements) await db.execute(sql.raw(stmt));
  await db.update(branches).set({ code: "NF", receiptPrefix: "NF", address: "Demo address, Namak Factory, Kanpur", upiVpa: "demo.namakfactory@upi", upiName: "Gaurav Classes Namak Factory (demo)" }).where(eq(branches.id, DEMO_IDS.geeta));
  // The sample notices were written for three branches; in the one-centre demo they are plain centre notices.
  await db.execute(sql`update announcements set title = 'Parent meeting on Saturday', body = 'Parents are invited to a short meeting at 5 PM on Saturday to discuss the term plan.' where title = 'Geeta Nagar: parent meeting on Saturday'`);
  await db.execute(sql`update announcements set title = 'New commerce test series' where title = 'Kalyanpur: new commerce test series'`);
  await db.execute(sql`update announcements set body = replace(body, 'All branches stay closed', 'The centre stays closed') where body like 'All branches stay closed%'`);
  const { seedLive } = await import("./seed-live");
  await seedLive(db, DEMO_IDS);
  const { seedStore } = await import("./seed-store");
  await seedStore(db);
}

async function seedMultiBranch(db: DB) {
  const hash = bcrypt.hashSync(DEMO_PASSWORD, 10);
  await db.insert(branches).values([
    { id: DEMO_IDS.geeta, name: "Geeta Nagar", code: "GN", address: "Demo address, Geeta Nagar, Kanpur", phone: "9000000100", receiptPrefix: "GN", upiVpa: "demo.geetanagar@upi", upiName: "Gaurav Classes Geeta Nagar (demo)" },
    { id: DEMO_IDS.kalyanpur, name: "Kalyanpur", code: "KP", address: "Demo address, Kalyanpur, Kanpur", phone: "9000000101", receiptPrefix: "KP", upiVpa: "demo.kalyanpur@upi", upiName: "Gaurav Classes Kalyanpur (demo)" },
    { id: DEMO_IDS.kakadeo, name: "Kakadeo", code: "KD", address: "Demo address, Kakadeo, Kanpur", phone: "9000000102", receiptPrefix: "KD", upiVpa: "demo.kakadeo@upi", upiName: "Gaurav Classes Kakadeo (demo)" },
  ]);
  const u = (idv: string, role: typeof users.$inferInsert.role, name: string, phone: string, email: string) => ({
    id: idv, role, name, phone, email, passwordHash: hash,
  });
  await db.insert(users).values([
    u(DEMO_IDS.owner, "super_admin", "Demo Owner", "9000000001", "owner@demo.gauravclasses.test"),
    u(DEMO_IDS.adminGeeta, "branch_admin", "Demo Admin Geeta", "9000000002", "admin.geeta@demo.gauravclasses.test"),
    u(DEMO_IDS.adminKalyanpur, "branch_admin", "Demo Admin Kalyanpur", "9000000003", "admin.kalyanpur@demo.gauravclasses.test"),
    u(DEMO_IDS.teacherMath, "teacher", "Demo Teacher Maths", "9000000011", "teacher.math@demo.gauravclasses.test"),
    u(DEMO_IDS.teacherPhysics, "teacher", "Demo Teacher Physics", "9000000012", "teacher.physics@demo.gauravclasses.test"),
    u(DEMO_IDS.teacherCommerce, "teacher", "Demo Teacher Commerce", "9000000013", "teacher.commerce@demo.gauravclasses.test"),
    u(DEMO_IDS.teacherEnglish, "teacher", "Demo Teacher English", "9000000014", "teacher.english@demo.gauravclasses.test"),
    u(DEMO_IDS.student, "student", "Demo Student", "9000000021", "student@demo.gauravclasses.test"),
    u(DEMO_IDS.student2, "student", "Demo Student Two", "9000000022", "student2@demo.gauravclasses.test"),
    u(DEMO_IDS.parent, "parent", "Demo Parent", "9000000031", "parent@demo.gauravclasses.test"),
  ]);
  const ub = (userId: string, branchId: string) => ({ userId, branchId });
  await db.insert(userBranches).values([
    ub(DEMO_IDS.adminGeeta, DEMO_IDS.geeta),
    ub(DEMO_IDS.adminKalyanpur, DEMO_IDS.kalyanpur),
    ub(DEMO_IDS.teacherMath, DEMO_IDS.geeta),
    ub(DEMO_IDS.teacherPhysics, DEMO_IDS.geeta),
    ub(DEMO_IDS.teacherPhysics, DEMO_IDS.kakadeo),
    ub(DEMO_IDS.teacherCommerce, DEMO_IDS.kalyanpur),
    ub(DEMO_IDS.teacherEnglish, DEMO_IDS.kakadeo),
    ub(DEMO_IDS.student, DEMO_IDS.geeta),
    ub(DEMO_IDS.student2, DEMO_IDS.kalyanpur),
  ]);
  const now = Date.now();
  const ev = (mins: number, userId: string, userName: string, branchId: string | null, action: string, entity: string, entityId: string) => ({
    userId, userName, branchId, action, entity, entityId, details: {}, createdAt: new Date(now - mins * 60_000),
  });
  await db.insert(auditLog).values([
    ev(300, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.geeta, "branch.create", "branch", DEMO_IDS.geeta),
    ev(290, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.kalyanpur, "branch.create", "branch", DEMO_IDS.kalyanpur),
    ev(280, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.kakadeo, "branch.create", "branch", DEMO_IDS.kakadeo),
    ev(240, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.geeta, "staff.create", "user", DEMO_IDS.adminGeeta),
    ev(235, DEMO_IDS.owner, "Demo Owner", DEMO_IDS.kalyanpur, "staff.create", "user", DEMO_IDS.adminKalyanpur),
    ev(120, DEMO_IDS.adminGeeta, "Demo Admin Geeta", DEMO_IDS.geeta, "staff.create", "user", DEMO_IDS.teacherMath),
    ev(110, DEMO_IDS.adminKalyanpur, "Demo Admin Kalyanpur", DEMO_IDS.kalyanpur, "staff.create", "user", DEMO_IDS.teacherCommerce),
  ]);
  await seedAcademic(db);
  await seedFees(db);
  const { seedSchedule, seedContent } = await import("./seed-phase45");
  await seedSchedule(db);
  await seedContent(db);
  const { seedTests } = await import("./seed-phase67");
  await seedTests(db);
  const { seedComms } = await import("./seed-phase89");
  await seedComms(db);
}

/** Phase 2 demo content: programmes, batches, students, enrolments and two pending admission requests. */
async function seedAcademic(db: DB) {
  await db.insert(programmes).values([
    { id: DEMO_IDS.progJunior, name: "Class 9-10 (Board foundation)", description: "Maths, Science and English for board classes" },
    { id: DEMO_IDS.progCommerce, name: "Class 11-12 Commerce", description: "Accountancy, Business Studies, Economics" },
    { id: DEMO_IDS.progScience, name: "Class 11-12 Science", description: "Physics, Chemistry, Maths for boards and entrance exams" },
    { id: DEMO_IDS.progBank, name: "Bank and SSC", description: "Quantitative aptitude, reasoning, English, general awareness" },
  ]);
  const sub = (programmeId: string, names: string[]) => names.map((name) => ({ programmeId, name }));
  await db.insert(subjects).values([
    ...sub(DEMO_IDS.progJunior, ["Maths", "Science", "English", "Social Science"]),
    ...sub(DEMO_IDS.progCommerce, ["Accountancy", "Business Studies", "Economics"]),
    ...sub(DEMO_IDS.progScience, ["Physics", "Chemistry", "Maths"]),
    ...sub(DEMO_IDS.progBank, ["Quantitative Aptitude", "Reasoning", "English", "General Awareness"]),
  ]);
  await db.insert(batches).values([
    { id: DEMO_IDS.batchGnMaths10, branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progJunior, name: "Class 10 Morning", timing: "Mon-Sat, 7:00-9:00 AM", startDate: "2026-04-06", capacity: 40 },
    { id: DEMO_IDS.batchGnScience12, branchId: DEMO_IDS.geeta, programmeId: DEMO_IDS.progScience, name: "Class 12 Science Evening", timing: "Mon-Sun, 4:00-7:00 PM", startDate: "2026-04-13", capacity: 30 },
    { id: DEMO_IDS.batchKpCommerce12, branchId: DEMO_IDS.kalyanpur, programmeId: DEMO_IDS.progCommerce, name: "Class 12 Commerce A", timing: "Mon-Fri, 5:00-7:30 PM", startDate: "2026-04-06", capacity: 35 },
    { id: DEMO_IDS.batchKdBank, branchId: DEMO_IDS.kakadeo, programmeId: DEMO_IDS.progBank, name: "Bank PO Foundation", timing: "Mon-Sat, 8:00-10:00 AM", startDate: "2026-05-04", capacity: 50 },
  ]);
  await db.insert(batchTeachers).values([
    { batchId: DEMO_IDS.batchGnMaths10, teacherId: DEMO_IDS.teacherMath },
    { batchId: DEMO_IDS.batchGnScience12, teacherId: DEMO_IDS.teacherPhysics },
    { batchId: DEMO_IDS.batchGnScience12, teacherId: DEMO_IDS.teacherMath },
    { batchId: DEMO_IDS.batchKpCommerce12, teacherId: DEMO_IDS.teacherCommerce },
    { batchId: DEMO_IDS.batchKdBank, teacherId: DEMO_IDS.teacherEnglish },
  ]);
  const stu = (idv: string, branchId: string, name: string, phone: string, guardianName: string, guardianPhone: string, className: string, school: string, userId?: string) => ({
    id: idv, branchId, name, phone, guardianName, guardianPhone, className, school, userId: userId ?? null,
  });
  await db.insert(students).values([
    stu(DEMO_IDS.stuDemo, DEMO_IDS.geeta, "Demo Student", "9000000021", "Demo Parent", "9000000031", "10", "Demo Public School", DEMO_IDS.student),
    stu(DEMO_IDS.stuDemo2, DEMO_IDS.kalyanpur, "Demo Student Two", "9000000022", "Demo Guardian", "9000000032", "12", "Demo Inter College", DEMO_IDS.student2),
    stu(DEMO_IDS.stuAarav, DEMO_IDS.geeta, "Aarav Demo Sharma", "9000001001", "Demo Sharma", "9000002001", "10", "Demo Convent School"),
    stu(DEMO_IDS.stuDiya, DEMO_IDS.geeta, "Diya Demo Verma", "9000001002", "Demo Verma", "9000002002", "10", "Demo Girls School"),
    stu(DEMO_IDS.stuKabir, DEMO_IDS.geeta, "Kabir Demo Singh", "9000001003", "Demo Singh", "9000002003", "12", "Demo Inter College"),
    stu(DEMO_IDS.stuMeera, DEMO_IDS.geeta, "Meera Demo Gupta", "9000001004", "Demo Gupta", "9000002004", "12", "Demo Public School"),
    stu(DEMO_IDS.stuRohan, DEMO_IDS.kalyanpur, "Rohan Demo Mishra", "9000001005", "Demo Mishra", "9000002005", "12", "Demo Inter College"),
    stu(DEMO_IDS.stuIshita, DEMO_IDS.kalyanpur, "Ishita Demo Tiwari", "9000001006", "Demo Tiwari", "9000002006", "12", "Demo Convent School"),
    stu(DEMO_IDS.stuNeha, DEMO_IDS.kakadeo, "Neha Demo Yadav", "9000001007", "", "", "Graduate", "Demo College"),
    stu(DEMO_IDS.stuVivaan, DEMO_IDS.kakadeo, "Vivaan Demo Pandey", "9000001008", "", "", "Graduate", "Demo College"),
  ]);
  const ago = (n: number) => addDays(todayIST(), -n);
  let enrSeq = 800;
  const enr = (studentId: string, batchId: string, branchId: string, joinedOn: string) => ({ id: id(++enrSeq), studentId, batchId, branchId, joinedOn });
  await db.insert(enrolments).values([
    enr(DEMO_IDS.stuDemo, DEMO_IDS.batchGnMaths10, DEMO_IDS.geeta, ago(70)),
    enr(DEMO_IDS.stuAarav, DEMO_IDS.batchGnMaths10, DEMO_IDS.geeta, ago(70)),
    enr(DEMO_IDS.stuDiya, DEMO_IDS.batchGnMaths10, DEMO_IDS.geeta, ago(40)),
    enr(DEMO_IDS.stuKabir, DEMO_IDS.batchGnScience12, DEMO_IDS.geeta, ago(55)),
    enr(DEMO_IDS.stuMeera, DEMO_IDS.batchGnScience12, DEMO_IDS.geeta, ago(20)),
    enr(DEMO_IDS.stuDemo2, DEMO_IDS.batchKpCommerce12, DEMO_IDS.kalyanpur, ago(65)),
    enr(DEMO_IDS.stuRohan, DEMO_IDS.batchKpCommerce12, DEMO_IDS.kalyanpur, ago(50)),
    enr(DEMO_IDS.stuIshita, DEMO_IDS.batchKpCommerce12, DEMO_IDS.kalyanpur, ago(10)),
    enr(DEMO_IDS.stuNeha, DEMO_IDS.batchKdBank, DEMO_IDS.kakadeo, ago(30)),
    enr(DEMO_IDS.stuVivaan, DEMO_IDS.batchKdBank, DEMO_IDS.kakadeo, ago(30)),
  ]);
  await db.insert(registrationRequests).values([
    { id: id(501), branchId: DEMO_IDS.geeta, batchId: DEMO_IDS.batchGnMaths10, name: "Tanvi Demo Agarwal", phone: "9000001101", guardianName: "Demo Agarwal", guardianPhone: "9000002101", className: "10", school: "Demo Convent School", message: "Interested in the morning batch." },
    { id: id(502), branchId: DEMO_IDS.kalyanpur, batchId: DEMO_IDS.batchKpCommerce12, name: "Yash Demo Dubey", phone: "9000001102", guardianName: "Demo Dubey", guardianPhone: "9000002102", className: "12", school: "Demo Inter College", message: "" },
  ]);
}

/** Phase 3 demo content: fee plans, assigned fees and a spread of payments (partial, full, none) so dues and receipts have data. */
async function seedFees(db: DB) {
  const planId = (n: number) => id(600 + n);
  await db.insert(feePlans).values([
    { id: planId(1), branchId: DEMO_IDS.geeta, name: "Class 10 Annual", totalPaise: 36_000_00, instalments: 4, firstDueDays: 0, gapDays: 30 },
    { id: planId(2), branchId: DEMO_IDS.geeta, name: "Class 12 Science Annual", totalPaise: 60_000_00, instalments: 6, firstDueDays: 0, gapDays: 30 },
    { id: planId(3), branchId: DEMO_IDS.kalyanpur, name: "Class 12 Commerce Annual", totalPaise: 42_000_00, instalments: 4, firstDueDays: 0, gapDays: 30 },
    { id: planId(4), branchId: DEMO_IDS.kakadeo, name: "Bank PO Foundation", totalPaise: 24_000_00, instalments: 3, firstDueDays: 0, gapDays: 30 },
  ]);
  await db.update(batches).set({ feePlanId: planId(1) }).where(eq(batches.id, DEMO_IDS.batchGnMaths10));
  await db.update(batches).set({ feePlanId: planId(2) }).where(eq(batches.id, DEMO_IDS.batchGnScience12));
  await db.update(batches).set({ feePlanId: planId(3) }).where(eq(batches.id, DEMO_IDS.batchKpCommerce12));
  await db.update(batches).set({ feePlanId: planId(4) }).where(eq(batches.id, DEMO_IDS.batchKdBank));
  const sc = (adminId: string, name: string, branch: string) => makeScope({ id: adminId, name, role: "branch_admin", branchIds: [branch] });
  const gn = sc(DEMO_IDS.adminGeeta, "Demo Admin Geeta", DEMO_IDS.geeta);
  const kp = sc(DEMO_IDS.adminKalyanpur, "Demo Admin Kalyanpur", DEMO_IDS.kalyanpur);
  const kd = makeScope({ id: DEMO_IDS.owner, name: "Demo Owner", role: "super_admin", branchIds: [] });
  const fee = async (scope: ReturnType<typeof makeScope>, studentId: string, batchId: string, plan: number, discountPaise = 0, reason = "") => {
    const [e] = await db.select({ id: enrolments.id }).from(enrolments).where(and(eq(enrolments.studentId, studentId), eq(enrolments.batchId, batchId)));
    await db.transaction((tx) => applyFeePlanTx(tx as unknown as DB, scope, e.id, { feePlanId: planId(plan), discountPaise, discountReason: reason }));
    return e.id;
  };
  const e = {
    demo: await fee(gn, DEMO_IDS.stuDemo, DEMO_IDS.batchGnMaths10, 1),
    aarav: await fee(gn, DEMO_IDS.stuAarav, DEMO_IDS.batchGnMaths10, 1, 2_000_00, "Sibling discount"),
    diya: await fee(gn, DEMO_IDS.stuDiya, DEMO_IDS.batchGnMaths10, 1),
    kabir: await fee(gn, DEMO_IDS.stuKabir, DEMO_IDS.batchGnScience12, 2),
    meera: await fee(gn, DEMO_IDS.stuMeera, DEMO_IDS.batchGnScience12, 2),
    demo2: await fee(kp, DEMO_IDS.stuDemo2, DEMO_IDS.batchKpCommerce12, 3),
    rohan: await fee(kp, DEMO_IDS.stuRohan, DEMO_IDS.batchKpCommerce12, 3),
    ishita: await fee(kp, DEMO_IDS.stuIshita, DEMO_IDS.batchKpCommerce12, 3),
    neha: await fee(kd, DEMO_IDS.stuNeha, DEMO_IDS.batchKdBank, 4),
    vivaan: await fee(kd, DEMO_IDS.stuVivaan, DEMO_IDS.batchKdBank, 4),
  };
  const ago = (n: number) => addDays(todayIST(), -n);
  let paySeq = 900; // fixed ids so receipt links work on every serverless instance
  const pay = (scope: ReturnType<typeof makeScope>, enrolmentId: string, rupees: number, mode: PaymentMode, daysAgo: number, reference = "") =>
    recordPayment(db, scope, { id: id(++paySeq), enrolmentId, amountPaise: rupees * 100, mode, receivedOn: ago(daysAgo), reference });
  await pay(gn, e.demo, 9_000, "upi", 69, "DEMO UTR 100000000001");
  await pay(gn, e.demo, 9_000, "cash", 38);
  await pay(gn, e.aarav, 8_500, "cash", 69);
  await pay(gn, e.diya, 9_000, "cash", 39);
  await pay(gn, e.kabir, 10_000, "bank", 54, "DEMO NEFT 770001");
  await pay(gn, e.kabir, 10_000, "upi", 22, "DEMO UTR 100000000002");
  await pay(gn, e.meera, 10_000, "cash", 0);
  await pay(kp, e.demo2, 10_500, "cash", 64);
  await pay(kp, e.demo2, 10_500, "upi", 33, "DEMO UTR 200000000001");
  await pay(kp, e.demo2, 10_500, "cash", 3);
  await pay(kp, e.rohan, 10_500, "cash", 49);
  await pay(kp, e.ishita, 5_000, "upi", 0, "DEMO UTR 200000000002");
  await pay(kd, e.neha, 8_000, "cash", 29);
  await pay(kd, e.neha, 8_000, "cash", 0);
  void e.vivaan;
}
