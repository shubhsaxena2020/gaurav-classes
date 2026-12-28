import { createFile } from "./store";
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import { strToU8, zipSync } from "fflate";
import { z } from "zod";
import type { DB } from "@/db";
import { agentWork as work, attendanceMonthly as attendance, attempts, batches, enrolments, students, tests } from "@/db/schema";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import { formatDate, todayIST } from "@/lib/money";
import { workableBatches } from "@/server/access";
import { attendancePercent, LOW_ATTENDANCE_PERCENT } from "@/server/attendance";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope, type Scope } from "@/server/scope";
import { aiScope, assertAiSwitches } from "../call";
import { authRevision } from "../lifecycle";
import type { ToolCtx } from "../tools";
import { expiry } from "./download";

const kind = "assistant_student_reports";
type Run = {
  month: string; branches: string[]; revision: string; paused: boolean; version: number; next: number; updated: number;
  batches: { id: string; name: string; count: number }[];
};
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const page = (title: string, body: string, refresh = false) => `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">${refresh ? '<meta http-equiv="refresh" content="5">' : ""}
<title>${escape(title)}</title><style>body{font:17px/1.55 system-ui;color:#173349;max-width:42rem;margin:5% auto;padding:1rem}
h1{font-size:1.8rem}h2{font-size:1.15rem;border-top:1px solid #abc;padding-top:1rem;margin-top:2rem}
small,a{color:#096459}button{background:#125a52;color:white;font:inherit;padding:.5rem 1rem;border:0;border-radius:4px}
li{padding:.25rem}progress{width:100%;accent-color:#096459}@page{size:A4;margin:15mm}</style>
<body><small>Student reports</small><h1>${escape(title)}</h1>${body}</body></html>`;

function roster(db: DB, branches: string[]) {
  return db.select({ id: batches.id, name: batches.name, student: sql<string>`${students.name}`.as("student_name"), studentId: enrolments.studentId })
    .from(enrolments).innerJoin(batches, eq(enrolments.batchId, batches.id)).innerJoin(students, eq(students.id, enrolments.studentId))
    .where(and(inArray(batches.branchId, branches), inArray(students.branchId, branches), eq(enrolments.status, "active"),
      eq(batches.active, true), eq(students.active, true), isNull(batches.deletedAt), isNull(students.deletedAt)))
    .as("roster");
}

export async function startReports(ctx: ToolCtx, date?: string) {
  const { db, scope } = ctx;
  if (scope.role !== "super_admin" || !can(scope.role, "reports.view")) throw new AuthzError();
  const month = (date ?? todayIST(ctx.now)).slice(0, 7);
  if (month > todayIST(ctx.now).slice(0, 7)) throw new UserError("Choose this month or an earlier month.");
  const branchId = await assertAiSwitches(db, scope, "assistant");
  const current = await aiScope(db, scope, "assistant");
  const { branchIds: branches } = current;
  const allowed = await workableBatches(db, current);
  const r = roster(db, branches);
  const groups = await db.select({ id: r.id, name: r.name, count: sql<number>`count(*)::int` })
    .from(r).where(inArray(r.id, allowed.map(b => b.id))).groupBy(r.id, r.name).orderBy(asc(r.name), asc(r.id));
  if (!groups.length) throw new UserError("No active students found.");
  const total = groups.reduce((n, b) => n + b.count, 0);
  const card = await createFile(ctx, {
    title: "Student report register · " + month, date: formatDate(todayIST(ctx.now)),
    blocks: [{ type: "paragraph", text: total + " reports requested. Choose Open in chat to check progress, stop or continue, and download each batch." },
      { type: "table", title: "Students at the time of request", basis: "Active enrolments",
        columns: [{ key: "batch", label: "Batch", type: "text" }, { key: "students", label: "Students", type: "number" }],
        rows: groups.map(b => [b.name, b.count]) }],
  }, "pdf");
  const id = card.href.split("/").pop()!;
  const data: Run = { month, branches, revision: await authRevision(db, scope.userId), paused: false, updated: Date.now(), version: 0, next: 0, batches: groups };
  await db.transaction(async tx => {
    await tx.delete(work).where(and(eq(work.kind, kind), lt(work.createdAt, expiry())));
    await tx.insert(work).values({ kind, branchId, ref: id, userId: scope.userId, data });
  });
  return { ...card, title: total + " student reports · Open for progress and ZIP downloads" };
}

