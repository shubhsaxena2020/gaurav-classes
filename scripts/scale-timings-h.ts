/**
 * LOCAL-ONLY timings for the request flows (phase H) against the scale seed (scripts/seed-scale.ts + scripts/seed-scale-attendance.ts: 10,050 students).
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55437/gc_scale npx tsx scripts/scale-timings-h.ts
 * It WRITES a request backlog and decides some of them, so use a throw-away database. Refuses anything but localhost.
 * Each timing is the whole server function (all its queries): postgres.js with max_pipeline 1 (the production setting), warm connection, no network.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope, type Scope } from "../src/server/scope";
import { issueStudentLogin } from "../src/server/student-login";
import { createLeaveRequest, decideRequest, getStaffRequest, listApprovalQueue, listMyRequests, pendingRequestCount } from "../src/server/requests";
import { addDays, todayIST } from "../src/lib/money";

const url = process.env.SCALE_PG_URL;
if (!url || !["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname)) throw new Error("SCALE_PG_URL must be a LOCAL Postgres (never the live database).");

const captured: { query: string; params: unknown[] }[] = [];
const sqlc = postgres(url, { max: 5, prepare: false, max_pipeline: 1, onnotice: () => {}, debug: (_c, query, params) => void captured.push({ query, params: params as unknown[] }) });
const db = drizzle(sqlc, { schema }) as unknown as DB;

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const p95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.95))];
const rows: string[] = [];
const explains: string[] = [];

async function measure(label: string, fn: () => Promise<unknown>, opts: { explain?: RegExp; runs?: number } = {}) {
  const ms: number[] = [];
  let last: unknown;
  await fn();
  for (let i = 0; i < (opts.runs ?? 9); i++) {
    const t = performance.now();
    last = await fn();
    ms.push(performance.now() - t);
  }
  const n = Array.isArray(last) ? last.length : (last as { rows?: unknown[] })?.rows?.length;
  rows.push(`| ${label} | ${n ?? "-"} | ${median(ms).toFixed(0)} | ${Math.max(...ms).toFixed(0)} |`);
  if (opts.explain) {
    captured.length = 0;
    await fn();
    const q = captured.filter((c) => opts.explain!.test(c.query)).sort((a, b) => b.query.length - a.query.length)[0];
    if (q) {
      const out = await sqlc.unsafe(`explain (analyze, buffers, costs off, timing off) ${q.query}`, q.params as never[]);
      explains.push(`#### ${label}\n\n\`\`\`\n${out.map((x) => (x as Record<string, string>)["QUERY PLAN"]).join("\n")}\n\`\`\`\n`);
    }
  }
}

const decideRows: string[] = [];
async function timeDecisions(label: string, scope: Scope, ids: string[], input: { action: string; note?: string }) {
  const ms: number[] = [];
  const extra: string[] = [];
  const stmts: number[] = [];
  for (const id of ids) {
    captured.length = 0;
    const t = performance.now();
    const r = await decideRequest(db, scope, id, input);
    ms.push(performance.now() - t);
    stmts.push(captured.length);
    if (extra.length < 1) extra.push(JSON.stringify(r.result).slice(0, 110));
  }
  decideRows.push(`| ${label} | ${ids.length} | ${median(ms).toFixed(0)} | ${p95(ms).toFixed(0)} | ${Math.max(...ms).toFixed(0)} | ${median(stmts)} | ${extra[0] ?? ""} |`);
}

async function scopeOf(id: string): Promise<Scope> {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("user missing: run seed-scale first");
  return makeScope(u);
}

async function main() {
  const owner = await scopeOf(DEMO_IDS.owner);
  const geeta = await scopeOf(DEMO_IDS.adminGeeta);
  const teacherId = "00000000-0000-4000-8000-000000005001";
  const teacher = await scopeOf(teacherId);
  const today = todayIST();
  const [{ n: students }] = await sqlc`select count(*)::int n from students`;
  const [{ n: already }] = await sqlc`select count(*)::int n from service_requests`;
  if (already > 0) throw new Error("This database already has requests. Use a fresh one.");
  console.log(`Dataset: ${students} students.\n`);

  // ---- the backlog: 3,000 leave + 800 correction + 100 certificate + 100 grievance pending, 2,000 decided -------------------------------------------
  const t0 = performance.now();
  await sqlc`
    insert into service_requests (kind, status, branch_id, student_id, requested_by, requested_by_name, subtype, from_date, to_date, reason, created_at)
    select 'leave', 'pending', s.branch_id, s.id, ${DEMO_IDS.owner}, 'Scale Parent', (array['leave','medical'])[1 + (abs(hashtext(s.id::text)) % 2)], current_date - 2, current_date + 2, 'Scale backlog leave',
           now() - (abs(hashtext(s.id::text)) % 20000) * interval '1 minute'
    from students s where s.active order by s.id limit 3000`;
  await sqlc`
    insert into service_requests (kind, status, branch_id, student_id, batch_id, sheet_id, requested_by, requested_by_name, subtype, from_code, from_date, to_date, reason, created_at)
    select distinct on (x.student_id, x.sheet_id) 'correction', 'pending', sh.branch_id, x.student_id, sh.batch_id, sh.id, ${DEMO_IDS.owner}, 'Scale Parent', 'present', 'absent', sh.sheet_date, sh.sheet_date, 'Scale backlog correction',
           now() - (abs(hashtext(x.student_id::text)) % 20000) * interval '1 minute'
    from attendance_exceptions x join attendance_sheets sh on sh.id = x.sheet_id
    where x.code = 'absent' and sh.sheet_date >= current_date - 28 and sh.sheet_date < current_date
    order by x.student_id, x.sheet_id limit 800`;
  await sqlc`
    insert into service_requests (kind, status, branch_id, student_id, requested_by, requested_by_name, subtype, reason, created_at)
    select 'certificate', 'pending', s.branch_id, s.id, ${DEMO_IDS.owner}, 'Scale Parent', (array['bonafide','attendance','fee_paid'])[1 + (abs(hashtext(s.id::text)) % 3)], 'Scale backlog certificate', now() - (abs(hashtext(s.id::text)) % 20000) * interval '1 minute'
    from students s where s.active order by s.id desc limit 100`;
  await sqlc`
    insert into service_requests (kind, status, branch_id, student_id, requested_by, requested_by_name, subtype, reason, created_at)
    select 'grievance', 'pending', s.branch_id, s.id, ${DEMO_IDS.owner}, 'Scale Parent', 'other', 'Scale backlog complaint', now() - (abs(hashtext(s.id::text)) % 20000) * interval '1 minute'
    from students s where s.active order by s.id desc offset 200 limit 100`;
  await sqlc`
    insert into service_requests (kind, status, branch_id, student_id, requested_by, requested_by_name, subtype, from_date, to_date, reason, decided_by, decided_by_name, decided_at, created_at)
    select 'leave', (array['approved','rejected'])[1 + (abs(hashtext(s.id::text)) % 2)]::service_request_status, s.branch_id, s.id, ${DEMO_IDS.owner}, 'Scale Parent', 'leave', current_date - 40, current_date - 38, 'Scale decided leave',
           ${DEMO_IDS.owner}, 'Demo Owner', now() - interval '30 days', now() - interval '31 days'
    from students s where s.active order by s.id desc offset 5000 limit 2000`;
  const [c] = await sqlc`select count(*) filter (where status = 'pending')::int pending, count(*) filter (where status <> 'pending')::int decided, count(*)::int total from service_requests`;
  console.log(`Backlog written in ${(performance.now() - t0).toFixed(0)} ms: ${JSON.stringify(c)}.\n`);
  await sqlc`analyze service_requests`;

  // ---- reads --------------------------------------------------------------------------------------------------------------------------------------
  const [firstGeeta] = await sqlc`select id from service_requests where status = 'pending' and branch_id = ${DEMO_IDS.geeta} order by created_at, id limit 1`;
  const deep = await listApprovalQueue(db, owner, { status: "pending", size: 50 });
  let cursor = deep.next;
  for (let i = 0; i < 40 && cursor; i++) cursor = (await listApprovalQueue(db, owner, { status: "pending", size: 50, cursor })).next;
  console.log("| Read | Rows | Median ms | Max ms |\n|---|---|---|---|");
  await measure("Approval inbox, owner, waiting, first 20", () => listApprovalQueue(db, owner, { status: "pending" }), { explain: /from "service_requests"/ });
  await measure("Approval inbox, owner, waiting, a page ~2,000 deep", () => listApprovalQueue(db, owner, { status: "pending", size: 50, cursor }));
  await measure("Approval inbox, Geeta branch admin, waiting", () => listApprovalQueue(db, geeta, { status: "pending" }));
  await measure("Approval inbox, a teacher (own batches), waiting", () => listApprovalQueue(db, teacher, { status: "pending" }), { explain: /from "service_requests"/ });
  await measure("Approval inbox, owner, decided (newest first)", () => listApprovalQueue(db, owner, { status: "decided" }));
  await measure("Approval inbox, owner, waiting, certificates only", () => listApprovalQueue(db, owner, { status: "pending", kind: "certificate" }));
  await measure("Nav badge (pending count), owner", () => pendingRequestCount(db, owner).then((n) => [n]), { explain: /select count/ });
  await measure("Nav badge (pending count), a teacher", () => pendingRequestCount(db, teacher).then((n) => [n]));
  await measure("One request page (detail), owner", () => getStaffRequest(db, owner, firstGeeta.id as string).then((r) => [r]));
  await measure("A requester's own list (parent with 1 request)", () => listMyRequests(db, DEMO_IDS.owner, { size: 15 }));

  // ---- writes: make a request (a student with a login, notifying admins and teachers) --------------------------------------------------------------
  const pupils = await sqlc`select distinct s.id from students s join enrolments e on e.student_id = s.id and e.status = 'active' where s.user_id is null and s.active order by s.id offset 6000 limit 12`;
  const me: { id: string; name: string; role: "student" }[] = [];
  for (const p of pupils) {
    await issueStudentLogin(db, owner, p.id as string, "Secret@123");
    const [u] = await sqlc`select user_id from students where id = ${p.id}`;
    me.push({ id: u.user_id as string, name: "Scale student", role: "student" });
  }
  const mk: number[] = [];
  for (let i = 0; i < me.length; i++) {
    const t = performance.now();
    await createLeaveRequest(db, me[i], { from: addDays(today, 1), to: addDays(today, 3), kind: "leave", reason: "Scale measurement leave" });
    mk.push(performance.now() - t);
  }
  rows.push(`| Make a leave request (insert, audit, notify admins and teachers) | 1 | ${median(mk).toFixed(0)} | ${Math.max(...mk).toFixed(0)} |`);
  console.log(rows.join("\n"));

  // ---- the approve action ---------------------------------------------------------------------------------------------------------------------------
  const pick = async (sqltext: string) => (await sqlc.unsafe(sqltext)).map((r) => r.id as string);
  // Students with absences in the last four weeks, so an approval has real sheets to change.
  const absentees = await sqlc`
    select distinct x.student_id, s.branch_id from attendance_exceptions x join attendance_sheets sh on sh.id = x.sheet_id join students s on s.id = x.student_id
    where x.code = 'absent' and sh.sheet_date >= current_date - 28 order by x.student_id limit 300`;
  const mkLeave = async (studentIds: string[], from: string, to: string) => {
    const out: string[] = [];
    for (const sid of studentIds) {
      const [r] = await sqlc`
        insert into service_requests (kind, status, branch_id, student_id, requested_by, requested_by_name, subtype, from_date, to_date, reason)
        select 'leave', 'pending', s.branch_id, s.id, ${DEMO_IDS.owner}, 'Scale Parent', 'medical', ${from}::date, ${to}::date, 'Scale decision leave' from students s where s.id = ${sid} returning id`;
      out.push(r.id as string);
    }
    return out;
  };
  const sids = absentees.map((a) => a.student_id as string);
  const geetaIds = absentees.filter((a) => a.branch_id === DEMO_IDS.geeta).map((a) => a.student_id as string);
  const long = await mkLeave(sids.slice(0, 15), addDays(today, -28), addDays(today, 2));
  const short = await mkLeave(geetaIds.slice(0, 15), addDays(today, -3), addDays(today, 2));
  const teachers = await sqlc`
    select distinct e.student_id from enrolments e join batch_teachers bt on bt.batch_id = e.batch_id and bt.teacher_id = ${teacherId}::uuid where e.status = 'active' order by e.student_id limit 12`;
  const tLeave = await mkLeave(teachers.map((t) => t.student_id as string), addDays(today, -3), addDays(today, 2));
  const corr = await pick(`select r.id from service_requests r where r.kind = 'correction' and r.status = 'pending' and r.from_date >= current_date - 6 order by r.id limit 15`);
  const cert = await pick(`select r.id from service_requests r where r.kind = 'certificate' and r.status = 'pending' and r.subtype = 'fee_paid' order by r.id limit 10`);
  const certAtt = await pick(`select r.id from service_requests r where r.kind = 'certificate' and r.status = 'pending' and r.subtype = 'attendance' order by r.id limit 10`);
  const grv = await pick(`select r.id from service_requests r where r.kind = 'grievance' and r.status = 'pending' order by r.id limit 10`);
  await timeDecisions("Approve leave, 31 days (28 back, 2 ahead) over real sheets: owner", owner, long, { action: "approve", note: "ok" });
  await timeDecisions("Approve leave, 6 days (3 back, 2 ahead): branch admin", geeta, short, { action: "approve", note: "ok" });
  await timeDecisions("Approve leave, 6 days: a teacher of the batch", teacher, tLeave, { action: "approve", note: "ok" }).catch((e) => decideRows.push(`| (teacher leave approvals) | - | - | - | - | - | ${(e as Error).message.slice(0, 80)} |`));
  await timeDecisions("Approve correction (one mark, summary rebuilt): owner", owner, corr, { action: "approve", note: "ok" });
  await timeDecisions("Issue fee-paid certificate: owner", owner, cert, { action: "approve" });
  await timeDecisions("Issue attendance certificate: owner", owner, certAtt, { action: "approve" });
  await timeDecisions("Reply to and close a complaint: owner", owner, grv, { action: "close", note: "Fixed, thank you." });
  await timeDecisions("Reject a leave request: owner", owner, await mkLeave(sids.slice(100, 110), addDays(today, 1), addDays(today, 2)), { action: "reject", note: "Not this week, sorry" });

  console.log("\n### Deciding\n\n| Action | Runs | Median ms | p95 ms | Max ms | SQL statements | Example result |\n|---|---|---|---|---|---|---|");
  console.log(decideRows.join("\n"));
  const [after] = await sqlc`select (select count(*) from attendance_premarks)::int premarks, (select count(*) from notification_events where kind in ('request_new','request_decided'))::int events, (select count(*) from notification_recipients r join notification_events e on e.id = r.event_id where e.kind in ('request_new','request_decided'))::int recipients, (select count(*) from audit_log where action like 'service.%')::int audits`;
  console.log(`\nAfter: ${JSON.stringify(after)}`);
  console.log("\n### EXPLAIN (ANALYZE, BUFFERS)\n");
  console.log(explains.join("\n"));
  await sqlc.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
