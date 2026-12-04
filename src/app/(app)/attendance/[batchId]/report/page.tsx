import type { Metadata } from "next";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import { getDb } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { todayIST } from "@/lib/money";
import { AuthzError } from "@/lib/errors";
import { LOW_ATTENDANCE_PERCENT, monthlyReport, monthOf } from "@/server/attendance";
import { Badge, Button, Card, EmptyState, Input } from "@/components/ui";

export const metadata: Metadata = { title: "Monthly attendance" };
export const dynamic = "force-dynamic";

export default async function ReportPage({ params, searchParams }: { params: Promise<{ batchId: string }>; searchParams: Promise<{ month?: string }> }) {
  const user = await requirePath("/attendance");
  const { batchId } = await params;
  const q = (await searchParams).month;
  const month = q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) ? q : monthOf(todayIST());
  let rep;
  try {
    rep = await monthlyReport(await getDb(), scopeOf(user), batchId, month);
  } catch (e) {
    if (e instanceof AuthzError) notFound();
    throw e;
  }
  const label = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
  return (
    <>
      <Link href={`/attendance/${rep.batch.id}`} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-muted hover:text-brand">
        <ArrowLeft className="size-4" aria-hidden /> Mark attendance
      </Link>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">{rep.batch.name}: {label}</h1>
          <p className="text-sm text-muted">
            {rep.sessions} classes marked. Percentage = (present + late + leave + medical) / classes marked for that student; cancelled and moved classes are not counted
            {rep.cancelled > 0 ? ` (${rep.cancelled} this month)` : ""}
            {rep.notCounted > 0 ? `, and ${rep.notCounted} extra ${rep.notCounted === 1 ? "class is" : "classes are"} kept out of the percentage` : ""}. Flagged below {LOW_ATTENDANCE_PERCENT}%.
          </p>
        </div>
        <form method="get" className="flex items-center gap-2">
          <label className="sr-only" htmlFor="att-month">
            Month
          </label>
          <Input id="att-month" type="month" name="month" defaultValue={month} className="w-44" />
          <Button type="submit" variant="secondary">
            Show
          </Button>
        </form>
      </div>
      {rep.lowCount > 0 && (
        <p className="mb-3 flex items-center gap-2 rounded-lg bg-bad-tint px-3 py-2 text-sm font-semibold text-bad" role="status">
          <AlertTriangle className="size-4" aria-hidden /> {rep.lowCount} {rep.lowCount === 1 ? "student is" : "students are"} below {LOW_ATTENDANCE_PERCENT}%. Consider calling the guardian.
        </p>
      )}
      {!rep.rows.length ? (
        <EmptyState title="No attendance marked this month" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[38rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs font-bold uppercase tracking-wide text-muted">
                <th className="px-4 py-3">Student</th>
                <th className="px-3 py-3 text-right">Present</th>
                <th className="px-3 py-3 text-right">Late</th>
                <th className="px-3 py-3 text-right">Absent</th>
                <th className="px-3 py-3 text-right">Leave</th>
                <th className="px-3 py-3 text-right">Medical</th>
                <th className="px-4 py-3 text-right">Attendance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rep.rows.map((r) => (
                <tr key={r.studentId} data-low={r.low || undefined}>
                  <td className="px-4 py-3 font-semibold">{r.name}</td>
                  <td className="tabular px-3 py-3 text-right">{r.present}</td>
                  <td className="tabular px-3 py-3 text-right">{r.late}</td>
                  <td className="tabular px-3 py-3 text-right">{r.absent}</td>
                  <td className="tabular px-3 py-3 text-right">{r.leave}</td>
                  <td className="tabular px-3 py-3 text-right">{r.medical}</td>
                  <td className="px-4 py-3 text-right">
                    <Badge tone={r.low ? "bad" : "ok"} className="tabular">
                      {r.percent === null ? "-" : `${r.percent}%`}
                      {r.low ? " low" : ""}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