async function lookup(db: DB, scope: Scope, id: string) {
  if (scope.role !== "super_admin" || !can(scope.role, "reports.view") || !z.uuid().safeParse(id).success) return;
  const [row] = await db.select().from(work).where(and(eq(work.kind, kind), eq(work.ref, id),
    eq(work.userId, scope.userId), gt(work.createdAt, expiry())));
  if (!row) return;
  const run = row.data as Run;
  if (run.revision !== await authRevision(db, scope.userId)) return;
  const current = await aiScope(db, scope, "assistant");
  if (!run.branches.every(b => current.branchIds.includes(b))) return;
  return { run, branchId: row.branchId };
}

async function buildBatch(db: DB, run: Run, now: Date) {
  const batch = run.batches[run.next];
  const r = roster(db, run.branches);
  const rows = await db.select({ name: r.student, id: r.studentId, a: attendance }).from(r)
    .leftJoin(attendance, and(eq(attendance.studentId, r.studentId), eq(attendance.batchId, r.id), eq(attendance.month, run.month)))
    .where(eq(r.id, batch.id)).orderBy(asc(r.student), asc(r.studentId));
  const from = new Date(run.month + "-01T00:00:00+05:30");
  const until = new Date(from);
  until.setUTCDate(until.getUTCDate() + new Date(Date.UTC(+run.month.slice(0, 4), +run.month.slice(5), 0)).getUTCDate());
  const results = await db.select({ student: attempts.studentId, test: tests.title, score: attempts.scoreHundredths,
    max: sql<number>`(select sum(marks)::int from test_questions where test_id = ${tests.id})` })
    .from(attempts).innerJoin(tests, eq(tests.id, attempts.testId)).where(and(eq(tests.batchId, batch.id),
      inArray(tests.branchId, run.branches), isNull(tests.deletedAt), eq(tests.status, "published"), gte(tests.endsAt, from),
      lt(tests.endsAt, until), lte(tests.endsAt, now), lte(tests.resultsPublishedAt, now), isNotNull(attempts.submittedAt),
      isNotNull(attempts.scoreHundredths))).orderBy(asc(tests.endsAt));
  const scores = Map.groupBy(results, t => t.student);
  const files: Record<string, Uint8Array> = {};
  for (const [i, { name, id, a }] of rows.entries()) {
    const rate = a && attendancePercent(a.present, a.late, a.absent, a.leave, a.medical);
    const marks = scores.get(id)?.map(t => `<li>${escape(t.test)} · ${t.score! / 100} out of ${t.max / 100}</li>`).join("");
    const title = String(i + 1).padStart(4, "0") + " " + name.replace(/[^\p{L}\p{M}\p{N} -]/gu, "").slice(0, 54);
    files[title + ".html"] = strToU8(page(name, `<p>${escape(batch.name)} · ${run.month}</p>
      <h2>Attendance${rate == null ? "" : " · " + rate + "%"}</h2>
      <p>${a ? `Present ${a.present} · Late ${a.late} · Absent ${a.absent} · Leave ${a.leave} · Medical ${a.medical}` : "No attendance recorded this month."}</p>
      ${rate != null && rate < LOW_ATTENDANCE_PERCENT ? "<p>Please speak to your teacher about catching up on missed lessons.</p>" : ""}
      <h2>Test results</h2>${marks ? "<ul>" + marks + "</ul>" : "<p>No results released this month.</p>"}
      <h2>Teacher’s comments</h2><p>__________________________________________________</p>`));
    if (i % 20 === 19) await new Promise(resolve => setTimeout(resolve, 0));
  }
  return { count: rows.length, zip: Buffer.from(zipSync(files, { level: 0 })).toString("base64") };
}

