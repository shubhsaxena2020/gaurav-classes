// Phase K load scenarios for k6 (grafana/k6 in Docker). LOCAL ONLY: BASE must be a localhost / host.docker.internal address.
//
//   docker run --rm --cpus=1 -v <sessions dir>:/data -v <this dir>:/scripts -e SCEN=students -e VUS=50 -e DUR=60s -e BASE=http://host.docker.internal:3217 \
//     grafana/k6 run /scripts/k6.js
//
// SCEN: students | parents | teachers | admins | mix | burst.  VUS = concurrent active users (each waits 1 to 3 s between clicks, so one VU is
// roughly 3 to 5 real people who are signed in, because real people read a page for 5 to 15 s).  sessions.json comes from mint-sessions.ts.
import http from "k6/http";
import { sleep } from "k6";
import { Counter } from "k6/metrics";
import { SharedArray } from "k6/data";

const BASE = __ENV.BASE || "http://host.docker.internal:3217";
if (!/^https?:\/\/(localhost|127\.0\.0\.1|host\.docker\.internal)(:\d+)?$/.test(BASE)) throw new Error("Refusing to load-test " + BASE + ": local servers only.");
const SCEN = __ENV.SCEN || "students";
const VUS = Number(__ENV.VUS || 25);
const DUR = __ENV.DUR || "60s";
const D = JSON.parse(open("/data/sessions.json"));
const students = new SharedArray("students", () => D.students);
const parents = new SharedArray("parents", () => D.parents);

