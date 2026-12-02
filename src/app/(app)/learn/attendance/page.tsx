import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireFamily } from "@/lib/family";
import { todayIST } from "@/lib/money";
import { attendanceByStudent, monthOf, recentMarks } from "@/server/attendance";
import { batchNameMap } from "@/server/family";
import { AttendanceView } from "@/components/family-views";
import { EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "Attendance" };
export const dynamic = "force-dynamic";

export default async function StudentAttendancePage() {
  const { user, db, ctx, t, locale } = await requireFamily("/learn");
  if (user.role !== "student") redirect("/attendance");
  if (!ctx) return <EmptyState title={t("home.notEnrolled")} body={t("home.notEnrolledBody")} />;
  const month = monthOf(todayIST());
  const [att, recent, names] = await Promise.all([attendanceByStudent(db, ctx.studentId, month), recentMarks(db, ctx.studentId), batchNameMap(db, ctx.batchIds)]);
  return (
    <>
      <h1 className="mb-5 text-2xl font-extrabold tracking-tight">{t("att.title")}</h1>
      <AttendanceView
        month={month}
        rows={att.map((a) => ({ ...a, batchName: names.get(a.batchId) ?? "" }))}
        recent={recent.map((m) => ({ date: m.date, batchName: names.get(m.batchId) ?? "", status: m.status }))}
        t={t}
        locale={locale}
      />
    </>
  );
}
