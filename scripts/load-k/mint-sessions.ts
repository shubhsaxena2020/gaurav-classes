/**
 * LOCAL-ONLY: mints real session cookies (a user_sessions row plus a signed gc_session JWT, exactly what the login action creates) for the load rehearsal,
 * and writes the data the k6 scenarios need (student ids per teacher's batch, enrolments with an open instalment, server action ids) to a JSON file.
 *
 *   SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55450/gc_scale AUTH_SECRET=<same as the server> npx tsx scripts/load-k/mint-sessions.ts <out.json> [students=1200] [parents=800] [teachers=40]
 *
 * Why not log in through the page: the login does a bcrypt compare (about 60 to 100 ms of CPU) per sign-in, which is a separate, one-per-person-per-day cost
 * and would make the sessions of 1,200 virtual users a measurement of bcrypt. Refuses any host except localhost.
 */
import { readFileSync, writeFileSync } from "node:fs";
import postgres from "postgres";
import { SignJWT } from "jose";
import { DEMO_IDS } from "../../src/db/seed";

const url = process.env.SCALE_PG_URL;
if (!url || !["localhost", "127.0.0.1", "::1"].includes(new URL(url).hostname)) throw new Error("SCALE_PG_URL must be a LOCAL Postgres.");
const authSecret = process.env.AUTH_SECRET;
if (!authSecret || authSecret.length < 32) throw new Error("Set AUTH_SECRET (>= 32 chars), the same value the server runs with.");
const [out, nS = "1200", nP = "800", nT = "40"] = process.argv.slice(2);
if (!out) throw new Error("Usage: mint-sessions.ts <out.json> [students] [parents] [teachers]");
const key = new TextEncoder().encode(authSecret);

async function main() {
  const sql = postgres(url!, { max: 2, prepare: false, onnotice: () => {} });
  const mint = async (rows: { id: string; session_version: number; role: string }[]) => {
    const ids = await sql`insert into user_sessions (user_id, ip, user_agent) select u, '127.0.0.1', 'k6 phase K' from unnest(${rows.map((r) => r.id)}::uuid[]) u returning id, user_id`;
    const sid = new Map(ids.map((r) => [r.user_id as string, r.id as string]));
    return Promise.all(rows.map(async (r) => ({ userId: r.id, token: await new SignJWT({ role: r.role, v: r.session_version, sid: sid.get(r.id) }).setProtectedHeader({ alg: "HS256" }).setSubject(r.id).setIssuedAt().setExpirationTime("12h").sign(key) })));
  };
  const students = await sql`
    select u.id, u.session_version, u.role, s.id as student_id from users u join students s on s.user_id = u.id
    where u.role = 'student' and exists (select 1 from enrolments e where e.student_id = s.id and e.status = 'active') order by md5(u.id::text) limit ${Number(nS)}`;
  const sTok = await mint(students as never);
  const parents = await sql`
    select u.id, u.session_version, u.role, (select pl.student_id from parent_links pl where pl.parent_user_id = u.id order by pl.student_id limit 1) as student_id from users u
    where u.role = 'parent' and exists (select 1 from parent_links pl join enrolments e on e.student_id = pl.student_id and e.status = 'active' where pl.parent_user_id = u.id) order by md5(u.id::text) limit ${Number(nP)}`;
  const pTok = await mint(parents as never);
  const teachers = await sql`
    select u.id, u.session_version, u.role, (select bt.batch_id from batch_teachers bt join batches b on b.id = bt.batch_id where bt.teacher_id = u.id and b.name like 'Scale Batch%' order by bt.batch_id limit 1) as batch_id
    from users u where u.role = 'teacher' and u.name like 'Scale Teacher%' order by u.id`;
  const tUse = teachers.filter((t) => t.batch_id).slice(0, Number(nT));
  const tTok = await mint(tUse as never);
  const tOut = [];
  for (const [i, t] of tUse.entries()) {
    const roster = await sql`select e.student_id from enrolments e where e.batch_id = ${t.batch_id} and e.status = 'active' order by e.student_id limit 80`;
    const stud = await sql`select e.student_id from enrolments e where e.batch_id = ${t.batch_id} and e.status = 'active' order by e.student_id limit 1`;
    tOut.push({ ...tTok[i], batchId: t.batch_id, roster: roster.map((r) => r.student_id), someStudent: stud[0]?.student_id });
  }
  const staff = await sql`select id, session_version, role, name from users where id in (${DEMO_IDS.owner}, ${DEMO_IDS.adminGeeta}, ${DEMO_IDS.adminKalyanpur})`;
  const stTok = await mint(staff as never);
  const admins = stTok.map((t, i) => ({ ...t, name: staff[i].name, role: staff[i].role }));
  // Enrolments with an open instalment in the admin's branch, for the fee desk.
  const geetaFee = await sql`
    select e.id from enrolments e join students s on s.id = e.student_id join fee_instalments i on i.enrolment_id = e.id
    where s.branch_id = ${DEMO_IDS.geeta} and e.status = 'active' group by e.id order by md5(e.id::text) limit 400`;
  const geetaBatches = await sql`select id from batches where branch_id = ${DEMO_IDS.geeta} and name like 'Scale Batch%' order by id limit 20`;
  const manifest = JSON.parse(readFileSync(".next/server/server-reference-manifest.json", "utf8")).node as Record<string, { exportedName?: string }>;
  const action: Record<string, string> = {};
  for (const [id, v] of Object.entries(manifest)) if (v.exportedName) action[v.exportedName] = id;
  writeFileSync(out, JSON.stringify({ students: sTok.map((t, i) => ({ ...t, studentId: students[i].student_id })), parents: pTok.map((t, i) => ({ ...t, studentId: parents[i].student_id })), teachers: tOut, admins, geetaEnrolments: geetaFee.map((r) => r.id), geetaBatches: geetaBatches.map((r) => r.id), action, geeta: DEMO_IDS.geeta, today: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10) }));
  console.log({ students: sTok.length, parents: pTok.length, teachers: tOut.length, admins: admins.length, enrolments: geetaFee.length });
  await sql.end();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
