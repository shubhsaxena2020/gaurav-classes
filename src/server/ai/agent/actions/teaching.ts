import { unused } from "../optional";
import { todayIST } from "@/lib/money";
import { z } from "zod";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { announcements, questions } from "@/db/schema";
import { moderateNote, reviewQueue } from "../../../notes";
import { listRequests, rejectRequest } from "../../../admissions";
import { listApprovalQueue, decideRequest } from "../../../requests";
import { listStaffAnnouncements, removeAnnouncement, republishAnnouncement } from "../../../announcements";
import { listStaffHomework, removeHomework, setHomeworkLock } from "../../../homework";
import { getLibrary, removeItem, setItemPublication } from "../../../content";
import { getTestForStaff, listTests, publishResults, removeTest, updateTest } from "../../../tests";
import { staffStudent } from "../../../student-access";
import { addRemark, editRemark, listRemarks, removeRemark } from "../../../remarks";
import { getPlan, addUnit, removeUnit, markCovered, unmarkCovered, setTargetDate } from "../../../syllabus";
import { matchRank } from "../resolve";
import { pages } from "../datasets/base";
import type { ToolCtx } from "../tools";
import { action, Ask, batch, change, day, describe, need, pick, student, text } from "./base";

const hw = { batch: text, homework: text };
async function homework(c: ToolCtx, v: { batch: string; homework: string }) {
  const b = await batch(c, v.batch);
  const rows = await pages((cursor) => listStaffHomework(c.db, c.scope, { batchId: b.id, cursor, size: 200 }));
  return pick(
    rows.filter((r) => c.scope.role !== "teacher" || r.mine),
    v.homework,
    (r) => r.title,
    "homework",
  );
}
async function paper(c: ToolCtx, name: string) {
  const t = pick(await listTests(c.db, c.scope, c.now), name, (r) => r.title, "test");
  return getTestForStaff(c.db, c.scope, t.id, c.now);
}
const unit = { batch: text, unit: text, subject:text.optional() };
async function findUnit(c: ToolCtx, v: { batch: string; unit: string; subject?: string }) {
  const b = await batch(c, v.batch);
  const plan = need(await getPlan(c.db, c.scope, b.id, c.now), "Which batch?");
  const all = plan.subjects.flatMap(s => s.units);
  const label = (u: typeof all[number]) => u.subject + " · " + u.title;
  const units = all.filter(u => !v.subject || matchRank(v.subject, u.subject) === 3);
  const exact = units.filter(u => u.id === v.unit || [u.title, label(u)].some(name => matchRank(v.unit, name) === 3));
  if (exact.length === 1) return { b, u: exact[0] };
  const matches = exact.length ? exact : units.filter(u => matchRank(v.unit, u.title));
  if (matches.length === 1) return { b, u: matches[0] };
  // A misspelling may share no complete words. Rank suggestions only, never edit on a fuzzy match.
  const query = v.unit.toLowerCase();
  const score = (u: typeof all[number]) => {
    const title = label(u).toLowerCase();
    let matches = 0;
    for (let i=0; i+3<=query.length; i++) if (title.includes(query.slice(i,i+3))) matches++;
    return matches;
  };
  const nearest = matches.length ? matches : all.sort((x,y) => score(y) - score(x));
  throw new Ask("Which unit in " + b.name + " do you mean?", nearest.slice(0, 6).map(label));
}
const local = z
  .string()
  .regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/)
  .describe("YYYY-MM-DDTHH:MM in India");
