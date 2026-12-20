import { and, asc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { batches, batchTeachers, enrolments, feePlans, programmes, students, timetableOccurrences, timetableSlots, userBranches, users } from "@/db/schema";
import { parseDateCell, parsePhoneCell, parseTimeCell, parseWeekday } from "@/lib/csv-parse";
import { UserError } from "@/lib/errors";
import { addDays, formatDate, parseRupees, todayIST } from "@/lib/money";
import { createBatch } from "./academic";
import { applyFeePlanTx } from "./fees";
import { LOCK } from "./occurrences";
import type { Scope } from "./scope";
import { clean as cleanStudent } from "./students";
import { WEEKDAYS, findClashes, parseHm, placementClashes, type Clash, type ExistingSlot, type PlacedRow, type SlotCore } from "./timetable";

/**
 * What each kind of import reads, checks and writes. The checks are the same rules the forms use (the student form's `clean`, the batch form's
 * capacity / date / name / programme / teacher rules, `enrolStudent`'s closed / full / already-enrolled rules, `applyFeePlanTx`'s fee rules, and the
 * timetable's `findClashes` + `placementClashes`), run against data loaded once instead of one query per row so a 10,000-row file stays fast. The
 * commit re-checks against live data under the same locks the forms take.
 *
 * Natural keys (a re-import of the same file finds the row already there and skips it; existing rows are never overwritten):
 *   students    branch + phone + name (name compared ignoring case and repeated spaces)
 *   batches     branch + batch name (ignoring case)
 *   enrolments  student + batch
 *   timetable   batch + weekday + start + end
 */
export type ImportKind = "students" | "batches" | "enrolments" | "timetable";
export const IMPORT_KINDS: ImportKind[] = ["students", "batches", "enrolments", "timetable"];
export const isImportKind = (v: unknown): v is ImportKind => typeof v === "string" && (IMPORT_KINDS as string[]).includes(v);

export type Col = { key: string; label: string; required?: boolean; aliases?: string[]; hint: string };
export type RowError = { column: string; reason: string };
export type Data = Record<string, unknown>;
export type RawRow = { line: number; v: Record<string, string> };
export type Staged = { line: number; status: "new" | "update" | "exists" | "error"; data: Data; errors: RowError[] };
export type Outcome = { line: number; status: "created" | "updated" | "exists" | "failed"; error?: string };

/** The commit cannot go on and must leave nothing half done (a timetable clash that appeared since the dry run). Not retried. */
export class ImportAbort extends Error {}

export type ApplyCtx = { scope: Scope; branchId: string };
export type KindDef = {
  label: string;
  maxRows: number;
  /** Rows applied per transaction. */
  chunk: number;
  /** One transaction for the whole file, and a file with any bad row cannot be confirmed (a timetable is never half applied). */
  strict: boolean;
  columns: Col[];
  sample: string[][];
  validate(db: DB, ctx: ApplyCtx, rows: RawRow[]): Promise<{ rows: Staged[]; notes: string[] }>;
  apply(tx: DB, ctx: ApplyCtx, rows: { line: number; data: Data }[]): Promise<Outcome[]>;
};

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();
const nameKey = (s: string) => collapse(s).toLowerCase();
const studentKey = (phone: string, name: string) => `${phone}|${nameKey(name)}`;
const str = (d: Data, k: string) => String(d[k] ?? "");
const num = (d: Data, k: string) => Number(d[k] ?? 0);
const oneRow = (r: RawRow, status: Staged["status"], data: Data, errors: RowError[] = []): Staged => ({ line: r.line, status, data, errors });
const bad = (r: RawRow, errors: RowError[]): Staged => oneRow(r, "error", r.v, errors);
const chunksOf = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** Longest value each field may have (the same limits the forms enforce). */
const MAX = { name: 80, guardianName: 80, className: 40, school: 120, timing: 120, subject: 60 };

// ---------------------------------------------------------------------------------------------
// Students (and their guardian: name and phone live on the student record)
// ---------------------------------------------------------------------------------------------
const studentsKind: KindDef = {
  label: "Students and guardians",
  maxRows: 10_000,
  chunk: 500,
  strict: false,
  columns: [
    { key: "name", label: "Student name", required: true, aliases: ["student_name", "full_name"], hint: "2 to 80 letters." },
    { key: "phone", label: "Student mobile", required: true, aliases: ["mobile", "mobile_number", "phone_number", "student_phone"], hint: "10 digits. +91, spaces and a leading 0 are fine." },
    { key: "guardian_name", label: "Guardian name", aliases: ["parent_name", "father_name"], hint: "Optional." },
    { key: "guardian_phone", label: "Guardian mobile", aliases: ["parent_phone", "parent_mobile"], hint: "Optional, 10 digits." },
    { key: "class", label: "Class", aliases: ["class_name", "grade", "standard"], hint: "Optional, for example 10th." },
    { key: "school", label: "School", aliases: ["school_name"], hint: "Optional." },
  ],
  sample: [
    ["Sample Student One", "9000000100", "Sample Guardian", "9000000101", "10th", "Sample Public School"],
    ["Sample Student Two", "+91 90000 00102", "", "", "9th", ""],
  ],
  async validate(db, { branchId }, rows) {
    const existing = await db.select({ name: students.name, phone: students.phone }).from(students).where(and(eq(students.branchId, branchId), isNull(students.deletedAt)));
    const have = new Set(existing.map((e) => studentKey(e.phone, e.name)));
    const phonesInDb = new Map<string, number>();
    for (const e of existing) phonesInDb.set(e.phone, (phonesInDb.get(e.phone) ?? 0) + 1);
    const seen = new Map<string, number>();
    const phoneRows = new Map<string, number>();
    const out: Staged[] = [];
    for (const r of rows) {
      const errors: RowError[] = [];
      const name = collapse(r.v.name);
      if (name.length < 2) errors.push({ column: "name", reason: "Enter the student's name (at least 2 letters)." });
      else if (name.length > MAX.name) errors.push({ column: "name", reason: `Name is longer than ${MAX.name} characters.` });
      const phone = r.v.phone ? parsePhoneCell(r.v.phone) : null;
      if (!phone) errors.push({ column: "phone", reason: "Enter the student's mobile number." });
      else if (!phone.ok) errors.push({ column: "phone", reason: phone.error });
      let gPhone = "";
      if (r.v.guardian_phone) {
        const g = parsePhoneCell(r.v.guardian_phone);
        if (!g.ok) errors.push({ column: "guardian_phone", reason: g.error });
        else gPhone = g.value;
      }
      const gName = collapse(r.v.guardian_name);
      if (gName.length > MAX.guardianName) errors.push({ column: "guardian_name", reason: `Longer than ${MAX.guardianName} characters.` });
      if (r.v.class.length > MAX.className) errors.push({ column: "class", reason: `Longer than ${MAX.className} characters.` });
      if (r.v.school.length > MAX.school) errors.push({ column: "school", reason: `Longer than ${MAX.school} characters.` });
      if (errors.length || !phone?.ok) {
        out.push(bad(r, errors));
        continue;
      }
      const c = cleanStudent({ branchId, name, phone: phone.value, guardianName: gName, guardianPhone: gPhone, className: r.v.class, school: r.v.school });
      const key = studentKey(c.phone, c.name);
      const first = seen.get(key);
      if (first !== undefined) {
        out.push(bad(r, [{ column: "name", reason: `Same student and phone as row ${first} of this file.` }]));
        continue;
      }
      seen.set(key, r.line);
      phoneRows.set(c.phone, (phoneRows.get(c.phone) ?? 0) + 1);
      out.push(oneRow(r, have.has(key) ? "exists" : "new", { name: c.name, phone: c.phone, guardianName: c.guardianName, guardianPhone: c.guardianPhone, className: c.className, school: c.school }));
    }
    const shared = out.filter((o) => o.status === "new" && ((phonesInDb.get(str(o.data, "phone")) ?? 0) > 0 || (phoneRows.get(str(o.data, "phone")) ?? 0) > 1)).length;
    return { rows: out, notes: shared ? [`${shared} new student${shared === 1 ? " shares" : "s share"} a mobile number with another student. That is allowed (brothers and sisters), but check they are not typing mistakes.`] : [] };
  },
  async apply(tx, { branchId }, rows) {
    // Two imports into one branch at once must not both add the same student.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"gc-import-students:" + branchId}))`);
    const phones = [...new Set(rows.map((r) => str(r.data, "phone")))];
    const existing = phones.length ? await tx.select({ name: students.name, phone: students.phone }).from(students).where(and(eq(students.branchId, branchId), isNull(students.deletedAt), inArray(students.phone, phones))) : [];
    const have = new Set(existing.map((e) => studentKey(e.phone, e.name)));
    const insert: (typeof students.$inferInsert)[] = [];
    const out: Outcome[] = [];
    for (const r of rows) {
      const key = studentKey(str(r.data, "phone"), str(r.data, "name"));
      if (have.has(key)) {
        out.push({ line: r.line, status: "exists" });
        continue;
      }
      have.add(key);
      insert.push({ branchId, name: str(r.data, "name"), phone: str(r.data, "phone"), guardianName: str(r.data, "guardianName"), guardianPhone: str(r.data, "guardianPhone"), className: str(r.data, "className"), school: str(r.data, "school") });
      out.push({ line: r.line, status: "created" });
    }
    if (insert.length) await tx.insert(students).values(insert);
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Batches
// ---------------------------------------------------------------------------------------------
const batchesKind: KindDef = {
  label: "Batches",
  maxRows: 1_000,
  chunk: 50,
  strict: false,
  columns: [
    { key: "name", label: "Batch name", required: true, aliases: ["batch", "batch_name"], hint: "2 to 80 characters, unique in the branch." },
    { key: "programme", label: "Programme", required: true, aliases: ["program", "programme_name", "course"], hint: "Must match a programme name exactly (ignoring case)." },
    { key: "timing", label: "Timing", hint: "Optional text, for example Mon-Fri 5 to 7 pm." },
    { key: "start_date", label: "Start date", aliases: ["start"], hint: "Optional, DD/MM/YYYY." },
    { key: "end_date", label: "End date", aliases: ["end"], hint: "Optional, DD/MM/YYYY." },
    { key: "capacity", label: "Seats", aliases: ["seats"], hint: "1 to 500. Blank means 40." },
    { key: "teacher_phones", label: "Teacher mobiles", aliases: ["teachers", "teacher_phone"], hint: "Optional. Mobile numbers of this branch's teachers, separated by ; or |." },
    { key: "fee_plan", label: "Default fee plan", aliases: ["fee_plan_name"], hint: "Optional. A fee plan of this branch, by name." },
  ],
  sample: [
    ["Sample Batch A", "Junior", "Mon-Fri 5 to 7 pm", "01/04/2026", "31/03/2027", "40", "", ""],
    ["Sample Batch B", "Junior", "", "", "", "", "", ""],
  ],
  async validate(db, { branchId }, rows) {
    const [progs, plans, existing, teachers] = await Promise.all([
      db.select({ id: programmes.id, name: programmes.name, active: programmes.active }).from(programmes).where(isNull(programmes.deletedAt)),
      db.select({ id: feePlans.id, name: feePlans.name, active: feePlans.active }).from(feePlans).where(and(eq(feePlans.branchId, branchId), isNull(feePlans.deletedAt))),
      db.select({ name: batches.name, deleted: sql<boolean>`${batches.deletedAt} is not null` }).from(batches).where(eq(batches.branchId, branchId)),
      db
        .select({ id: users.id, phone: users.phone })
        .from(users)
        .innerJoin(userBranches, eq(userBranches.userId, users.id))
        .where(and(eq(userBranches.branchId, branchId), eq(users.role, "teacher"), eq(users.active, true), isNull(users.deletedAt))),
    ]);
    const progBy = new Map(progs.map((p) => [nameKey(p.name), p]));
    const planBy = new Map(plans.map((p) => [nameKey(p.name), p]));
    const teacherBy = new Map(teachers.map((t) => [t.phone, t.id]));
    const live = new Set(existing.filter((e) => !e.deleted).map((e) => nameKey(e.name)));
    const removed = new Set(existing.filter((e) => e.deleted).map((e) => nameKey(e.name)));
    const seen = new Map<string, number>();
    const out: Staged[] = [];
    for (const r of rows) {
      const errors: RowError[] = [];
      const name = collapse(r.v.name);
      if (name.length < 2) errors.push({ column: "name", reason: "Enter the batch name (at least 2 characters)." });
      else if (name.length > MAX.name) errors.push({ column: "name", reason: `Name is longer than ${MAX.name} characters.` });
      const prog = r.v.programme ? progBy.get(nameKey(r.v.programme)) : undefined;
      if (!r.v.programme) errors.push({ column: "programme", reason: "Enter the programme." });
      else if (!prog) errors.push({ column: "programme", reason: `No programme called "${r.v.programme}". Programmes are added by the owner on the Programmes page.` });
      else if (!prog.active) errors.push({ column: "programme", reason: `The programme "${prog.name}" is switched off.` });
      if (r.v.timing.length > MAX.timing) errors.push({ column: "timing", reason: `Longer than ${MAX.timing} characters.` });
      const start = parseDateCell(r.v.start_date);
      if (!start.ok) errors.push({ column: "start_date", reason: start.error });
      const end = parseDateCell(r.v.end_date);
      if (!end.ok) errors.push({ column: "end_date", reason: end.error });
      if (start.ok && end.ok && start.value && end.value && end.value < start.value) errors.push({ column: "end_date", reason: "The end date is before the start date." });
      let capacity = 40;
      if (r.v.capacity) {
        capacity = /^\d{1,4}$/.test(r.v.capacity) ? Number(r.v.capacity) : 0;
        if (capacity < 1 || capacity > 500) errors.push({ column: "capacity", reason: "Seats must be a whole number between 1 and 500." });
      }
      const teacherIds: string[] = [];
      for (const raw of r.v.teacher_phones.split(/[;|]/).map((s) => s.trim()).filter(Boolean)) {
        const p = parsePhoneCell(raw);
        if (!p.ok) errors.push({ column: "teacher_phones", reason: `"${raw}": ${p.error}` });
        else if (!teacherBy.has(p.value)) errors.push({ column: "teacher_phones", reason: `${p.value} is not a teacher of this branch.` });
        else if (!teacherIds.includes(teacherBy.get(p.value)!)) teacherIds.push(teacherBy.get(p.value)!);
      }
      let planId: string | null = null;
      if (r.v.fee_plan) {
        const plan = planBy.get(nameKey(r.v.fee_plan));
        if (!plan) errors.push({ column: "fee_plan", reason: `No fee plan called "${r.v.fee_plan}" in this branch.` });
        else if (!plan.active) errors.push({ column: "fee_plan", reason: `The fee plan "${plan.name}" is switched off.` });
        else planId = plan.id;
      }
      const key = nameKey(name);
      if (!errors.length && removed.has(key) && !live.has(key)) errors.push({ column: "name", reason: "A removed batch already used this name in this branch. Choose another name." });
      if (!errors.length) {
        const first = seen.get(key);
        if (first !== undefined) errors.push({ column: "name", reason: `Same batch name as row ${first} of this file.` });
      }
      if (errors.length) {
        out.push(bad(r, errors));
        continue;
      }
      seen.set(key, r.line);
      out.push(oneRow(r, live.has(key) ? "exists" : "new", { name, programmeId: prog!.id, timing: r.v.timing, startDate: start.ok && start.value ? start.value : null, endDate: end.ok && end.value ? end.value : null, capacity, feePlanId: planId, teacherIds }));
    }
    return { rows: out, notes: [] };
  },
  async apply(tx, { scope, branchId }, rows) {
    const names = rows.map((r) => str(r.data, "name").toLowerCase());
    const live = new Set(
      (await tx.select({ name: batches.name }).from(batches).where(and(eq(batches.branchId, branchId), isNull(batches.deletedAt), inArray(sql`lower(${batches.name})`, names)))).map((b) => b.name.toLowerCase()),
    );
    const out: Outcome[] = [];
    for (const r of rows) {
      if (live.has(str(r.data, "name").toLowerCase())) {
        out.push({ line: r.line, status: "exists" });
        continue;
      }
      try {
        // A savepoint per batch: a batch the form's own rules refuse is reported, and the others in the chunk still go in.
        await tx.transaction(async (sp) => {
          await createBatch(sp as unknown as DB, scope, {
            branchId,
            programmeId: str(r.data, "programmeId"),
            name: str(r.data, "name"),
            timing: str(r.data, "timing"),
            startDate: (r.data.startDate as string | null) ?? null,
            endDate: (r.data.endDate as string | null) ?? null,
            capacity: num(r.data, "capacity"),
            feePlanId: (r.data.feePlanId as string | null) ?? null,
            teacherIds: (r.data.teacherIds as string[]) ?? [],
          });
        });
        out.push({ line: r.line, status: "created" });
      } catch (e) {
        if (!(e instanceof UserError)) throw e;
        out.push({ line: r.line, status: "failed", error: e.message });
      }
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Enrolments
// ---------------------------------------------------------------------------------------------
const enrolmentsKind: KindDef = {
  label: "Enrolments",
  maxRows: 10_000,
  chunk: 250,
  strict: false,
  columns: [
    { key: "student_phone", label: "Student mobile", required: true, aliases: ["phone", "mobile", "student_mobile"], hint: "The student's mobile as already imported." },
    { key: "student_name", label: "Student name", aliases: ["name"], hint: "Needed only when several students share that mobile." },
    { key: "batch", label: "Batch", required: true, aliases: ["batch_name"], hint: "Must match a batch of this branch by name (ignoring case)." },
    { key: "joined_on", label: "Joined on", aliases: ["join_date", "date"], hint: "Optional, DD/MM/YYYY. Blank means the day of import." },
    { key: "fee_plan", label: "Fee plan", aliases: ["fee_plan_name"], hint: "Optional. A fee plan of this branch, by name. Blank leaves the fee unset." },
    { key: "discount", label: "Discount (rupees)", aliases: ["discount_rupees"], hint: "Optional, needs a fee plan." },
    { key: "discount_reason", label: "Discount reason", hint: "Required when there is a discount (3+ characters)." },
  ],
  sample: [
    ["9000000100", "Sample Student One", "Sample Batch A", "01/04/2026", "", "", ""],
    ["9000000102", "", "Sample Batch A", "", "", "", ""],
  ],
  async validate(db, { branchId }, rows) {
    const phones = new Set<string>();
    for (const r of rows) {
      const p = parsePhoneCell(r.v.student_phone);
      if (p.ok) phones.add(p.value);
    }
    const studs: { id: string; name: string; phone: string }[] = [];
    for (const part of chunksOf([...phones], 2000)) studs.push(...(await db.select({ id: students.id, name: students.name, phone: students.phone }).from(students).where(and(eq(students.branchId, branchId), isNull(students.deletedAt), inArray(students.phone, part)))));
    const byPhone = new Map<string, typeof studs>();
    for (const s of studs) byPhone.set(s.phone, [...(byPhone.get(s.phone) ?? []), s]);
    const [bs, counts, plans] = await Promise.all([
      db.select({ id: batches.id, name: batches.name, active: batches.active, capacity: batches.capacity }).from(batches).where(and(eq(batches.branchId, branchId), isNull(batches.deletedAt))),
      db.select({ batchId: enrolments.batchId, n: sql<number>`count(*)::int` }).from(enrolments).where(and(eq(enrolments.branchId, branchId), eq(enrolments.status, "active"))).groupBy(enrolments.batchId),
      db.select({ id: feePlans.id, name: feePlans.name, active: feePlans.active, totalPaise: feePlans.totalPaise }).from(feePlans).where(and(eq(feePlans.branchId, branchId), isNull(feePlans.deletedAt))),
    ]);
    const batchBy = new Map(bs.map((b) => [nameKey(b.name), b]));
    const seatsLeft = new Map(bs.map((b) => [b.id, b.capacity - (counts.find((c) => c.batchId === b.id)?.n ?? 0)]));
    const planBy = new Map(plans.map((p) => [nameKey(p.name), p]));
    const have = new Map<string, string>(); // student|batch -> status
    for (const part of chunksOf(studs.map((s) => s.id), 2000)) for (const e of await db.select({ s: enrolments.studentId, b: enrolments.batchId, status: enrolments.status }).from(enrolments).where(inArray(enrolments.studentId, part))) have.set(`${e.s}|${e.b}`, e.status);
    const seen = new Map<string, number>();
    const out: Staged[] = [];
    for (const r of rows) {
      const errors: RowError[] = [];
      const phone = r.v.student_phone ? parsePhoneCell(r.v.student_phone) : null;
      let stu: (typeof studs)[number] | undefined;
      if (!phone) errors.push({ column: "student_phone", reason: "Enter the student's mobile number." });
      else if (!phone.ok) errors.push({ column: "student_phone", reason: phone.error });
      else {
        const cands = (byPhone.get(phone.value) ?? []).filter((s) => !r.v.student_name || nameKey(s.name) === nameKey(r.v.student_name));
        if (!cands.length) errors.push({ column: r.v.student_name ? "student_name" : "student_phone", reason: r.v.student_name ? `No student called "${r.v.student_name}" with this mobile in this branch. Import the student first.` : "No student with this mobile in this branch. Import the student first." });
        else if (cands.length > 1) errors.push({ column: "student_name", reason: "Several students share this mobile. Add the student's name to say which one." });
        else stu = cands[0];
      }
      const batch = r.v.batch ? batchBy.get(nameKey(r.v.batch)) : undefined;
      if (!r.v.batch) errors.push({ column: "batch", reason: "Enter the batch." });
      else if (!batch) errors.push({ column: "batch", reason: `No batch called "${r.v.batch}" in this branch.` });
      const joined = parseDateCell(r.v.joined_on);
      if (!joined.ok) errors.push({ column: "joined_on", reason: joined.error });
      let fee: { feePlanId: string; discountPaise: number; discountReason: string } | null = null;
      if (r.v.fee_plan) {
        const plan = planBy.get(nameKey(r.v.fee_plan));
        if (!plan) errors.push({ column: "fee_plan", reason: `No fee plan called "${r.v.fee_plan}" in this branch.` });
        else if (!plan.active) errors.push({ column: "fee_plan", reason: `The fee plan "${plan.name}" is switched off.` });
        else {
          let discountPaise = 0;
          if (r.v.discount) {
            const d = parseRupees(r.v.discount);
            if (d === null) errors.push({ column: "discount", reason: "Enter the discount in rupees, for example 500." });
            else discountPaise = d;
          }
          if (discountPaise > plan.totalPaise) errors.push({ column: "discount", reason: "The discount is more than the fee." });
          if (discountPaise > 0 && collapse(r.v.discount_reason).length < 3) errors.push({ column: "discount_reason", reason: "Give a short reason for the discount." });
          fee = { feePlanId: plan.id, discountPaise, discountReason: collapse(r.v.discount_reason) };
        }
      } else if (r.v.discount) errors.push({ column: "discount", reason: "A discount needs a fee plan in the fee_plan column." });
      if (errors.length || !stu || !batch) {
        out.push(bad(r, errors));
        continue;
      }
      const key = `${stu.id}|${batch.id}`;
      const first = seen.get(key);
      if (first !== undefined) {
        out.push(bad(r, [{ column: "batch", reason: `Same student and batch as row ${first} of this file.` }]));
        continue;
      }
      seen.set(key, r.line);
      const data: Data = { studentId: stu.id, batchId: batch.id, joinedOn: joined.ok ? joined.value : "", fee };
      const prior = have.get(key);
      if (prior === "active") {
        out.push(oneRow(r, "exists", data));
        continue;
      }
      if (!batch.active) {
        out.push(bad(r, [{ column: "batch", reason: `The batch "${batch.name}" is closed.` }]));
        continue;
      }
      const left = seatsLeft.get(batch.id) ?? 0;
      if (left <= 0) {
        out.push(bad(r, [{ column: "batch", reason: `The batch "${batch.name}" is full (${batch.capacity} seats).` }]));
        continue;
      }
      seatsLeft.set(batch.id, left - 1);
      out.push(oneRow(r, prior ? "update" : "new", data));
    }
    return { rows: out, notes: out.some((o) => o.status === "update") ? ["Some students were enrolled in a batch before and left it (dropped or completed). Those rows re-enrol them, exactly as the Enrol button does."] : [] };
  },
  async apply(tx, { scope, branchId }, rows) {
    const batchIds = [...new Set(rows.map((r) => str(r.data, "batchId")))].sort();
    const studentIds = [...new Set(rows.map((r) => str(r.data, "studentId")))];
    // The batch rows are locked (in id order, so two imports cannot deadlock) exactly as the Enrol button does, so nobody takes a seat meanwhile.
    const bs = await tx.select().from(batches).where(and(inArray(batches.id, batchIds), eq(batches.branchId, branchId), isNull(batches.deletedAt))).orderBy(asc(batches.id)).for("update");
    const batchBy = new Map(bs.map((b) => [b.id, b]));
    const active = new Map((await tx.select({ batchId: enrolments.batchId, n: sql<number>`count(*)::int` }).from(enrolments).where(and(inArray(enrolments.batchId, batchIds), eq(enrolments.status, "active"))).groupBy(enrolments.batchId)).map((c) => [c.batchId, c.n]));
    const okStudents = new Set((await tx.select({ id: students.id }).from(students).where(and(inArray(students.id, studentIds), eq(students.branchId, branchId), isNull(students.deletedAt)))).map((s) => s.id));
    // ENROLMENT LOCK ORDER (global): enrolment rows are only ever locked in ASCENDING enrolments.id. The rows are file-ordered below and held to commit, while the assistant's fee
    // binding (ai/agent/bindings.ts recordFee) locks all of one student's enrolments ORDER BY id, so locking them lazily here (row by row, in file order) could cross that order
    // (this import holds e2 and wants e1 while the assistant holds e1 and wants e2). So every existing enrolment of the students in this chunk is locked up front, in one statement,
    // ORDER BY id. After that the loop only touches rows it already holds. manual collection (fees.ts recordPayment) and refunds lock ONE enrolment row at a time and never a second
    // while holding one, so they cannot close a cycle either. Batches are locked before enrolments, as above; nothing locks an enrolment and then a batch.
    const prior = new Map((await tx.select().from(enrolments).where(inArray(enrolments.studentId, studentIds)).orderBy(asc(enrolments.id)).for("update")).map((e) => [`${e.studentId}|${e.batchId}`, e]));
    const today = todayIST();
    const out: Outcome[] = [];
    const plain: { line: number; v: typeof enrolments.$inferInsert }[] = [];
    for (const r of rows) {
      const sid = str(r.data, "studentId");
      const bid = str(r.data, "batchId");
      const batch = batchBy.get(bid);
      const ex = prior.get(`${sid}|${bid}`);
      if (ex?.status === "active") {
        out.push({ line: r.line, status: "exists" });
        continue;
      }
      if (!batch || !okStudents.has(sid)) {
        out.push({ line: r.line, status: "failed", error: !batch ? "Batch not found." : "Student not found." });
        continue;
      }
      if (!batch.active) {
        out.push({ line: r.line, status: "failed", error: "This batch is closed." });
        continue;
      }
      const taken = active.get(bid) ?? 0;
      if (taken >= batch.capacity) {
        out.push({ line: r.line, status: "failed", error: `The batch is full (${batch.capacity} seats).` });
        continue;
      }
      const joinedOn = str(r.data, "joinedOn") || today;
      const fee = r.data.fee as { feePlanId: string; discountPaise: number; discountReason: string } | null;
      if (!ex && !fee) {
        active.set(bid, taken + 1);
        plain.push({ line: r.line, v: { studentId: sid, batchId: bid, branchId: batch.branchId, joinedOn } });
        continue;
      }
      try {
        await tx.transaction(async (sp) => {
          const s = sp as unknown as DB;
          let id: string;
          if (ex) {
            await s.update(enrolments).set({ status: "active", joinedOn, updatedAt: new Date() }).where(eq(enrolments.id, ex.id));
            id = ex.id;
          } else {
            [{ id }] = await s.insert(enrolments).values({ studentId: sid, batchId: bid, branchId: batch.branchId, joinedOn }).returning({ id: enrolments.id });
          }
          if (fee) await applyFeePlanTx(s, scope, id, fee);
        });
        active.set(bid, taken + 1);
        out.push({ line: r.line, status: ex ? "updated" : "created" });
      } catch (e) {
        if (!(e instanceof UserError)) throw e;
        out.push({ line: r.line, status: "failed", error: e.message });
      }
    }
    if (plain.length) {
      const done = new Set((await tx.insert(enrolments).values(plain.map((p) => p.v)).onConflictDoNothing().returning({ s: enrolments.studentId, b: enrolments.batchId })).map((d) => `${d.s}|${d.b}`));
      for (const p of plain) out.push({ line: p.line, status: done.has(`${p.v.studentId}|${p.v.batchId}`) ? "created" : "exists" });
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Timetable slots (weekly classes)
// ---------------------------------------------------------------------------------------------
type SlotCtx = { slots: ExistingSlot[]; oneOffs: (PlacedRow & { date: string })[] };

/** Every live weekly slot (a teacher can be double-booked across branches, so not only this branch's) and the one-off classes of the next four weeks. */
async function loadSlotCtx(db: DB): Promise<SlotCtx> {
  const slots = await db
    .select({
      id: timetableSlots.id,
      branchId: timetableSlots.branchId,
      batchId: timetableSlots.batchId,
      weekday: timetableSlots.weekday,
      startMin: timetableSlots.startMin,
      endMin: timetableSlots.endMin,
      room: timetableSlots.room,
      teacherId: timetableSlots.teacherId,
      batchName: batches.name,
      teacherName: sql<string>`coalesce(${users.name}, '')`,
    })
    .from(timetableSlots)
    .innerJoin(batches, eq(batches.id, timetableSlots.batchId))
    .leftJoin(users, eq(users.id, timetableSlots.teacherId))
    .where(isNull(timetableSlots.deletedAt));
  const today = todayIST();
  const oneOffs = await db
    .select({
      id: timetableOccurrences.id,
      branchId: timetableOccurrences.branchId,
      batchId: timetableOccurrences.batchId,
      teacherId: timetableOccurrences.teacherId,
      room: timetableOccurrences.room,
      startMin: timetableOccurrences.startMin,
      endMin: timetableOccurrences.endMin,
      date: timetableOccurrences.date,
      batchName: batches.name,
      teacherName: sql<string>`coalesce(${users.name}, '')`,
    })
    .from(timetableOccurrences)
    .innerJoin(batches, eq(batches.id, timetableOccurrences.batchId))
    .leftJoin(users, eq(users.id, timetableOccurrences.teacherId))
    .where(and(eq(timetableOccurrences.source, "exception"), inArray(timetableOccurrences.status, ["scheduled", "extra", "completed"]), gte(timetableOccurrences.date, today), lte(timetableOccurrences.date, addDays(today, 28))));
  return { slots, oneOffs };
}

/** The same two checks `addSlot` makes (weekly slots, then one-off classes in the next four weeks), against already loaded data. */
function slotClashes(ctx: SlotCtx, c: SlotCore): Clash[] {
  const out = findClashes(c, ctx.slots);
  for (const o of ctx.oneOffs) if ((new Date(`${o.date}T00:00:00Z`).getUTCDay() || 7) === c.weekday) out.push(...placementClashes(c, o, `${WEEKDAYS[c.weekday - 1]} ${formatDate(o.date)}`));
  return out;
}
const sameSlot = (s: { batchId: string; weekday: number; startMin: number; endMin: number }, c: { batchId: string; weekday: number; startMin: number; endMin: number }) => s.batchId === c.batchId && s.weekday === c.weekday && s.startMin === c.startMin && s.endMin === c.endMin;

const timetableKind: KindDef = {
  label: "Weekly timetable",
  maxRows: 2_000,
  chunk: Number.MAX_SAFE_INTEGER,
  strict: true,
  columns: [
    { key: "batch", label: "Batch", required: true, aliases: ["batch_name"], hint: "Must match a batch of this branch by name." },
    { key: "weekday", label: "Day", required: true, aliases: ["day"], hint: "Mon, Tuesday ... or 1 (Monday) to 7 (Sunday)." },
    { key: "start", label: "Start", required: true, aliases: ["start_time", "from"], hint: "07:30 or 7:30 AM." },
    { key: "end", label: "End", required: true, aliases: ["end_time", "to"], hint: "Must be after the start." },
    { key: "room", label: "Room", hint: "Optional. Two batches cannot use one room at the same time." },
    { key: "teacher_phone", label: "Teacher mobile", aliases: ["teacher", "teacher_mobile"], hint: "Optional. Must be a teacher assigned to the batch." },
    { key: "subject", label: "Subject", hint: "Optional, up to 60 characters." },
  ],
  sample: [
    ["Sample Batch A", "Mon", "17:00", "18:00", "Room 1", "", "Maths"],
    ["Sample Batch A", "Wed", "17:00", "18:00", "Room 1", "", "Science"],
  ],
  async validate(db, { branchId }, rows) {
    const [bs, assigned] = await Promise.all([
      db.select({ id: batches.id, name: batches.name }).from(batches).where(and(eq(batches.branchId, branchId), isNull(batches.deletedAt))),
      db
        .select({ batchId: batchTeachers.batchId, teacherId: batchTeachers.teacherId, phone: users.phone })
        .from(batchTeachers)
        .innerJoin(batches, eq(batches.id, batchTeachers.batchId))
        .innerJoin(users, eq(users.id, batchTeachers.teacherId))
        .where(and(eq(batches.branchId, branchId), isNull(batches.deletedAt))),
    ]);
    const batchBy = new Map(bs.map((b) => [nameKey(b.name), b]));
    const ctx = await loadSlotCtx(db);
    const seen = new Map<string, number>();
    const out: Staged[] = [];
    for (const r of rows) {
      const errors: RowError[] = [];
      const batch = r.v.batch ? batchBy.get(nameKey(r.v.batch)) : undefined;
      if (!r.v.batch) errors.push({ column: "batch", reason: "Enter the batch." });
      else if (!batch) errors.push({ column: "batch", reason: `No batch called "${r.v.batch}" in this branch.` });
      const weekday = r.v.weekday ? parseWeekday(r.v.weekday) : null;
      if (!weekday) errors.push({ column: "weekday", reason: "Enter a day: Mon, Tuesday ... or 1 (Monday) to 7 (Sunday)." });
      const st = r.v.start ? parseTimeCell(r.v.start) : null;
      const en = r.v.end ? parseTimeCell(r.v.end) : null;
      if (!st) errors.push({ column: "start", reason: "Enter the start time." });
      else if (!st.ok) errors.push({ column: "start", reason: st.error });
      if (!en) errors.push({ column: "end", reason: "Enter the end time." });
      else if (!en.ok) errors.push({ column: "end", reason: en.error });
      const startMin = st?.ok ? parseHm(st.value) : null;
      const endMin = en?.ok ? parseHm(en.value) : null;
      if (startMin !== null && endMin !== null && endMin <= startMin) errors.push({ column: "end", reason: "The class must end after it starts." });
      if (r.v.subject.length > MAX.subject) errors.push({ column: "subject", reason: `Longer than ${MAX.subject} characters.` });
      let teacherId: string | null = null;
      if (r.v.teacher_phone) {
        const p = parsePhoneCell(r.v.teacher_phone);
        if (!p.ok) errors.push({ column: "teacher_phone", reason: p.error });
        else if (batch) {
          const t = assigned.find((a) => a.batchId === batch.id && a.phone === p.value);
          if (!t) errors.push({ column: "teacher_phone", reason: "That teacher is not assigned to this batch." });
          else teacherId = t.teacherId;
        }
      }
      if (errors.length || !batch || !weekday || startMin === null || endMin === null) {
        out.push(bad(r, errors));
        continue;
      }
      const cand: SlotCore = { branchId, batchId: batch.id, weekday, startMin, endMin, room: collapse(r.v.room), teacherId };
      const key = `${batch.id}|${weekday}|${startMin}|${endMin}`;
      const first = seen.get(key);
      if (first !== undefined) {
        out.push(bad(r, [{ column: "start", reason: `Same batch, day and time as row ${first} of this file.` }]));
        continue;
      }
      seen.set(key, r.line);
      const data: Data = { batchId: batch.id, batchName: batch.name, weekday, startMin, endMin, room: cand.room, teacherId, subject: collapse(r.v.subject) };
      if (ctx.slots.some((s) => sameSlot(s, cand))) {
        out.push(oneRow(r, "exists", data));
        continue;
      }
      const clashes = slotClashes(ctx, cand);
      if (clashes.length) {
        out.push(bad(r, [...new Set(clashes.map((c) => (c.slotId.startsWith("row-") ? `${c.message} (row ${c.slotId.slice(4)} of this file)` : c.message)))].map((reason) => ({ column: "start", reason: `Clash: ${reason}` }))));
        continue;
      }
      // Accepted rows occupy their time for the rows after them, so two clashing rows of one file cannot both pass.
      ctx.slots.push({ ...cand, id: `row-${r.line}`, batchName: batch.name, teacherName: "" });
      out.push(oneRow(r, "new", data));
    }
    return { rows: out, notes: [] };
  },
  async apply(tx, { branchId }, rows) {
    // Same lock `addSlot` takes: nobody can add a clashing slot between this check and the insert. One transaction for the whole file.
    await tx.execute(LOCK);
    const ctx = await loadSlotCtx(tx);
    const live = new Set((await tx.select({ id: batches.id }).from(batches).where(and(eq(batches.branchId, branchId), isNull(batches.deletedAt), inArray(batches.id, [...new Set(rows.map((r) => str(r.data, "batchId")))])))).map((b) => b.id));
    const out: Outcome[] = [];
    const insert: (typeof timetableSlots.$inferInsert)[] = [];
    for (const r of rows) {
      const cand: SlotCore = { branchId, batchId: str(r.data, "batchId"), weekday: num(r.data, "weekday"), startMin: num(r.data, "startMin"), endMin: num(r.data, "endMin"), room: str(r.data, "room"), teacherId: (r.data.teacherId as string | null) ?? null };
      if (!live.has(cand.batchId)) throw new ImportAbort(`Row ${r.line}: the batch no longer exists. Nothing was imported.`);
      if (ctx.slots.some((s) => sameSlot(s, cand))) {
        out.push({ line: r.line, status: "exists" });
        continue;
      }
      const clashes = slotClashes(ctx, cand);
      if (clashes.length) throw new ImportAbort(`Row ${r.line} now clashes: ${[...new Set(clashes.map((c) => c.message))].join(" ")} Nothing was imported.`);
      ctx.slots.push({ ...cand, id: `row-${r.line}`, batchName: str(r.data, "batchName"), teacherName: "" });
      insert.push({ branchId, batchId: cand.batchId, weekday: cand.weekday, startMin: cand.startMin, endMin: cand.endMin, room: cand.room, teacherId: cand.teacherId, subject: str(r.data, "subject") });
      out.push({ line: r.line, status: "created" });
    }
    for (const part of chunksOf(insert, 1000)) await tx.insert(timetableSlots).values(part);
    return out;
  },
};

export const KINDS: Record<ImportKind, KindDef> = { students: studentsKind, batches: batchesKind, enrolments: enrolmentsKind, timetable: timetableKind };
