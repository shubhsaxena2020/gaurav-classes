/**
 * LOCAL-ONLY: downloads big CSV exports from a locally running production server and records the server process's memory around them.
 *   1. Start the server against a LOCAL scale database:   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55439/gc_scale npx next start -p 3298
 *   2. SERVER_PID=<pid of that node process> node scripts/measure-export-http.mjs
 * It signs in as the demo owner, streams each export to nowhere while sampling the server's working set every 150 ms, and prints before / peak / after.
 * Refuses a non-local base URL. Windows only (reads the working set through PowerShell).
 */
import { chromium } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const base = process.env.BASE ?? "http://localhost:3298";
const pid = Number(process.env.SERVER_PID);
if (!["localhost", "127.0.0.1"].includes(new URL(base).hostname)) throw new Error("Local servers only.");
if (!pid) throw new Error("Set SERVER_PID to the server's node process id.");
const run = promisify(execFile);
const rss = async () => Number((await run("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).WorkingSet64`])).stdout.trim());
const mb = (b) => (b / 1048576).toFixed(0);

const browser = await chromium.launch();
const ctx = await browser.newContext({ baseURL: base });
const page = await ctx.newPage();
await page.goto("/login");
await page.getByLabel("Mobile number or email").fill("9000000001");
await page.getByLabel("Password").fill("Demo@1234");
await page.getByRole("button", { name: "Sign in" }).click();
await page.waitForURL((u) => !u.pathname.startsWith("/login"));
const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
await browser.close();

const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const yearAgo = new Date(Date.now() + 5.5 * 3600_000 - 364 * 86400_000).toISOString().slice(0, 10);
const REPEAT = Number(process.env.REPEAT ?? 0);
const jobs = REPEAT ? Array.from({ length: REPEAT }, (_, i) => [`Test results, whole year, #${i + 1}`, `/reports/export?kind=tests&from=${yearAgo}&to=${today}`]) : [
  ["Test results, 20 days (6k rows)", `/reports/export?kind=tests&from=${new Date(Date.now() - 19 * 86400_000).toISOString().slice(0, 10)}&to=${today}`],
  ["Test results, whole year, 1st (57k rows)", `/reports/export?kind=tests&from=${yearAgo}&to=${today}`],
  ["Test results, whole year, 2nd", `/reports/export?kind=tests&from=${yearAgo}&to=${today}`],
  ["Test results, whole year, 3rd", `/reports/export?kind=tests&from=${yearAgo}&to=${today}`],
  ["Dues, everyone", "/reports/export?kind=dues"],
];
console.log("| Download | HTTP | Rows | MB sent | ms | Server RSS before MB | peak MB | after MB |\n|---|---|---|---|---|---|---|---|");
for (const [label, path] of jobs) {
  const before = await rss();
  let peak = before;
  let stop = false;
  const sampler = (async () => {
    while (!stop) {
      peak = Math.max(peak, await rss());
      await new Promise((r) => setTimeout(r, 150));
    }
  })();
  const t = performance.now();
  const res = await fetch(base + path, { headers: { cookie } });
  let bytes = 0;
  let lines = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    for (const b of value) if (b === 10) lines++;
  }
  const ms = performance.now() - t;
  stop = true;
  await sampler;
  await new Promise((r) => setTimeout(r, 500));
  const after = await rss();
  console.log(`| ${label} | ${res.status} | ${Math.max(0, lines - 1).toLocaleString("en-IN")} | ${(bytes / 1048576).toFixed(1)} | ${ms.toFixed(0)} | ${mb(before)} | ${mb(peak)} | ${mb(after)} |`);
}
