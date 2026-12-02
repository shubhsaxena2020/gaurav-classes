/**
 * LOCAL-ONLY timings for the notification centre against the scale seed (scripts/seed-scale.ts + scripts/seed-scale-notifications.ts).
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55434/gc_scale npx tsx scripts/scale-timings-e.ts
 * Each timing is the whole server function (all its queries) for one page or one change: postgres.js with max_pipeline 1 (the production setting),
 * warm connection, no network. It PUBLISHES real changes (cancels, announcements) into the local database, so use a throw-away one.
 */
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/db/schema";
import type { DB } from "../src/db";
import { DEMO_IDS } from "../src/db/seed";
import { loadAuthedUser } from "../src/server/auth-core";
import { makeScope, type Scope } from "../src/server/scope";
import { createAnnouncement } from "../src/server/announcements";
import { addExtraClass, cancelOccurrence, revertException } from "../src/server/occurrences";
import { eventCounts, listEvents, listFamilies, listInbox, markRead, markWhatsappSent, unreadCount, unreadOccurrenceIds } from "../src/server/notifications";
import { addDays, todayIST } from "../src/lib/money";

const url = process.env.SCALE_PG_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("SCALE_PG_URL must be a LOCAL Postgres.");

const captured: { query: string; params: unknown[] }[] = [];
const sqlc = postgres(url, { max: 5, prepare: false, max_pipeline: 1, onnotice: () => {}, debug: (_c, query, params) => void captured.push({ query, params: params as unknown[] }) });
const db = drizzle(sqlc, { schema }) as unknown as DB;

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const rows: string[] = [];
const explains: string[] = [];
async function measure(label: string, fn: () => Promise<unknown>, opts: { explain?: RegExp; runs?: number } = {}) {
  const ms: number[] = [];
  let last: unknown;
  await fn(); // warm the plan cache
  for (let i = 0; i < (opts.runs ?? 7); i++) {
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
/** One-shot timings (each run changes data, so they cannot be repeated on the same object). */
async function once(label: string, runs: { n: string; fn: () => Promise<unknown> }[]) {
  const ms: number[] = [];
  for (const r of runs) {
    const t = performance.now();
    await r.fn();
    ms.push(performance.now() - t);
  }
  rows.push(`| ${label} | ${runs.map((r) => r.n).join(", ")} | ${median(ms).toFixed(0)} | ${Math.max(...ms).toFixed(0)} |`);
}

async function scopeOf(id: string): Promise<Scope> {
  const u = await loadAuthedUser(db, id);
  if (!u) throw new Error("user missing: run seed-scale first");
  return makeScope(u);
}

async function main() {
  const owner = await scopeOf(DEMO_IDS.owner);
  const geeta = await scopeOf(DEMO_IDS.adminGeeta);
  const today = todayIST();
  const [c] = await sqlc`select (select count(*) from students)::int students, (select count(*) from users where role = 'student')::int student_logins, (select count(*) from users where role = 'parent')::int parent_logins, (select count(*) from parent_links)::int parent_links, (select count(*) from batches)::int batches`;
  console.log(`Dataset: ${JSON.stringify(c)}.\n`);

  // 1. Fan-out of a change to one class: the 8 largest batches, one future class each.
  const bigBatches = await sqlc`
    select e.batch_id as id, count(*)::int n from enrolments e join batches b on b.id = e.batch_id
    where b.name like 'Scale Batch%' and e.status = 'active' group by e.batch_id order by n desc limit 8`;
  const picks: { id: string; occurrenceId: string; roster: number }[] = [];
  for (const b of bigBatches) {
    const [o] = await sqlc`select id from timetable_occurrences where batch_id = ${b.id} and date > ${today} and date <= ${addDays(today, 14)} and status = 'scheduled' order by date, start_min limit 1`;
    if (o) picks.push({ id: b.id as string, occurrenceId: o.id as string, roster: b.n as number });
  }
  const cancelled: { exceptionId: string }[] = [];
  await once(
    "Cancel one class: event + students + parents + teacher rows (8 largest batches)",
    picks.map((p) => ({ n: String(p.roster), fn: async () => void cancelled.push(await cancelOccurrence(db, owner, { occurrenceId: p.occurrenceId, reasonCode: "holiday" })) })),
  );
  const ev = await sqlc`select e.id, (select count(*) from notification_recipients r where r.event_id = e.id)::int rows from notification_events e order by e.created_at desc limit 8`;
  console.log(`Recipient rows written by those 8 cancels: ${ev.map((e) => e.rows).join(", ")}\n`);
  // An extra class and its undo (the seed's weekly slots clash on room names, so an undo of a cancel that re-checks its slot is refused for most classes there;
  // an extra class has no slot to re-check). One Sunday, a room nobody uses, no teacher.
  const sunday = (() => {
    let d = addDays(today, 3);
    while ((new Date(`${d}T00:00:00Z`).getUTCDay() || 7) !== 7) d = addDays(d, 1);
    return d;
  })();
  const extras: { exceptionId: string }[] = [];
  await once("Add an extra class (event + all rows)", picks.map((p, i) => ({ n: String(p.roster), fn: async () => void extras.push(await addExtraClass(db, owner, { batchId: p.id, date: sunday, start: "05:00", end: "05:30", room: `ZZ-${i}`, reasonCode: "" })) })));
  await once("Undo that extra class (a second event and fan-out)", extras.map((x, i) => ({ n: String(picks[i].roster), fn: () => revertException(db, owner, x.exceptionId) })));

  // 2. Announcements: one batch, one branch, every branch (the largest fan-outs). 30 of the last kind build up a realistic history.
  const batch = picks[0];
  await once("Announcement to the largest batch", [1, 2, 3].map((i) => ({ n: String(batch.roster), fn: () => createAnnouncement(db, owner, { target: "batch", batchId: batch.id, title: `Batch notice ${i}`, body: "Test on Monday, chapters 1 to 3." }) })));
  await once("Announcement to one branch (about a third of the students)", [1, 2, 3].map((i) => ({ n: "branch", fn: () => createAnnouncement(db, geeta, { target: "branch", branchId: DEMO_IDS.geeta, title: `Branch notice ${i}`, body: "Parent meeting on Saturday." }) })));
  await once(
    "Announcement to every branch (all 10,000 students, their parents, all teachers)",
    Array.from({ length: 30 }, (_, i) => ({ n: String(i + 1), fn: () => createAnnouncement(db, owner, { target: "all", title: `Centre notice ${i + 1}`, body: "The centre is closed on Sunday." }) })).slice(0, 30),
  );
  const [t] = await sqlc`select (select count(*) from notification_events)::int events, (select count(*) from notification_recipients)::int recipients, pg_size_pretty(pg_total_relation_size('notification_recipients')) total, pg_size_pretty(pg_relation_size('notification_recipients')) heap, pg_size_pretty(pg_indexes_size('notification_recipients')) indexes`;
  console.log(`Storage after the runs: ${JSON.stringify(t)}\n`);

  // 3. The pages. A student with a login and a parent, both in the middle of the id range.
  const stu = (await sqlc`select s.id as student_id, s.user_id from students s join notification_recipients r on r.user_id = s.user_id where s.user_id is not null group by s.id, s.user_id order by count(*) desc limit 1`)[0];
  const par = (await sqlc`select pl.parent_user_id as user_id, pl.student_id from parent_links pl join notification_recipients r on r.user_id = pl.parent_user_id group by pl.parent_user_id, pl.student_id order by count(*) desc limit 1`)[0];
  const unreadN = (await sqlc`select count(*)::int n from notification_recipients where user_id = ${stu.user_id} and read_at is null`)[0].n;
  console.log(`Inbox owner: student login with ${unreadN} unread rows.\n`);
  console.log("| Page or action | Rows | Median ms | Max ms |\n|---|---|---|---|");
  console.log(rows.join("\n"));
  rows.length = 0;
  const page1 = await listInbox(db, stu.user_id as string, { size: 20 });
  await measure("Inbox page 1 (20 rows) with the unread count", async () => ({ rows: [await listInbox(db, stu.user_id as string, { size: 20 }), await unreadCount(db, stu.user_id as string)] }), { explain: /order by "notification_recipients"."created_at" desc/ });
  await measure("Inbox page 2 (keyset cursor)", () => listInbox(db, stu.user_id as string, { size: 20, cursor: page1.next }).then((p) => p.rows));
  let cursor = page1.next;
  for (let i = 0; i < 1 && cursor; i++) cursor = (await listInbox(db, stu.user_id as string, { size: 20, cursor })).next;
  await measure("Inbox page 3", () => listInbox(db, stu.user_id as string, { size: 20, cursor }).then((p) => p.rows));
  await measure("Inbox page 1 of a parent", () => listInbox(db, par.user_id as string, { size: 20 }).then((p) => p.rows));
  await measure("Home screen extra: unread badge (student)", async () => ({ rows: [await unreadCount(db, stu.user_id as string)] }), { explain: /count\(\*\)::int as n from \(select 1 from notification_recipients/ });
  await measure("Home screen extra: unread badge (parent, one child) + New tags on 6 classes", async () => {
    const occ = (await sqlc`select id from timetable_occurrences where date >= ${today} limit 6`).map((o) => o.id as string);
    return { rows: [await unreadCount(db, par.user_id as string, par.student_id as string), await unreadOccurrenceIds(db, par.user_id as string, par.student_id as string, occ)] };
  });
  // Staff pages.
  const big = (await sqlc`select e.id from notification_events e where e.title like 'Centre notice%' order by e.created_at desc limit 1`)[0].id as string;
  await measure("Sent notices list, owner (20 newest events with family counts)", () => listEvents(db, owner, { size: 20 }).then((p) => p.rows), { explain: /count\(\*\)::int/ });
  await measure("Sent notices list, Geeta admin", () => listEvents(db, geeta, { size: 20 }).then((p) => p.rows));
  await measure("Not yet informed, owner, page 1 (30 of 10,050 families)", () => listFamilies(db, owner, big, { size: 30 }).then((p) => p.rows), { explain: /order by "students"."name"/ });
  const f1 = await listFamilies(db, owner, big, { size: 30 });
  let fc = f1.next;
  for (let i = 0; i < 100 && fc; i++) fc = (await listFamilies(db, owner, big, { size: 30, cursor: fc })).next; // about page 100
  await measure("Not yet informed, owner, page 101 (deep keyset page)", () => listFamilies(db, owner, big, { size: 30, cursor: fc }).then((p) => p.rows));
  await measure("Not yet informed, Geeta admin, page 1", () => listFamilies(db, geeta, big, { size: 30 }).then((p) => p.rows));
  await measure("Event counts for one notice", async () => ({ rows: [await eventCounts(db, owner, big)] }));
  const fam = (await listFamilies(db, owner, big, { size: 30 })).rows;
  let k = 0;
  await measure("Tap WhatsApp for one family (record sent state)", async () => ({ rows: [await markWhatsappSent(db, owner, big, fam[k++].studentId)] }), { runs: 7 });
  await measure("Mark all read (this student's unread rows)", async () => ({ rows: [await markRead(db, stu.user_id as string, "all")] }), { runs: 1 });

  // 4. EXPLAIN of the fan-out itself (rolled back).
  const sample = picks[0];
  await sqlc
    .begin(async (tx) => {
      const [e] = await tx`insert into notification_events (kind, branch_id, batch_id, title) values ('class_cancelled', ${DEMO_IDS.geeta}, ${sample.id}, 'explain') returning id`;
      const out = await tx.unsafe(
        `explain (analyze, costs off, timing off) insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
         select '${e.id}'::uuid, 'student', s.user_id, s.id, s.branch_id from students s
         where s.active and s.deleted_at is null and exists (select 1 from enrolments en where en.student_id = s.id and en.batch_id = '${sample.id}'::uuid and en.status = 'active' and en.joined_on <= '${addDays(today, 3)}'::date)
         on conflict do nothing`,
      );
      explains.push(`#### Fan-out, student rows for the largest batch (${sample.roster} students, rolled back)\n\n\`\`\`\n${out.map((x) => (x as Record<string, string>)["QUERY PLAN"]).join("\n")}\n\`\`\`\n`);
      throw new Error("rollback");
    })
    .catch((e) => {
      if (e.message !== "rollback") throw e;
    });
  await sqlc
    .begin(async (tx) => {
      const [e] = await tx`insert into notification_events (kind, title) values ('announcement', 'explain') returning id`;
      const t0 = performance.now();
      await tx.unsafe(
        `insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
         select '${e.id}'::uuid, 'student', s.user_id, s.id, s.branch_id from students s
         where s.active and s.deleted_at is null and exists (select 1 from enrolments en where en.student_id = s.id and en.status = 'active') on conflict do nothing`,
      );
      const a = performance.now() - t0;
      const t1 = performance.now();
      await tx.unsafe(
        `insert into notification_recipients (event_id, role, user_id, student_id, branch_id)
         select r.event_id, 'parent', pl.parent_user_id, r.student_id, r.branch_id from notification_recipients r join parent_links pl on pl.student_id = r.student_id
         join users u on u.id = pl.parent_user_id and u.active and u.deleted_at is null where r.event_id = '${e.id}'::uuid and r.role = 'student' on conflict do nothing`,
      );
      explains.push(`Every-branch fan-out split (rolled back): student rows ${a.toFixed(0)} ms, parent rows ${(performance.now() - t1).toFixed(0)} ms.\n`);
      throw new Error("rollback");
    })
    .catch((e) => {
      if (e.message !== "rollback") throw e;
    });

  console.log("\n| Page or action | Rows | Median ms | Max ms |\n|---|---|---|---|");
  console.log(rows.join("\n"));
  console.log("\n### EXPLAIN (ANALYZE, BUFFERS)\n");
  console.log(explains.join("\n"));
  await sqlc.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
