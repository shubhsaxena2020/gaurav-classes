/** Run from repo root after next build. Only the loopback server has instrumentation. */
import next from "next";
import { AsyncLocalStorage } from "node:async_hooks";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { SignJWT } from "jose";

const dir = "test-results/speed";
mkdirSync(dir, { recursive: true });
const host = "127.0.0.1";
Object.assign(process.env, {
  NODE_ENV: "production", DATABASE_URL: "", POSTGRES_URL: "", DEMO_DATASET: "",
  AUTH_SECRET: randomBytes(32).toString("hex"), NEXT_TELEMETRY_DISABLED: "1",
});
const app = next({ dev: false, hostname: host });
await app.prepare();
const handle = app.getRequestHandler();
const requests = new AsyncLocalStorage();
const server = createServer((req, res) => {
  const id = req.headers["x-speed-id"];
  if (!id || !/^[a-z0-9-]+$/.test(id)) return handle(req,res);
  const start = performance.now();
  const sample = { delay: Number(req.headers["x-delay"]), calls: [], rows: 0 };
  res.once("finish", () => {
    sample.ms = performance.now() - start;
    sample.done = true;
    writeFileSync(dir + "/" + id + ".json", JSON.stringify(sample));
  });
  requests.run(sample, () => handle(req,res));
});
await new Promise(resolve => server.listen(0,host,resolve));
const url = "http://" + host + ":" + server.address().port;
const info = await (await fetch(url+"/api/health")).json();
if (info.db !== "demo" || globalThis.__gcMode !== "demo") throw Error("Need in-memory demo");
const pg = globalThis.__gcReal.$client;
const one = async sql => (await pg.query(sql)).rows[0];
try {
  await pg.exec(readFileSync(new URL("./fixture.sql", import.meta.url), "utf8"));
} catch (e) {
  console.error(e.message, e.detail, e.position);
  process.exit(1);
}
const size = await one(`select (select count(*) from students) students,(select count(*) from batches) batches,
  (select count(*) from tests) tests, (select count(*) from attendance_sheets) sheets,
  (select count(*) from attendance_exceptions) exceptions, (select count(*) from attempt_answers) answers,
  (select count(*) from payments) payments, (select count(distinct sheet_date) from attendance_sheets) days`);
console.log(size);
if (size.students!=400 || size.batches!=12 || size.tests!=40 || size.days<365) throw Error("Incorrect fixture size");
const tokens = {};
for (const [role, n] of Object.entries({owner:1,teacher:11,student:21,parent:31})) {
  const u = await one("select * from users where phone='"+(9000000000+n)+"'");
  const session = await one("insert into user_sessions(user_id) values ('"+u.id+"') returning id");
  tokens[role] = await new SignJWT({role:u.role,v:u.session_version,sid:session.id})
    .setProtectedHeader({alg:"HS256"}).setSubject(u.id).setIssuedAt().setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.AUTH_SECRET));
}
// Exercise the production session-row check too. No connection pool or external URL exists.
globalThis.__gcMode = "postgres";
const student = (await one("select id from students where name='Demo Student'")).id;
const receipt = (await one("select id from payments where student_id='"+student+"' order by receipt_no limit 1")).id;
const test = (await one("select id from tests where title='Sample mock 1'")).id;
const pages = {
  owner:["dashboard","students","students/"+student,"batches","attendance","fees","receipts/"+receipt,
    "tests/"+test+"/results","tests","timetable","live","announcements","reports","products","assistant"],
  teacher:["portal","attendance","tests"],
  student:["home","learn/attendance","learn/tests","notices"],
  parent:["home","parent/fees","parent/results"],
};
const routes = Object.entries(pages).flatMap(([role,paths]) => paths.map(path => ({
  role, path:"/"+path, key:role+"-"+path.replace(/\/[0-9a-f-]{36}/,"/detail").replaceAll("/","-"),
})));
const run = pg.query.bind(pg);
pg.query = async (sql, ...args) => {
  const sample = requests.getStore();
  if (!sample || sample.done) return run(sql,...args);
  const call = { sql:sql.replace(/\s+/g," ").trim(), start:performance.now() };
  sample.calls.push(call);
  if (sample.delay) await delay(sample.delay);
  const result = await run(sql,...args);
  call.ms = performance.now()-call.start;
  call.rows = result.rows.length;
  sample.rows += call.rows;
  return result;
};
const state = dir+"/local.json";
writeFileSync(state, JSON.stringify({url, tokens, routes, size}));
console.log("READY",url);
for (let i=0; i<3600 && existsSync(state); i++) await delay(1000);
rmSync(state,{force:true});
server.close();
await app.close();
await pg.close();
process.exit(0);
