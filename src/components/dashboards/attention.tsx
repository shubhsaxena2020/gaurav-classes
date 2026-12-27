import { LOW_ATTENDANCE_PERCENT } from "@/lib/attendance-rules";
import { addDays } from "@/lib/money";
import { countPendingRequests } from "@/server/admissions";
import { branchComparison, lowAttendanceBatches, unmarkedClasses } from "@/server/dashboards";
import { pendingRequestCount } from "@/server/requests";
import { NeedsAttention, inrCompact, type AttentionRow } from "./parts";
import { getDb, prepareToday, type DashCtx } from "./context";

/** The "Needs attention" list for owner and branch admin: waiting admissions and requests, overdue fees, classes nobody marked, weak batches. Each row opens the place to fix it. */
export async function NeedsAttentionList({ ctx }: { ctx: DashCtx }) {
  const db = await getDb();
  const { scope, today, nowMin } = ctx;
  const yesterday = addDays(today, -1);
  await prepareToday(ctx);
  const [admissions, requests, low, unmarked, branches] = await Promise.all([
    countPendingRequests(db, scope),
    pendingRequestCount(db, scope),
    lowAttendanceBatches(db, scope, today, 3),
    unmarkedClasses(db, scope, { from: yesterday, to: yesterday, today, nowMin, limit: 1 }),
    branchComparison(db, scope, today),
  ]);
  const overduePaise = branches.reduce((a, b) => a + b.overduePaise, 0);
  const overdueCount = branches.reduce((a, b) => a + b.overdueCount, 0);
  const rows: AttentionRow[] = [];
  if (overduePaise > 0) rows.push({ key: "dues", href: "/fees/dues", text: `Follow up ${overdueCount} overdue fee${overdueCount === 1 ? "" : "s"}`, meta: inrCompact(overduePaise), tone: "bad", testId: "alert-dues" });
  if (admissions) rows.push({ key: "adm", href: "/admissions", text: `Review ${admissions} admission request${admissions === 1 ? "" : "s"}`, meta: "Waiting", tone: "warn" });
  if (requests) rows.push({ key: "req", href: "/approvals", text: `Review ${requests} student or parent request${requests === 1 ? "" : "s"}`, meta: "Waiting", tone: "warn" });
  if (unmarked.total) rows.push({ key: "unm", href: "/attendance", text: `Mark attendance for ${unmarked.total} class${unmarked.total === 1 ? "" : "es"} from yesterday`, meta: "Yesterday", tone: "bad", testId: "alert-unmarked" });
  low.forEach((b, i) => rows.push({ key: `low${b.batchId}`, href: `/attendance/${b.batchId}/report`, text: `${b.batchName} attendance is low`, meta: `${b.percent}% · ${b.lowStudents} below ${LOW_ATTENDANCE_PERCENT}%`, tone: "warn", testId: i === 0 ? "alert-low-attendance" : undefined }));
  return <NeedsAttention rows={rows} />;
}
