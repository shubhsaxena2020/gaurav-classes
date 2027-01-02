import { can, type Role } from "@/lib/permissions";
import { sharedPages, staffPages } from "./datasets/pages";
import { records } from "./datasets/records";
import { query, querySchema, refine } from "./datasets/query";
import { defineTool, registerTool } from "./tools";
import { centre } from "./datasets/centre";
import { learning } from "./datasets/learning";
import { teaching } from "./datasets/teaching";
import { familyDatasets } from "./datasets/family";
import { liveDatasets, liveQuery, liveTeaching } from "./datasets/live";
import "./people";
import "./preference-tools";
import "./insights";
import "./datasets/charts";
export { familyDatasets };

const staffDatasets = [...staffPages, ...records, ...centre, ...learning, ...liveTeaching(teaching)];
export function datasetsFor(role: Role) {
  const visible = role === "student" ? [...familyDatasets, ...liveDatasets.filter(d => d.name === "live_classes")] :
    role === "parent" ? [...familyDatasets, ...liveDatasets] : staffDatasets;
  return [...visible,...sharedPages].filter(d => can(role, d.perm) && (d.name!=="teacher_dashboard" || role==="teacher") && (d.name !== "teacher_feedback" || role === "parent"));
}

const description = "Read all matching records. Look up named homework and class tasks here before giving practice advice. Use syllabus filtered by batch for completed and pending units. To sort or narrow an earlier list, pass ref, the same dataset and only the changed settings. A filter replaces the earlier one on that column. Use exclude paid_today for students with no receipts today. Use students filtered to active for one item per learner. For sheet counts sum batches.enrolled and add spares with calculate. Select only the columns needed. Request school, phone status or parent names only if explicitly asked. Money in rupees. To count instalments with any payment, filter instalments.paid gt 0 and use row_count. Sum paid only for rupees. Grouped columns are fn_column or count for *. Use the returned ref for charts and files.";
registerTool(defineTool({
  name: "query_data", kind: "read", perm: "assistant.use", untrustedText: true, description, schema: querySchema,
  forRole: role => [
    role==="teacher" ? "When a class activity is named, read homework by its title first. For what to do, write down, time or submit, quote the recorded instructions. Never invent practice advice for an existing assignment." :
    role==="student" || role==="parent" ? "To read a practice reminder, call query_data on homework with columns title and instructions. Only this lookup provides the actual instructions. study_help lists titles and due dates only. Never infer the advice from a title. Use identity for the learner name or batch, enrolments for joining dates, instalments for the original fee schedule, fees for balances, results for published correct, wrong or skipped counts. For the time limit of an open paper read tests.duration_minutes here. A page link cannot supply a duration. Teacher feedback is for parents only." : "",
    description, ...datasetsFor(role).map(d => d.name + "(" + d.columns.map(c => c.key).join(" ") + ")" +
    (["syllabus","timetable","imports","question_bank","feedback","audit","ai_calls","fees", "payments", "attendance", "batch_attendance", "test_results", "topic_accuracy", "batches", "homework", "teacher_feedback", "private_notes", "notes", "live_attendance", "live_doubts"].includes(d.name) ? " " + d.description : ""))].join("\n"),
  async prepare(ctx, q) {
    const visible = datasetsFor(ctx.scope.role);
    const ds = visible.find(d => d.name === q.dataset);
    if (!ds && ctx.scope.role === "teacher" && ["fees", "payments"].includes(q.dataset))
      return { kind: "error", message: "Fees are kept by the office. You have no fee records." };
    if (!ds) return { kind: "error", message: "Choose a dataset from " + visible.map(d => d.name).join(", ") + "." };
    q=refine(ctx,q);
    return ds.name.startsWith("live_") ? liveQuery(ctx, ds, q) : query(ctx, ds, q);
  },
}));
