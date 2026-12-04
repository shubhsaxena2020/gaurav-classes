import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/db";
import { getUser, scopeOf, selectedBranchId } from "@/lib/auth";
import { CHILD_COOKIE } from "@/lib/family";
import { buildIcs, type IcsEvent } from "@/lib/ics";
import { can } from "@/lib/permissions";
import { rateLimit } from "@/lib/rate-limit";
import { parentChildren, viewerContext } from "@/server/access";
import { familyCalendar, isMonth, staffMonthEvents, type CalEvent } from "@/server/calendar";
import { narrow } from "@/server/scope";
import { todayIST } from "@/lib/money";

export const dynamic = "force-dynamic";

const MONTHS_DEFAULT = 3;
const MONTHS_MAX = 6;
const nextMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
};

const toIcs = (e: CalEvent): IcsEvent => ({ date: e.date, title: e.title, description: e.detail, key: e.kind, startMin: e.kind === "class" ? e.startMin : undefined, endMin: e.kind === "class" ? e.endMin : undefined, cancelled: e.kind === "class" && e.startMin !== undefined && !!e.off });

/**
 * Downloads the calendar as an .ics file, for the month on screen and the next ones (`months`, 3 by default, at most 6). It is scoped exactly like the
 * calendar page: a student gets their own, a parent the child they picked, staff their branches (a teacher: their own batches). It needs a signed-in
 * session, so it is a download, not a public subscription link: nobody can read a family's timetable from a shared URL.
 */
export async function GET(req: NextRequest) {
  const noStore = { "Cache-Control": "private, no-store" };
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "Sign in required" }, { status: 401, headers: noStore });
  if (!can(u.role, "calendar.view")) return NextResponse.json({ error: "Not allowed" }, { status: 403, headers: noStore });
  const rl = rateLimit(`u:ics:${u.id}`, 20, 60_000);
  if (!rl.ok) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { ...noStore, "Retry-After": String(rl.retryAfterSec) } });
  const q = req.nextUrl.searchParams;
  const first = isMonth(q.get("month")) ? (q.get("month") as string) : todayIST().slice(0, 7);
  const months = Math.min(MONTHS_MAX, Math.max(1, Number.parseInt(q.get("months") ?? "", 10) || MONTHS_DEFAULT));
  const db = await getDb();
  const list: string[] = [];
  for (let m = first, i = 0; i < months; m = nextMonth(m), i++) list.push(m);

  const events: CalEvent[] = [];
  let name = "Gaurav Classes";
  if (u.role === "student" || u.role === "parent") {
    const kids = u.role === "parent" ? await parentChildren(db, u.id) : [];
    const remembered = u.role === "parent" ? (await cookies()).get(CHILD_COOKIE)?.value : undefined;
    const ctx = await viewerContext(db, u, kids.find((k) => k.studentId === remembered)?.studentId);
    if (!ctx) return NextResponse.json({ error: "Not found" }, { status: 404, headers: noStore });
    for (const m of list) events.push(...(await familyCalendar(db, ctx, u.role, m)));
    // The first name only: the file lives on a phone and may be shared by mistake.
    name = `Gaurav Classes, ${ctx.name.trim().split(/\s+/)[0]}`;
  } else {
    const scope = narrow(scopeOf(u), await selectedBranchId());
    for (const m of list) events.push(...(await staffMonthEvents(db, scope, m)));
  }
  const body = buildIcs(events.map(toIcs), { name });
  return new Response(body, {
    headers: { ...noStore, "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": `attachment; filename="gaurav-classes-${first}.ics"`, "X-Content-Type-Options": "nosniff" },
  });
}
