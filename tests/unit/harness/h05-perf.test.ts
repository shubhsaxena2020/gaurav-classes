/**
 * WP-05 acceptance: the owner "Needs attention" panel loads in under 1.5 s on 500 seeded students in a real local Postgres (docker).
 * Opt-in: set H05_PG_PROOF (a random token) AND H05_PG_URL to a LOOPBACK database named gc_h05_<something> (e.g. postgres://postgres:pw@127.0.0.1:55445/gc_h05_perf); anything else is refused.
 * Everything runs in a private throwaway database (gc_h05_perf_<rand>) that is dropped at the end. Uses only synthetic data.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { DB } from "@/db";
import { migrations } from "@/db/migrations.generated";
import { feesOverdue } from "@/server/harness/analysis/metrics";
import { needsAttention } from "@/server/harness/analysis/exceptions";
import { applyH05Migration } from "./h05-fixture";
import { assertDisposableProof, assertOnlyDisposableDatabases, PROOF_SQL, safeConnection, ScratchDb, type SafeConnection } from "./h05-pg-guard";

const url = process.env.H05_PG_URL;
// Needs BOTH H05_PG_URL and H05_PG_PROOF; the proof token must also be stored in h05_disposable_marker on the target server (see h05-pg-guard.ts).
const N = 500;

describe.skipIf(!url)("needs-attention panel performance (500 students, local postgres)", () => {
  let client: ReturnType<typeof postgres>;
  let db: DB;
  let conn: SafeConnection;
  let scratch: ScratchDb | undefined;
  let adminOpen: (() => ReturnType<typeof postgres>) | undefined;
  const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  beforeAll(async () => {
    conn = safeConnection(url);
    // Plain fields, never the URL: nothing in the string can redirect the driver. One short-lived admin connection per step, always closed.
    const admin = () => postgres({ host: conn.host, port: conn.port, user: conn.user, password: conn.password, database: conn.database, max: 1, onnotice: () => {} });
    const a1 = admin();
    try {
      const [cur] = await a1`select current_database() as name`;
      if (cur.name !== conn.database) throw new Error("connected to an unexpected database");
      // Independent proof that this cluster was provisioned as disposable (a marker created by whoever started the container), BEFORE any DDL.
      const marker = await a1.unsafe(PROOF_SQL).then((r) => (r[0]?.token as string | undefined), () => undefined);
      assertDisposableProof(process.env.H05_PG_PROOF, marker);
      assertOnlyDisposableDatabases((await a1`select datname from pg_database`).map((r) => r.datname as string));
      scratch = new ScratchDb((s) => a1.unsafe(s));
      await scratch.create();
    } finally { await a1.end(); }
    adminOpen = admin;
    client = postgres({ host: conn.host, port: conn.port, user: conn.user, password: conn.password, database: scratch.name, max: 4, onnotice: () => {}, prepare: false });
    const [here] = await client`select current_database() as name`;
    if (here.name !== scratch.name) throw new Error("scratch connection points at the wrong database");
    for (const m of migrations) for (const stmt of m.statements) await client.unsafe(stmt);
    db = drizzle(client, { schema }) as unknown as DB;
    await applyH05Migration(db);
    const b = u(1), prog = u(2);
    await client.unsafe(`
      insert into branches (id, name, code) values ('${b}', 'Perf', 'PERF');
      insert into programmes (id, name) values ('${prog}', 'Perf programme');
      insert into batches (id, branch_id, programme_id, name, capacity)
        select ('00000000-0000-4000-8001-' || lpad(g::text, 12, '0'))::uuid, '${b}', '${prog}', 'Batch ' || g, 60 from generate_series(1, 10) g;
      insert into students (id, branch_id, name, phone)
        select ('00000000-0000-4000-8002-' || lpad(g::text, 12, '0'))::uuid, '${b}', 'Student ' || lpad(g::text, 4, '0'), '7' || lpad(g::text, 9, '0') from generate_series(1, ${N}) g;
      insert into enrolments (id, student_id, batch_id, branch_id, joined_on, total_fee_paise)
        select ('00000000-0000-4000-8003-' || lpad(g::text, 12, '0'))::uuid, ('00000000-0000-4000-8002-' || lpad(g::text, 12, '0'))::uuid,
          ('00000000-0000-4000-8001-' || lpad((1 + g % 10)::text, 12, '0'))::uuid, '${b}', '2026-09-01', 30000 from generate_series(1, ${N}) g;
      insert into fee_instalments (enrolment_id, branch_id, seq, due_on, amount_paise)
        select ('00000000-0000-4000-8003-' || lpad(g::text, 12, '0'))::uuid, '${b}', s, (date '2026-09-15' + (s - 1) * 30), 10000 from generate_series(1, ${N}) g, generate_series(1, 3) s;
      insert into payments (branch_id, enrolment_id, student_id, amount_paise, mode, received_on, receipt_no)
        select '${b}', ('00000000-0000-4000-8003-' || lpad(g::text, 12, '0'))::uuid, ('00000000-0000-4000-8002-' || lpad(g::text, 12, '0'))::uuid, 10000, 'cash', '2026-10-16', g from generate_series(1, ${N}) g where g % 3 < 2;
      insert into payments (branch_id, enrolment_id, student_id, amount_paise, mode, received_on, receipt_no)
        select '${b}', ('00000000-0000-4000-8003-' || lpad(g::text, 12, '0'))::uuid, ('00000000-0000-4000-8002-' || lpad(g::text, 12, '0'))::uuid, 10000, 'upi', '2026-11-20', 1000 + g from generate_series(1, ${N}) g where g % 5 = 0;
      insert into harness_fee_reminders (enrolment_id, branch_id, sent_on)
        select ('00000000-0000-4000-8003-' || lpad(g::text, 12, '0'))::uuid, '${b}', '2026-12-01' from generate_series(1, ${N}) g where g % 10 = 0;
      insert into attendance_sheets (id, branch_id, batch_id, sheet_date)
        select ('00000000-0000-4000-8004-' || lpad(((bn - 1) * 40 + d)::text, 12, '0'))::uuid, '${b}', ('00000000-0000-4000-8001-' || lpad(bn::text, 12, '0'))::uuid, date '2026-11-10' + d
        from generate_series(1, 10) bn, generate_series(0, 39) d;
      insert into attendance_exceptions (sheet_id, student_id, code)
        select sh.id, e.student_id, 'absent' from attendance_sheets sh join enrolments e on e.batch_id = sh.batch_id
        where ((extract(day from sh.sheet_date)::int * 7 + right(e.id::text, 4)::int) % 9 = 0) or (right(e.id::text, 4)::int % 25 = 0 and sh.sheet_date >= date '2026-12-17');
      insert into tests (id, branch_id, batch_id, title, status, starts_at, ends_at, duration_min)
        select ('00000000-0000-4000-8005-' || lpad(((bn - 1) * 3 + t)::text, 12, '0'))::uuid, '${b}', ('00000000-0000-4000-8001-' || lpad(bn::text, 12, '0'))::uuid, 'Test ' || t, 'published', now() - interval '60 days', now() + interval '60 days', 30
        from generate_series(1, 10) bn, generate_series(1, 3) t;
      insert into test_questions (test_id, branch_id, ord, type, body, answer, marks)
        select id, '${b}', q, 'numeric', 'q', '{"value":"1"}'::jsonb, 10 from tests, generate_series(1, 3) q;
      insert into attempts (test_id, student_id, batch_id, branch_id, started_at, deadline_at, submitted_at, score_hundredths)
        select t.id, e.student_id, e.batch_id, '${b}', timestamptz '2026-12-10 05:00+00', timestamptz '2026-12-10 06:00+00', timestamptz '2026-12-10 05:30+00' + (right(e.id::text, 4)::int % 9) * interval '1 day', (right(e.id::text, 4)::int * 37 % 3001)
        from tests t join enrolments e on e.batch_id = t.batch_id where right(t.id::text, 2)::int % 3 <> 0;
      analyze;
    `);
  }, 240_000);
  afterAll(async () => {
    await client?.end();
    // Drop only the database THIS run created (scratch.created is set only after its own CREATE succeeded); never on a failed or foreign name.
    if (scratch?.created && adminOpen) {
      const a2 = adminOpen();
      try {
        scratch.exec = (q) => a2.unsafe(q);
        await scratch.drop();
      } finally { await a2.end(); }
    }
  });

  it("matches the arithmetic oracle and loads in under 1.5 s", async () => {
    const env = { db, principal: { userId: u(10), role: "super_admin", active: true, branchIds: [], all: true }, today: "2026-12-20" };
    await needsAttention(env); // warm-up: plan cache, connection
    const t0 = performance.now();
    const r = await needsAttention(env);
    const ms = performance.now() - t0;
    console.log(`needs-attention panel: ${ms.toFixed(0)} ms for ${N} students`);
    expect(ms).toBeLessThan(1500);
    // oracle: everyone owes 30000 (all three instalments are due) minus 10000 if g%3<2 minus 10000 if g%5==0
    let overdue = 0, owing = 0;
    for (let g = 1; g <= N; g++) { const o = 30000 - (g % 3 < 2 ? 10000 : 0) - (g % 5 === 0 ? 10000 : 0); overdue += o; if (o > 0) owing++; }
    const fo = await feesOverdue(env);
    expect(fo.ok && fo.value).toEqual({ overduePaise: overdue, studentsOverdue: owing, enrolmentsOverdue: owing });
    const by = Object.fromEntries(r.lists.map((l) => [l.kind, l]));
    expect(by.overdue_fees.total).toBe(owing);
    expect(by.overdue_fees.items).toHaveLength(20);
    // reminded on 12-01 (19 days ago) and never paid since: g%10==0 and still owing
    let remindedOwing = 0;
    for (let g = 10; g <= N; g += 10) { const paidSince = false; if (!paidSince && 30000 - (g % 3 < 2 ? 10000 : 0) - (g % 5 === 0 ? 10000 : 0) > 0) remindedOwing++; }
    expect(by.unpaid_after_reminder.total).toBe(remindedOwing);
  }, 120_000);
});
