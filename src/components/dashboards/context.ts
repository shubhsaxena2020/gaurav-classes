import { pendingRequestCount } from "@/server/requests";
import { duesAgeing } from "@/server/analytics";
import { adminSummary, classesOn, unmarkedClasses } from "@/server/dashboards";
import { teacherFeedback } from "@/server/feedback";
import { addDays } from "@/lib/money";
import type { DB } from "@/db";
import { getDb } from "@/db";
import { ensureOccurrences } from "@/server/occurrences";
import type { Scope } from "@/server/scope";

/** What every dashboard section needs: the caller's scope, today's date (IST) and the minute of the day. */
export type DashCtx = { scope: Scope; today: string; nowMin: number;
  prepared?: Promise<void>; summary?: ReturnType<typeof adminSummary>; requests?: Promise<number>;
  dues?: ReturnType<typeof readDues>; classes?: ReturnType<typeof classesOn>;
  unmarked?: ReturnType<typeof unmarkedClasses>; feedback?: ReturnType<typeof teacherFeedback>;
};

/**
 * Today's classes are generated from the weekly timetable on demand. Every section that reads occurrences awaits this one memoised promise, so the
 * statement runs once per request however many sections there are (and the sections still stream independently after it).
 */
export const ensureToday = async (branchKey: string, today: string) => {
  const db = await getDb();
  await ensureOccurrences(db, { from: today, to: today, branchIds: branchKey === "*" ? undefined : branchKey.split(",").filter(Boolean) });
};
export const prepareToday = (c: DashCtx) => c.prepared ??= ensureToday(c.scope.all ? "*" : c.scope.branchIds.join(","), c.today);

// The page creates one context per request, shared by its streamed sections.
export const headline = (c:DashCtx,db:DB) => c.summary ??= adminSummary(db,c.scope,c.today);
export const requestCount = (c:DashCtx,db:DB) => c.requests ??= pendingRequestCount(db,c.scope);
async function readDues(c:DashCtx,db:DB) {
  const ageing = await duesAgeing(db,c.scope,{today:c.today});
  const late = ageing.filter(b=>b.key!=="upcoming");
  return { ageing, balancePaise:ageing.reduce((n,b)=>n+b.paise,0),
    overduePaise:late.reduce((n,b)=>n+b.paise,0), overdueCount:late.reduce((n,b)=>n+b.students,0) };
}
export const dashboardDues = (c:DashCtx,db:DB) => c.dues ??= readDues(c,db);
export const teacherDay = (c:DashCtx,db:DB) => c.classes ??= classesOn(db,c.scope,c.today,40);
export const feedback = (c:DashCtx,db:DB) => c.feedback ??= teacherFeedback(db,c.scope.userId,30);
export const outstanding = (c:DashCtx,db:DB) => c.unmarked ??= unmarkedClasses(db,c.scope,{
  from:addDays(c.today,-7),to:c.today,today:c.today,nowMin:c.nowMin,limit:4,
});

export { getDb };

export { nowMinIST } from "@/lib/dashboard-math";
