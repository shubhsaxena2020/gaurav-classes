// Runs Lighthouse (mobile, performance) three times against the student home of a deployed URL and prints the median.
// Usage: node scripts/lighthouse-student-home.mjs https://gaurav-classes.vercel.app   (run at BelowNormal priority)
// The home is behind sign-in, so it signs in once with Playwright and passes the session cookie as an extra header.
import { chromium } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const base = (process.argv[2] ?? "https://gaurav-classes.vercel.app").replace(/\/$/, "");
const runs = Number(process.argv[3] ?? 3);
const out = process.env.LH_OUT ?? "lighthouse-out";
const path = process.env.LH_PATH ?? "/home"; // default: the student home
const noAuth = process.env.LH_NOAUTH === "1"; // for comparing against a public page such as /login
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage();
page.setDefaultTimeout(90_000);
await page.goto(`${base}/login`, { timeout: 90_000 });
await page.getByLabel(/Mobile number or email|मोबाइल नंबर या ईमेल/).fill("9000000021");
await page.getByLabel(/Password|पासवर्ड/).fill("Demo@1234");
await page.getByRole("button", { name: /Sign in|साइन इन करें/ }).click();
await page.waitForURL(/\/(portal|home)/);
const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
const chromePath = chromium.executablePath();
await browser.close();
writeFileSync(`${out}/headers.json`, JSON.stringify({ Cookie: cookie }));

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const rows = [];
// One warm-up request so a cold serverless instance (which re-seeds its demo database) is not what gets measured.
for (let i = 0; i < 6; i++) await fetch(`${base}${path}`, { headers: { Cookie: cookie } }).then((r) => r.text()).catch(() => {});
for (let i = 1; i <= runs; i++) {
  const file = `${out}/run-${i}.json`;
  let r;
  // Lighthouse occasionally loses its trace (NO_NAVSTART); that run is simply repeated.
  for (let attempt = 1; attempt <= 6; attempt++) {
    if (attempt > 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000); // let the previous Chrome exit
  r = spawnSync(
    "npx",
    [
      "--yes",
      "lighthouse@13.6.0",
      `${base}${path}`,
      "--only-categories=performance",
      "--output=json",
      `--output-path=${file}`,
      ...(noAuth ? [] : [`--extra-headers=${out}/headers.json`]),
      "--quiet",
      `"--chrome-flags=--headless=new --no-sandbox"`,
    ],
    { env: { ...process.env, CHROME_PATH: chromePath }, stdio: "inherit", shell: true },
  );
    if (r.status === 0) break;
  }
  if (r.status !== 0) throw new Error(`lighthouse run ${i} failed`);
  const j = JSON.parse(readFileSync(file, "utf8"));
  const a = j.audits;
  const row = { run: i, score: Math.round(j.categories.performance.score * 100), fcp: a["first-contentful-paint"].displayValue, lcp: a["largest-contentful-paint"].displayValue, tbt: a["total-blocking-time"].displayValue, cls: a["cumulative-layout-shift"].displayValue, si: a["speed-index"].displayValue, finalUrl: j.finalDisplayedUrl };
  rows.push(row);
  console.log(JSON.stringify(row));
}
console.log(`MEDIAN performance score: ${median(rows.map((r) => r.score))} (runs: ${rows.map((r) => r.score).join(", ")})`);
