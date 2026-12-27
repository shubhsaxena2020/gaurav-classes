import type { DB } from "@/db";
import type { StudentContext } from "./access";
import type { Scope } from "./scope";
import { studentAttendanceTrend, type MonthPoint } from "./dashboards";
import { studentResult, studentTests } from "./tests";

export type ProgressPoint = { testId: string; title: string; date: string; batchName: string; percent: number; rank: number; participants: number; /** The batch average as a percentage of the maximum. */ averagePercent: number };
export type SubjectSeries = { subject: string; points: { date: string; percent: number; title: string }[] };
export type Progress = { tests: ProgressPoint[]; subjects: SubjectSeries[]; attendance: MonthPoint[] };

const istDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d);
export const MAX_PROGRESS_TESTS = 12;

/**
 * Score history of one student: the newest published results (at most 12, shown oldest first), each as a percentage of the maximum with the batch average
 * beside it, a percentage per subject per test (from the per-topic analysis), and attendance for the last six months. Only results the teacher has
 * published are used, exactly as the student's own result page. The ctx comes from viewerContext (family) or staffStudent plus studentContextById (staff).
 */
export async function studentProgress(db: DB, ctx: StudentContext, now = new Date(), scope?: Scope): Promise<Progress> {
  const done = (await studentTests(db, ctx, now)).filter((t) => t.state === "results").sort((a, b) => b.endsAt.getTime() - a.endsAt.getTime()).slice(0, MAX_PROGRESS_TESTS);
  const results = await Promise.all(done.map(async (t) => ({ t, r: await studentResult(db, ctx, t.id, now) })));
  const tests: ProgressPoint[] = [];
  const bySubject = new Map<string, SubjectSeries>();
  for (const { t, r } of results.reverse()) {
    if (!r || r.max <= 0) continue;
    const date = istDay(t.endsAt);
    tests.push({ testId: t.id, title: t.title, date, batchName: t.batchName, percent: Math.max(0, Math.round((r.score / r.max) * 1000) / 10), rank: r.rank, participants: r.participants, averagePercent: Math.max(0, Math.round((r.average / r.max) * 1000) / 10) });
    const per = new Map<string, { got: number; max: number }>();
    for (const x of r.topics) {
      const s = per.get(x.subject || "General") ?? { got: 0, max: 0 };
      s.got += x.obtained;
      s.max += x.max;
      per.set(x.subject || "General", s);
    }
    for (const [subject, s] of per) if (s.max > 0) {
      const series = bySubject.get(subject) ?? { subject, points: [] };
      series.points.push({ date, title: t.title, percent: Math.max(0, Math.round((s.got / s.max) * 1000) / 10) });
      bySubject.set(subject, series);
    }
  }
  const attendance = await studentAttendanceTrend(db, ctx, istDay(now), 6, scope);
  return { tests, subjects: [...bySubject.values()].sort((a, b) => a.subject.localeCompare(b.subject)), attendance };
}