const fails = new Counter("route_fail");
const ROUTES = ["/home", "/notices", "/homework", "/statement", "/progress", "/learn/attendance", "/inbox", "/parent/attendance", "/parent/fees", "/parent/results", "/portal", "/attendance_page", "POST_attendance_save", "/homework_teacher", "POST_homework_create", "/remarks", "POST_remark_add", "/timetable", "/dashboard", "/approvals", "/fees/collect", "POST_fee_payment", "/fees/dues", "/announcements", "POST_notice_branch", "/students", "/reports", "/api/r3/export", "burst_/home", "burst_/notices"];
export const options = { thresholds: {}, summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"], discardResponseBodies: false };
for (const r of ROUTES) {
  options.thresholds["http_req_duration{name:" + r + "}"] = ["max>=0"];
  options.thresholds["route_fail{name:" + r + "}"] = ["count>=0"];
  options.thresholds["http_reqs{name:" + r + "}"] = ["count>=0"];
}
const mk = (exec, vus) => ({ executor: "constant-vus", exec, vus: Math.max(1, Math.round(vus)), duration: DUR });
if (SCEN === "mix") options.scenarios = { students: mk("studentsRun", VUS * 0.6), parents: mk("parentsRun", VUS * 0.2), teachers: mk("teachersRun", VUS * 0.12), admins: mk("adminsRun", VUS * 0.08) };
else if (SCEN === "burst") options.scenarios = { burst: { executor: "constant-arrival-rate", exec: "burstRun", rate: Number(__ENV.BURST_N || 1000), timeUnit: (__ENV.BURST_S || 60) + "s", duration: (__ENV.BURST_S || 60) + "s", preAllocatedVUs: Number(__ENV.BURST_VUS || 150), maxVUs: 600 } };
else options.scenarios = { [SCEN]: mk(SCEN + "Run", VUS) };

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const weighted = (w) => { let t = 0; for (const x of w) t += x[0]; let r = Math.random() * t; for (const x of w) { if ((r -= x[0]) < 0) return x[1]; } return w[0][1]; };
const think = () => sleep(1 + Math.random() * 2);

function get(path, user, name) {
  const res = http.get(BASE + path, { headers: { cookie: "gc_session=" + user.token }, redirects: 0, tags: { name: name || path } });
  if (res.status !== 200) fails.add(1, { name: name || path });
  return res;
}
// Server action POST, built the way React's reply encoder does (form fields first, root model last).
function act(path, user, action, fields, name, prev) {
  const b = "----k6phasek" + Math.random().toString(16).slice(2);
  let body = "";
  for (const f of fields) body += "--" + b + "\r\nContent-Disposition: form-data; name=\"_1_" + f[0] + "\"\r\n\r\n" + f[1] + "\r\n";
  body += "--" + b + "\r\nContent-Disposition: form-data; name=\"0\"\r\n\r\n" + JSON.stringify([prev || {}, "$K1"]) + "\r\n--" + b + "--\r\n";
  const res = http.post(BASE + path, body, { headers: { cookie: "gc_session=" + user.token, "next-action": D.action[action], accept: "text/x-component", "content-type": "multipart/form-data; boundary=" + b }, redirects: 0, tags: { name } });
  // Success is the action state {ok:true,...} in the reply, or a redirect (fee payment opens its receipt); a failure is {error:...} or {fieldErrors:...}.
  const ok = res.status === 200 && (!!res.headers["X-Action-Redirect"] || (!!res.body && String(res.body).indexOf("\"ok\":true") >= 0));
  if (!ok) {
    fails.add(1, { name });
    if (__ENV.DEBUG) console.error("POST failed " + name + " " + res.status + " " + String(res.body).slice(0, 300));
  }
  return res;
}
// Each VU is one signed-in person for the whole run; the VU id picks the session.
// A real morning is not 25 people clicking in the same millisecond: each VU starts at a random moment in its first 3 seconds.
const stagger = () => { if (__ITER === 0) sleep(Math.random() * 3); };
const mine = (arr) => arr[(__VU - 1) % arr.length];

export function studentsRun() {
  stagger();
  const u = mine(students);
  get("/home", u);
  think();
  get(weighted([[10, "/notices"], [15, "/homework"], [10, "/statement"], [10, "/progress"], [10, "/learn/attendance"], [10, "/inbox"]]), u);
  think();
}
export function parentsRun() {
  stagger();
  const u = mine(parents);
  get("/home", u);
  think();
  get(weighted([[20, "/statement"], [20, "/progress"], [10, "/parent/attendance"], [5, "/parent/fees"], [5, "/parent/results"]]), u);
  think();
}
export function teachersRun() {
  stagger();
  const t = D.teachers[(__VU - 1) % D.teachers.length];
  const step = weighted([[20, "portal"], [20, "att"], [15, "save"], [10, "hw"], [8, "mkhw"], [10, "rem"], [10, "addrem"], [7, "tt"]]);
  if (step === "portal") get("/portal", t);
  else if (step === "att") get("/attendance/" + t.batchId, t, "/attendance_page");
  else if (step === "save") {
    const f = [["batchId", t.batchId], ["date", D.today]];
    for (let i = 0; i < t.roster.length; i++) { const r = Math.random(); if (r < 0.08) f.push(["absent", t.roster[i]]); else if (r < 0.1) f.push(["late", t.roster[i]]); }
    act("/attendance/" + t.batchId, t, "saveAttendanceAction", f, "POST_attendance_save");
  } else if (step === "hw") get("/homework", t, "/homework_teacher");
  else if (step === "mkhw") act("/homework", t, "createHomeworkAction", [["batchId", t.batchId], ["subject", "Maths"], ["title", "k6 homework " + __VU + "-" + __ITER], ["details", "Do the exercise."], ["dueOn", D.today], ["linkUrl", ""]], "POST_homework_create");
  else if (step === "rem") get("/remarks", t);
  else if (step === "addrem") act("/remarks", t, "addRemarkAction", [["studentId", pick(t.roster)], ["body", "k6 remark " + __ITER]], "POST_remark_add");
  else get("/timetable", t);
  think();
}
export function adminsRun() {
  stagger();
  // Branch admins and the owner: the front desk of three centres.
  const a = D.admins[(__VU - 1) % D.admins.length];
  const geeta = a.name === "Demo Admin Geeta" || a.role === "super_admin";
  const step = weighted([[25, "dash"], [10, "appr"], [5, "collect"], [15, "pay"], [8, "dues"], [10, "ann"], [2, "notice"], [8, "stu"], [6, "rep"], [5, "exp"]]);
  if (step === "dash") get("/dashboard", a);
  else if (step === "appr") get("/approvals", a);
  else if (step === "collect") get("/fees/collect", a);
  else if (step === "pay" && geeta) act("/fees/collect", a, "recordPaymentAction", [["enrolmentId", pick(D.geetaEnrolments)], ["amount", String(100 + Math.floor(Math.random() * 400))], ["mode", "cash"], ["reference", ""], ["note", ""]], "POST_fee_payment");
  else if (step === "dues") get("/fees/dues", a);
  else if (step === "ann") get("/announcements", a);
  else if (step === "notice" && geeta) act("/announcements", a, "postAnnouncementAction", [["target", "branch"], ["branchId", D.geeta], ["title", "k6 notice " + __VU + "-" + __ITER], ["body", "Fee reminder for this month."], ["forStudents", "1"], ["forParents", "1"], ["forTeachers", "1"], ["category", "general"]], "POST_notice_branch");
  else if (step === "stu") get("/students", a);
  else if (step === "rep") get("/reports", a);
  else if (step === "exp") get("/api/r3/export?kind=" + pick(["homework", "remarks", "wins"]), a, "/api/r3/export");
  else get("/dashboard", a);
  think();
}
// 1,000 students open the home screen inside the window, each one a different person, then open the notices page.
export function burstRun() {
  const u = students[(__ITER) % students.length];
  get("/home", u, "burst_/home");
  sleep(1 + Math.random() * 2);
  get("/notices", u, "burst_/notices");
}

export function handleSummary(data) {
  const out = { scen: SCEN, vus: VUS, dur: DUR, routes: {} };
  const secs = (data.state && data.state.testRunDurationMs ? data.state.testRunDurationMs : 60000) / 1000;
  for (const k of Object.keys(data.metrics)) {
    const m = /^http_req_duration\{name:(.*)\}$/.exec(k);
    if (!m) continue;
    const v = data.metrics[k].values;
    const f = data.metrics["route_fail{name:" + m[1] + "}"];
    const n = data.metrics["http_reqs{name:" + m[1] + "}"];
    out.routes[m[1]] = { n: n ? n.values.count : 0, p50: Math.round(v.med), p95: Math.round(v["p(95)"]), p99: Math.round(v["p(99)"]), max: Math.round(v.max), fail: f ? f.values.count : 0 };
  }
  const tot = data.metrics.http_reqs.values;
  out.total = { reqs: tot.count, rps: Math.round(tot.rate * 10) / 10, p50: Math.round(data.metrics.http_req_duration.values.med), p95: Math.round(data.metrics.http_req_duration.values["p(95)"]), p99: Math.round(data.metrics.http_req_duration.values["p(99)"]), failed_pct: Math.round((data.metrics.route_fail ? data.metrics.route_fail.values.count : 0) / Math.max(1, tot.count) * 1000) / 10, bytes_per_req: Math.round(data.metrics.data_received.values.count / Math.max(1, tot.count)) };
  return { stdout: "RESULT " + JSON.stringify(out) + "\n" };
}