const stamp = (d: Date) => new Date(+d + 330 * 60000).toISOString().slice(0, 16).replace("T", " ") + " IST";
export const teaching = [
  action("moderate_note", "Approve a pending note or return it to private use", "notes.review",
    z.strictObject({ note: text, decision: z.enum(["approve","reject"]) }),
    async (c,v) => {
      const rows = (await reviewQueue(c.db,c.scope)).filter(r=>r.status==="pending");
      const note = pick(rows,v.note,r=>[r.title,r.batchName,r.studentName].join(" · "),"pending note");
      return change(note.title+" · "+note.studentName+" · "+note.batchName,note.status,
        v.decision==="approve" ? "Shared with the batch" : "Rejected",note,
        db=>moderateNote(db,c.scope,note.id,v.decision,c.ip));
    }),
  action(
    "decide_request",
    "Approve or reject a pending request, including leave",
    "requests.decide",
    z.strictObject({
      request: text.describe("Student name and request kind, or selected option"),
      decision: z.enum(["approve", "reject"]),
      reason: text.optional(),
    }),
    async (c, v) => {
      const rows = await pages((cursor) => listApprovalQueue(c.db, c.scope, { cursor, size: 100 }));
      const r = pick(
        rows.filter((r) => r.kind !== "grievance"),
        v.request,
        (r) => [r.studentName, r.kind, r.subtype, r.fromDate, r.toDate].filter(Boolean).join(" "),
        "request",
      );
      if (v.decision === "reject" && !v.reason) throw new Ask("Why should this request be rejected?");
      return change(
        r.studentName,
        [r.kind, r.subtype, r.fromDate, r.toDate, r.reason].filter(Boolean).join(" "),
        [v.decision, v.reason].filter(Boolean).join(" "),
        r,
        (db) => decideRequest(db, c.scope, r.id, { action: v.decision, note: v.reason }, c.ip),
      );
    },
  ),
  action(
    "reject_enquiry",
    "Reject an admission enquiry with a reason",
    "admissions.manage",
    z.strictObject({ name: text, reason: text.min(3) }),
    async (c, v) => {
      const r = pick(await listRequests(c.db, c.scope, { status: "pending", limit: 500 }), v.name, (r) => r.name, "enquiry");
      return change(r.name + " · " + r.branchName, "Pending", "Rejected. " + v.reason, r, (db) => rejectRequest(db, c.scope, r.id, v.reason, c.ip));
    },
  ),
  ...(["remove", "republish"] as const).map((op) =>
    action(
      op + "_notice",
      op === "remove" ? "Remove a notice" : "Republish a frozen notice",
      "announcements.manage",
      z.strictObject({ notice: text }),
      async (c, v) => {
        const rows = await listStaffAnnouncements(c.db, c.scope, { includeExpired: true, limit: 500 });
        const r = pick(
          rows.filter((r) => op === "remove" || r.audienceFrozen),
          v.notice,
          (r) => r.title,
          "notice",
        );
        if (
          c.scope.role === "teacher" &&
          !(
            await c.db
              .select({ id: announcements.id })
              .from(announcements)
              .where(and(eq(announcements.id, r.id), eq(announcements.createdBy, c.scope.userId)))
          ).length
        )
          throw new Ask("Choose a notice you wrote.");
        return change(r.title, r.batchName || r.branchName || r.target, op === "remove" ? "Removed" : "Shown to today's audience", r, (db) =>
          (op === "remove" ? removeAnnouncement : republishAnnouncement)(db, c.scope, r.id, c.ip),
        );
      },
      op === "republish" ? ["super_admin", "branch_admin"] : undefined,
    ),
  ),
  action("remove_homework", "Remove homework", "homework.manage", z.strictObject(hw), async (c, v) => {
    const h = await homework(c, v);
    return change(h.batchName, h.title + " due " + h.dueOn + ", " + h.done + " submissions from " + h.total +
      " active students.", "Hidden from the class. No alert sent.", h, (db) => removeHomework(db, c.scope, h.id, c.ip));
  }),
  action(
    "lock_homework",
    "Lock or reopen homework submissions",
    "homework.manage",
    z.strictObject({ ...hw, locked: z.boolean() }),
    async (c, v) => {
      const h = await homework(c, v);
      return change(
        h.batchName + " · " + h.title,
        h.lockedByHand ? "Locked" : "Automatic",
        v.locked ? "Locked" : "Automatic deadline",
        h,
        (db) => setHomeworkLock(db, c.scope, h.id, v.locked, c.ip),
        () => ({ undo: { action: "lock_homework", values: { batch: h.batchId, homework: h.id, locked: h.lockedByHand } } }),
      );
    },
  ),
  action(
    "edit_test",
    "Edit or schedule a draft test",
    "tests.manage",
    z.strictObject({
      test: text,
      title: text.optional(),
      start: local.optional(),
      end: local.optional(),
      minutes: unused(z.number().int().positive()).describe("Duration in minutes"),
    }),
    async (c, v) => {
      const p = await paper(c, v.test),
        t = p.test;
      if (t.status !== "draft" || p.attempts) throw new Ask("Choose a draft with no attempts.");
      const picks = p.questions.map((q) => ({
        questionId: need(q.questionId, "Use the test editor for a paper without bank questions."),
        marks: q.marks,
        negative: q.negative,
      }));
      const bank = await c.db
        .select()
        .from(questions)
        .where(
          and(
            eq(questions.branchId, t.branchId),
            isNull(questions.deletedAt),
            inArray(
              questions.id,
              picks.map((q) => q.questionId),
            ),
          ),
        )
        .orderBy(questions.id);
      if (bank.length !== picks.length || bank.some((q) => {
        const old = p.questions.find((s) => s.questionId === q.id);
        return !old || old.body !== q.body || old.type !== q.type || old.chapter !== q.chapter || old.explanation !== q.explanation ||
          JSON.stringify([old.options, old.answer]) !== JSON.stringify([q.options, q.answer]);
      }))
        throw new Ask("Review the changed question bank in the test editor.");
      const input = {
        batchId: t.batchId,
        title: v.title ?? t.title,
        startsAt: v.start ? new Date(v.start + ":00+05:30") : t.startsAt,
        endsAt: v.end ? new Date(v.end + ":00+05:30") : t.endsAt,
        durationMin: v.minutes ?? t.durationMin,
        picks,
        marks: 100,
        negative: 0,
      };
      const show = (x: typeof t | typeof input) => [x.title, stamp(x.startsAt), stamp(x.endsAt), x.durationMin + " min"].join(", ");
      return change(p.batch.name, show(t), show(input), [p, bank], (db) => updateTest(db, c.scope, t.id, input, c.ip));
    },
  ),
  action(
    "test_results",
    "Release or hide test results",
    "tests.manage",
    z.strictObject({ test: text, publish: z.boolean() }),
    async (c, v) => {
      const p = await paper(c, v.test),
        t = p.test;
      return change(
        t.title + " · " + p.batch.name,
        t.resultsPublishedAt ? "Released" : "Hidden",
        v.publish ? "Released" : "Hidden",
        p,
        (db) => publishResults(db, c.scope, t.id, v.publish, c.now, c.ip),
        () => ({ undo: { action: "test_results", values: { test: t.id, publish: !!t.resultsPublishedAt } } }),
      );
    },
  ),
  action("remove_test", "Remove a test", "tests.manage", z.strictObject({ test: text }), async (c, v) => {
    const p = await paper(c, v.test);
    const impact = p.attempts + " attempts, results " + (p.test.resultsPublishedAt && p.test.endsAt <= c.now ? "released" : "not released");
    if (p.attempts) throw new Ask(p.test.title + " has " + impact + ". A test with attempts cannot be deleted.");
    return change(p.batch.name, p.test.title + " · " + p.phase + ", " + impact, "Removed. No alert sent.", p, (db) => removeTest(db, c.scope, p.test.id, c.ip));
  }),
  ...(["hide", "remove"] as const).map((op) =>
    action(
      op + "_material",
      op === "hide" ? "Hide study material" : "Remove study material",
      "content.manage",
      z.strictObject({ batch: text, item: text }),
      async (c, v) => {
        const b = await batch(c, v.batch);
        const lib = await getLibrary(c.db, c.scope, b.id, c.now);
        const item = pick(
          lib.chapters.flatMap((ch) => ch.items),
          v.item,
          (i) => i.title,
          "material",
        );
        return change(b.name + " · " + item.title, item.visibility, op === "hide" ? "Draft" : "Removed", item, (db) =>
          op === "hide" ? setItemPublication(db, c.scope, item.id, { mode: "draft" }, c.ip) : removeItem(db, c.scope, item.id, c.ip),
        );
      },
    ),
  ),
  action(
    "add_remark",
    "Write a teacher remark",
    "remarks.view",
    z.strictObject({ student: text, body: text.min(3) }),
    async (c, v) => {
      const s = need(await staffStudent(c.db, c.scope, (await student(c, v.student)).id), "Choose a student from your batches.");
      return change(s.name, "New remark", v.body, s, (db) => addRemark(db, c.scope, { studentId: s.id, body: v.body }, c.ip));
    },
    ["teacher"],
  ),
  ...(["edit", "remove"] as const).map((op) =>
    action(
      op + "_remark",
      op === "edit" ? "Edit a teacher remark" : "Remove a teacher remark",
      "remarks.view",
      z.strictObject({ student: text, remark: text, body: text.min(3).optional() }),
      async (c, v) => {
        const s = await student(c, v.student);
        const rows = await pages((cursor) => listRemarks(c.db, c.scope, { studentId: s.id, cursor, size: 100 }));
        const r = pick(
          rows.filter((r) => op === "remove" || r.mine),
          v.remark,
          (r) => r.body,
          "remark",
        );
        return change(r.studentName, r.body, op === "edit" ? need(v.body, "What should the remark say?") : "Removed", r, (db) =>
          op === "edit" ? editRemark(db, c.scope, { id: r.id, body: v.body! }, c.ip) : removeRemark(db, c.scope, r.id, c.ip),
        );
      },
      op === "edit" ? ["teacher"] : undefined,
    ),
  ),
  action(
    "add_unit",
    "Add a syllabus unit",
    "syllabus.manage",
    z.strictObject({ batch: text, subject: text, title: text, targetDate: day }),
    async (c, v) => {
      const b = await batch(c, v.batch);
      return change(b.name, "New unit", describe(v), b, (db) => addUnit(db, c.scope, { ...v, batchId: b.id }, c.ip));
    },
  ),
  action("unit_date", "Change a syllabus target date", "syllabus.manage", z.strictObject({ ...unit, targetDate: day }), async (c, v) => {
    const { b, u } = await findUnit(c, v);
    return change(b.name + " · " + u.title, u.targetDate, v.targetDate, u, (db) => setTargetDate(db, c.scope, u.id, v.targetDate, c.ip));
  }),
  action(
    "cover_unit",
    "Mark a unit covered or pending",
    "syllabus.manage",
    z.strictObject({ ...unit, covered: z.boolean() }),
    async (c, v) => {
      const { b, u } = await findUnit(c, v);
      return change(
        b.name + " · " + u.title,
        u.covered ? "Covered" : "Pending",
        v.covered ? "Covered" : "Pending",
        u,
        (db) => (v.covered ? markCovered(db, c.scope, u.id, null, c.ip, c.now) : unmarkCovered(db, c.scope, u.id, c.ip)),
        () => ({ undo: { action: "cover_unit", values: { batch: b.id, unit: u.id, covered: u.covered } } }),
      );
    },
  ),
  action("remove_unit", "Remove a syllabus unit", "syllabus.manage", z.strictObject(unit), async (c, v) => {
    const { b, u } = await findUnit(c, v);
    return change(b.name, u.title + " · " + u.subject +
      (u.coveredAt ? ", covered " + todayIST(u.coveredAt) + " by " + u.coveredByName : ", pending, target " + u.targetDate),
      "Removed from syllabus and coverage totals. No alert sent.", u, (db) => removeUnit(db, c.scope, u.id, c.ip));
  }),
];
