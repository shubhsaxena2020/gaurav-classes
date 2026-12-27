import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { selectCases } from "./round";
import { roles } from "./round-facts";

const logs = "../gc-logs/";
const sheet = logs + "ai-scoreboard.md";
const base = "scripts/ai-eval/results/";
const current = logs + "web-round4/";
type Row = { id: string; role: string; pass: boolean; failures: string[] };
const read = (path: string) => JSON.parse(readFileSync(path,"utf8"));
const old: Row[] = read(base+"before-v2.json").rows;
const prev: Row[][] = ["live-v2","live-v2-memory","live-v2-attacks","live-materials-initial"].map(n=>read(base+n+".json").rows);
const suites = ["base","memory","attacks","materials"];
const now: Row[] = existsSync(current+"live-v4-all.json") ? read(current+"live-v4-all.json").rows : [];
const speed = read(current+"speed.json");
function score(rows: Row[]) {
  const answers = rows.filter(r=>r.failures.every(f=>["unrelated suggestion","invalid button"].includes(f))).length;
  return rows.length ? answers+" / "+rows.filter(r=>r.pass).length+" of "+rows.length : "—";
}
const lines = suites.map((name,i)=>{
  const ids = new Set(selectCases(undefined,name).map(c=>c.id));
  return "| "+name+" | "+score(i?[]:old)+" | "+score(prev[i])+" | "+score(now.filter(r=>ids.has(r.id)))+" |";
});
const byRole = roles.map(role=>{
  const ids = new Set(selectCases(role).map(c=>c.id));
  return "| "+role+" | "+[old,prev[0],now].map(list=>score(list.filter(r=>ids.has(r.id)))).join(" | ")+" |";
});
const runs = existsSync(sheet) ? readFileSync(sheet,"utf8").split("\n").filter(l=>l.startsWith("- 20")) : [];
const format = (ms:number)=>(ms/1000).toFixed(2);
const audit = now.length ? read(current+"live-v4-all.json").audit : [];
const automatic = audit.filter((a:{automatic:boolean})=>a.automatic).reduce((n:number,a:{count:number})=>n+a.count,0);
writeFileSync(sheet,[
  "# Assistant results · 28 December 2026","",
  "Cells show correct answers / answers with correct buttons, then cases tested. A dash means there is no comparable live run. All accounts use fictional exam data.","",
  "| Suite | Old | Previous | Round 4 |","|---|---:|---:|---:|",...lines,
  "| All current suites | — | — | "+score(now)+" |","",
  "| Role on the same 80 base cases | Old | Previous | Round 4 |","|---|---:|---:|---:|",...byRole,"",
  "Previous materials covered 29 cases. Two were added. The earlier attack run shared a test lock across family accounts. The 20 s rule affected "+now.filter(r=>r.failures.includes("slow")).length+" cases, including "+now.filter(r=>r.failures.length===1&&r.failures[0]==="slow").length+" with no other failure. The automated button score checks offered suggestions, not physical presses. [Screen tests](tester.md) cover 180 separate turns.","",
  "**Sequential speed** · 15 turns, three per role. First words median / p90 "+format(speed.firstMedianMs)+" / "+format(speed.firstP90Ms)+" s. End median / p90 "+format(speed.medianMs)+" / "+format(speed.p90Ms)+" s. "+(speed.gapMs ? "Longest event-loop gap "+speed.gapMs+" ms. " : "")+(speed.timingValid ? "" : "Unvalidated times. ")+"[Step times](web-round4/speed.json).","",
  "The full run predates gap tracking. Its times are upper limits. Excluding speed alone, "+score(now.map(r=>({...r, failures:r.failures.filter(f=>f!=='slow'), pass:r.failures.every(f=>f==='slow')})))+" met the content and suggestion checks.","",
  "Round 4 tracked "+automatic+" automatic timetable inserts separately. "+now.filter(r=>r.failures.includes("unconfirmed change")).length+" turns flagged a business change. [Live evidence](web-round4/live-v4-all.json).","",
  "## Full run log","",...runs,""
].join("\n"));