// Commit one complete batch at a time. A stop or competing worker invalidates the in-flight version.
const version = (id: string, run: Run) => and(eq(work.ref, id), eq(work.kind, kind), sql`(data->>'version')::int = ${run.version}`);
async function runBatch(db: DB, id: string, userId: string) {
  const user = await loadAuthedUser(db, userId);
  const state = user && await lookup(db, makeScope(user), id);
  if (!state) return;
  const { run, branchId } = state;
  if (run.paused || run.next >= run.batches.length) return;
  const { count, zip } = await buildBatch(db, run, new Date());
  run.batches[run.next].count = count;
  const saved = await db.transaction(async tx => {
    const updated = await tx.update(work).set({ data: { ...run, updated: Date.now(), version: run.version + 1, next: run.next + 1 } })
      .where(version(id, run)).returning({ id: work.id });
    if (!updated.length) return false;
    await tx.insert(work).values({ userId, branchId, kind, ref: id + ":" + run.next, data: { zip } });
    return true;
  });
  return saved && run.next + 1 < run.batches.length;
}

// Next keeps this work alive after the response, including when the owner closes the tab.
// A terminated instance can restart at the first unfinished batch from the progress link.
export async function scheduleReports(db: DB, id: string, userId: string) {
  const { after } = await import("next/server");
  after(() => runReports(db, id, userId));
}

export async function runReports(db: DB, id: string, userId: string) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && await runBatch(db, id, userId)) {
    // Leave the connection and event loop free for interactive requests between batches.
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

export async function reportsPage(db: DB, scope: Scope, id: string, batch: string | null, action?: string) {
  const state = await lookup(db, scope, id);
  if (!state) return null;
  const { run } = state;
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  if (batch !== null) {
    if (!/^\d+$/.test(batch) || +batch >= run.next) return null;
    const [row] = await db.select({ data: work.data }).from(work).where(and(eq(work.kind, kind),
      eq(work.ref, id + ":" + batch), eq(work.userId, scope.userId)));
    if (!row) return null;
    return new Response(new Uint8Array(Buffer.from((row.data as { zip: string }).zip, "base64")), { headers: {
      ...headers, "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="Reports-' + run.month + '-' + (+batch + 1) + '.zip"',
    } });
  }
  const done = run.next === run.batches.length;
  if (action && !done && ["stop", "continue"].includes(action) && run.paused !== (action === "stop")) {
    const paused = action === "stop";
    // Update the live row so a Stop arriving while a ZIP is committed keeps that ZIP.
    await db.update(work).set({ data: sql`data || jsonb_build_object('paused', ${paused}::boolean,
      'version', (data->>'version')::int + 1, 'updated', ${Date.now()}::bigint)` })
      .where(and(eq(work.ref, id), eq(work.kind, kind), eq(work.userId, scope.userId)));
    return new Response(null, { status: 303, headers: { ...headers, Location: "/api/assistant/files/" + id + "?view=1" } });
  }
  if (!done && !run.paused && Date.now() - run.updated > 60_000) await scheduleReports(db, id, scope.userId);
  const ready = run.batches.slice(0, run.next);
  const sum = (groups: Run["batches"]) => groups.reduce((n, b) => n + b.count, 0);
  const control = run.paused ? "continue" : "stop";
  return new Response(page("Student reports · " + run.month, `<p>${sum(ready)} of ${sum(run.batches)} reports ready${run.paused ? " · Paused" : ""}</p>
    <progress value="${run.next}" max="${run.batches.length}"></progress>
    ${done ? "" : `<form method="post"><button name="action" value="${control}">${run.paused ? "Continue" : "Stop"}</button></form>`}
    <h2>Batch downloads</h2><ol>${ready.map((b, i) => `<li><a href="?batch=${i}">${escape(b.name)} · ${b.count} reports (ZIP)</a></li>`).join("")}</ol>`,
  !done && !run.paused), { headers: { ...headers, "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'self'" } });
}
