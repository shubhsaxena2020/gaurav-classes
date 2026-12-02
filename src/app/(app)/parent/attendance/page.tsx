import type { Metadata } from "next";
import { requireFamily } from "@/lib/family";
import { todayIST } from "@/lib/money";
import { attendanceByStudent, monthOf, recentMarks } from "@/server/attendance";
import { batchNameMap } from "@/server/family";
import { AttendanceView } from "@/components/family-views";
import { ChildSwitcher } from "@/components/child-switcher";
import { EmptyState } from "@/components/ui";

export const metadata: Metadata = { title: "Attendance" };
export const dynamic = "force-dynamic";

export default async function ParentAttendancePage() {
  const { db, ctx, kids, t, locale } = await requireFamily("/parent");
  if (!ctx) return <EmptyState title={t("parent.noChild")} body={t("parent.noChildBody")} />;
  const month = monthOf(todayIST());
  const [att, recent, names] = await Promise.all([attendanceByStudent(db, ctx.studentId, month), recentMarks(db, ctx.studentId), batchNameMap(db, ctx.batchIds)]);
  return (
    <>
      <ChildSwitcher kids={kids} selectedId={ctx.studentId} label={t("parent.child")} />
      <h1 className="mb-1 text-2xl font-extrabold tracking-tight">{t("att.title")}</h1>
      <p className="mb-5 break-words text-sm font-semibold text-muted">{ctx.name}</p>
      <AttendanceView month={month} rows={att.map((a) => ({ ...a, batchName: names.get(a.batchId) ?? "" }))} recent={recent.map((m) => ({ date: m.date, batchName: names.get(m.batchId) ?? "", status: m.status }))} t={t} locale={locale} />
    </>
  );
}
