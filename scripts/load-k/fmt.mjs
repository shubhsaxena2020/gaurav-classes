// Prints a k6 RESULT line (from run.sh) as a compact table: route, requests, p50, p95, p99, max, failed.
import fs from "node:fs";
const line = fs.readFileSync(process.argv[2], "utf8").split("\n").find((l) => l.includes("RESULT"));
if (!line) { console.log("no RESULT line"); process.exit(0); }
const r = JSON.parse(line.slice(line.indexOf("{")));
const t = r.total;
console.log(`${r.scen} vus=${r.vus} dur=${r.dur}: ${t.reqs} reqs, ${t.rps} rps, p50 ${t.p50} p95 ${t.p95} p99 ${t.p99} ms, failed ${t.failed_pct}%, ${(t.bytes_per_req / 1024).toFixed(0)} KB/req`);
for (const [k, v] of Object.entries(r.routes).filter(([, v]) => v.n > 0).sort((a, b) => b[1].n - a[1].n)) console.log(`  ${k.padEnd(24)} n=${String(v.n).padStart(5)} p50=${String(v.p50).padStart(5)} p95=${String(v.p95).padStart(5)} p99=${String(v.p99).padStart(5)} max=${String(v.max).padStart(5)} fail=${v.fail}`);
