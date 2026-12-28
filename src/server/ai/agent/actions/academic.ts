import { unused } from "../optional";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { userBranches } from "@/db/schema";
import { AuthzError } from "@/lib/errors";
import {
  addSubject,
  createBatch,
  getBatch,
  listBatches,
  listBranchTeachers,
  listProgrammes,
  removeSubject,
  saveProgramme,
  setBatchActive,
  setProgrammeActive,
  updateBatch,
} from "../../../academic";
import { formatINR } from "@/lib/money";
import { listEnrolments } from "../../../students";
import { enrolmentFees, listFeePlans } from "../../../fees";
import { listStaff, updateStaff } from "../../../staff";
import type { ToolCtx } from "../tools";
import { action, batch, branch, change, day, describe, need, pick, text } from "./base";

const course = async (c: ToolCtx, name: string) => pick(await listProgrammes(c.db, c.scope), name, (r) => r.name, "course");
// The programme catalogue is global. Only programmes.manage may use the owner's global scope.
const globalCatalogue = (c: ToolCtx) => ({ ...c.scope, all: true });
export async function teacher(c: ToolCtx, branchId: string, name: string) {
  return pick(await listBranchTeachers(c.db, c.scope, branchId), name, (t) => t.name, "teacher");
}
export const academic = [
  action(
    "save_batch",
    "Create or edit a batch and assign its teachers",
    "batches.manage",
    z.strictObject({
      batch: text.optional().describe("Existing batch to edit. Omit for creation."),
      branch: text.optional(),
      name: text.optional(),
      course: text.optional(),
      capacity: unused(z.number().int().min(1).max(500)).describe("Student seats"),
      timing: text.optional(),
      startDate: day.nullable().optional(),
      endDate: day.nullable().optional(),
      feePlan: text.nullable().optional(),
      teachers: unused(z.array(text)).describe("Complete new list of teachers"),
    }),
    async (c, v) => {
      const old = v.batch ? need(await getBatch(c.db, c.scope, (await batch(c, v.batch)).id), "Which batch?") : null;
      const site = old ? { id: old.branchId, name: old.branchName } : await branch(c, v.branch);
      const programme = v.course ? await course(c, v.course) : null;
      const plans = await listFeePlans(c.db, c.scope, { branchId: site.id });
      const plan =
        v.feePlan === undefined
          ? plans.find((p) => p.id === old?.feePlanId)
          : v.feePlan
            ? pick(
                plans.filter((p) => p.active),
                v.feePlan,
                (p) => p.name,
                "fee plan",
              )
            : null;
      const teachers = v.teachers;
      const list = teachers ? await listBranchTeachers(c.db, c.scope, site.id) : [];
      const staff = teachers ? teachers.map((name) => pick(list, name, (t) => t.name, "teacher")) : (old?.teachers ?? []);
      const input = {
        branchId: site.id,
        name: need(v.name ?? old?.name, "What batch name?"),
        capacity: need(v.capacity ?? old?.capacity, "How many seats?"),
        timing: v.timing ?? old?.timing ?? "",
        programmeId: need(programme?.id ?? old?.programmeId, "Which course?"),
        startDate: v.startDate === undefined ? (old?.startDate ?? null) : v.startDate,
        endDate: v.endDate === undefined ? (old?.endDate ?? null) : v.endDate,
        feePlanId: plan?.id ?? null,
        teacherIds: staff.map((t) => t.id),
      };
      const show = (r: typeof input, courseName: string, names: string[]) =>
        [
          r.name,
          courseName,
          r.capacity + " seats",
          r.timing,
          r.startDate,
          r.endDate,
          "teachers " + (names.join(", ") || "none"),
          "fee plan " + (plans.find((p) => p.id === r.feePlanId)?.name ?? "none"),
        ]
          .filter(Boolean)
          .join(" · ");
      return change(
        site.name,
        old
          ? show(
              { ...old, teacherIds: [] },
              old.programmeName,
              old.teachers.map((t) => t.name),
            )
          : "New batch",
        show(
          input,
          programme?.name ?? old!.programmeName,
          staff.map((t) => t.name),
        ),
        [old, input, plan],
        (db) => (old ? updateBatch(db, c.scope, old.id, input, c.ip) : createBatch(db, c.scope, input, c.ip)),
      );
    },
  ),
  action("batch_active", "Open or close a batch", "batches.manage", z.strictObject({ batch: text, active: z.boolean() }), async (c, v) => {
    const b = pick(await listBatches(c.db, c.scope, { includeInactive: true }), v.batch, (r) => r.name, "batch");
    const active = await listEnrolments(c.db, c.scope, { batchId: b.id, status: "active" });
    const accounts = await enrolmentFees(c.db, c.scope, active.map(e => e.id));
    const unpaid = accounts.reduce((sum, f) => sum + f.balancePaise, 0);
    return change(b.name, (b.active ? "Open" : "Closed") + ", " + active.length + " active students, " + formatINR(unpaid) + " unpaid",
      (v.active ? "Open" : "Closed") + ". Enrolments and fees stay in place. No alerts sent.", [b, unpaid], (db) => setBatchActive(db, c.scope, b.id, v.active, c.ip));
  }),
  action(
    "save_course",
    "Create or edit a course",
    "programmes.manage",
    z.strictObject({ course: text.optional().describe("Current course, omit for new"), name: text, description: text.optional() }),
    async (c, v) => {
      const p = v.course ? await course(c, v.course) : null;
      const input = { name: v.name, description: v.description ?? p?.description ?? "" };
      return change("Course", p ? p.name + " " + p.description : "New", describe(input), p, (db) =>
        saveProgramme(db, globalCatalogue(c), { ...input, id: p?.id }, c.ip),
      );
    },
  ),
  action(
    "course_active",
    "Activate or deactivate a course",
    "programmes.manage",
    z.strictObject({ course: text, active: z.boolean() }),
    async (c, v) => {
      const p = await course(c, v.course);
      return change(p.name, p.active ? "Active" : "Inactive", v.active ? "Active" : "Inactive", p, (db) =>
        setProgrammeActive(db, globalCatalogue(c), p.id, v.active, c.ip),
      );
    },
  ),
  action("add_subject", "Add a subject to a course", "programmes.manage", z.strictObject({ course: text, subject: text }), async (c, v) => {
    const p = await course(c, v.course);
    return change(p.name, "New subject", v.subject, p, (db) => addSubject(db, globalCatalogue(c), p.id, v.subject, c.ip));
  }),
  action(
    "remove_subject",
    "Remove a subject from a course",
    "programmes.manage",
    z.strictObject({ course: text, subject: text }),
    async (c, v) => {
      const p = await course(c, v.course),
        s = pick(p.subjects, v.subject, (r) => r.name, "subject");
      return change(p.name, s.name, "Removed", s, (db) => removeSubject(db, globalCatalogue(c), s.id, c.ip));
    },
  ),
  action(
    "edit_staff",
    "Edit staff contact details or branches",
    "staff.manage",
    z.strictObject({
      staff: text,
      name: text.optional(),
      phone: text.optional(),
      email: z.email().optional(),
      branches: unused(z.array(text).min(1)),
    }),
    async (c, v) => {
      const s = pick(await listStaff(c.db, c.scope), v.staff, (r) => r.name, "staff member");
      if (s.role !== "teacher" && c.scope.role !== "super_admin") throw new AuthzError();
      // updateStaff requires owner scope for an admin. Never replace memberships hidden by an AI switch.
      if (s.role === "branch_admin") {
        const sites = await c.db.select({id:userBranches.branchId}).from(userBranches).where(eq(userBranches.userId,s.id));
        if (sites.some(b=>!c.scope.branchIds.includes(b.id))) throw new AuthzError();
      }
      const branches = v.branches ? await Promise.all(v.branches.map((b) => branch(c, b))) : s.branches;
      const input = {
        role: s.role,
        name: v.name ?? s.name,
        phone: v.phone ?? s.phone,
        email: v.email ?? s.email ?? "",
        branchIds: branches.map((b) => b.id),
      };
      const show = (r: typeof input | typeof s, sites: typeof branches) =>
        [r.name, r.phone, r.email, ...sites.map((b) => b.name)].filter(Boolean).join(", ");
      const scope = s.role === "branch_admin" ? {...c.scope,all:true} : c.scope;
      return change(s.name, show(s, s.branches), show(input, branches) +
        (input.phone !== s.phone ? ". Sign-in phone changes too" : "") +
        (input.email !== (s.email ?? "") ? ". Sign-in email changes too" : ""), [s, input], (db) => updateStaff(db, scope, s.id, input, c.ip));
    },
  ),
];
