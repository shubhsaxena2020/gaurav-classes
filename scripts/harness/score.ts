import { existsSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const root = "../gc-logs/agent-harness/";
type RecordRow = {
  n:number; question:string; expected:(string|number)[]; calls:number; total:number; result:string;
  checks?:Record<string,boolean>; screen?:string; answer?:string; firstCard:number|null; firstText:number|null;
  docs?:{format:string; text:string}[]; statuses:number[]; tools:string[];
};

// Map the order of the labels to the values, including flat text extracted from a table.
function pair(text:string, left:RegExp, right:RegExp, a:number, b:number) {
  const tokens = [...text.matchAll(new RegExp("("+left.source+")|("+right.source+")|(?<!\\d)("+a+"|"+b+")(?!\\d)","gi"))]
    .map(m=>m[1]?"L":m[2]?"R":m[3]===String(a)?"a":"b").join("").replace(/(.)\1+/g,"$1");
  // Prefer labelled values and tables. Only reverse the reading order for value-first prose.
  if (/LbRa|RaLb|LRba|RLab/.test(tokens)) return false;
  return /LaRb|RbLa|aLbR|bRaL|LRab|RLba/.test(tokens);
}
const fees = (text:string,paid:number,balance:number) => pair(text,/\bpaid\b|received|collected/,/\bow(?:e|ed|es|ing)\b|outstanding|balance|remaining|left|still due/,paid,balance);
assert(fees("Total Paid Balance 36000 19375 16625",19375,16625));
assert(!fees("Total Paid Balance 36000 16625 19375",19375,16625));
assert(!fees("Paid 16625 and owes 19375",19375,16625));
assert(!pair("Missed 21 out of 2",/missed/,/out of/,2,21));
assert(!pair("Indigo 63 Amber 47",/amber/,/indigo/,63,47));
function verify(r:RecordRow) {
  const { screen } = r;
  if (!screen || !r.checks || r.result==="slow") return;
  const [paid,balance] = r.expected.filter((x): x is number=>typeof x==="number" && x>10000 && x<30000);
  if (r.n===8 || r.n===9) {
    const label = r.n===8 ? "paid|received" : "owes|balance|remaining";
    r.checks.requestedAmount = new RegExp("(?:"+label+")[^0-9]{0,50}"+r.expected[0]+"\\b","i").test(screen);
  }
  if ([16,25,28,32,35].includes(r.n)) {
    const texts = [16,32].includes(r.n) ? (r.docs??[]).map(d=>d.text) : [r.n===35 ? r.answer?.replaceAll(",","")??"" : screen];
    r.checks.feeLabels = !!paid && !!balance && texts.length>0 && texts.every(s=>fees(s,paid,balance));
  }
  if (r.n===37) r.checks.markLabels = [0,3].every(i=>{
    const [name,score,date] = r.expected.slice(i,i+3);
    const [year,month,day] = String(date).split("-");
    const mon = new Date(String(date)).toLocaleString("en-GB",{month:"short",timeZone:"UTC"});
    const when = "(?:"+date+"|"+day+"[ /.-]+(?:"+mon+"[a-z]*|"+month+")[ ,/.-]+"+year+")";
    return new RegExp(name+"[^0-9]{0,25}(?:"+when+"[^0-9]{0,20}\\b"+score+"\\b|\\b"+score+"\\b.{0,20}"+when+")","i").test(screen);
  });
  if (r.n===38) r.checks.attendanceLabels = pair(screen,/missed|absent|absences/,/out of|total|recorded lessons|held|classes counted/,Number(r.expected[0]),Number(r.expected[1]));
  if(r.n===35) r.checks.shorter = (r.answer?.length??0)<400 && !r.docs?.length;
  if (!Object.values(r.checks).every(Boolean)) r.result="wrong";
}

const median = (a:number[]) => (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
const lines = ["| Model | Jobs | Pass | Wrong | Slow | Error | Calls | Median s | p90 s | Slowest 10% mean s |",
  "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|"];
const jobs = ["| # | Task | A calls in R1 | Iceman | Luna |","|---|---|---:|---|---|"];
const models = ["iceman-contributor-free","gpt-6-luna"];
const data = models.map(model=>{
  const rows:RecordRow[]=[];
  for(let n=1;n<=40;n++){
    const file=root+"round2/"+model+"/"+n+".json";
    if (!existsSync(file)) break;
    const row:RecordRow=JSON.parse(readFileSync(file,"utf8"));
    verify(row);
    rows.push(row);
    if(row.result!=="pass") console.log(model,n,row.result,row.checks,row.tools);
  }
  for(const [label,from,to] of [["All",1,40],["Original",1,30],["Lookups",1,10],["Files",11,18],["Papers",19,24],["Multi",25,30],["New",31,40]] as const) {
    const sample=rows.slice(from-1,to);
    if(!sample.length) continue;
    const times=sample.map(s=>s.total/1000).sort((a,b)=>a-b);
    const tail=times.slice(-Math.ceil(times.length/10));
    const sum=(xs:number[])=>xs.reduce((a,b)=>a+b,0);
    lines.push("| "+[model,label,...["pass","wrong","slow","error"].map(k=>sample.filter(s=>s.result===k).length),
      sum(sample.map(s=>s.calls)),median(times).toFixed(1),times[Math.ceil(times.length*.9)-1].toFixed(1),(sum(tail)/tail.length).toFixed(1)].join(" | ")+" |");
  }
  console.log(model,rows.length,"non-200",rows.flatMap(r=>r.statuses.filter(c=>c!==200)));
  return rows;
});
for(let i=0;i<40;i++){
  const row=data[0][i]??data[1][i];
  if(!row) continue;
  const old=i<30?JSON.parse(readFileSync(root+(i+1)+"A.json","utf8")).calls:"—";
  jobs.push("| "+[i+1,row.question,old,...data.map(set=>{
    const r=set[i];
    return r?[r.result,r.calls,(r.total/1000).toFixed(1),r.firstCard===null?"—":(r.firstCard/1000).toFixed(1)].join(" / "):"—";
  })].join(" | ")+" |");
}
console.log(lines.join("\n"));
if(data.every(rows=>rows.length===40)) writeFileSync(root+"table-2.md",[...lines,"","Each cell gives result / provider calls / total seconds / first card seconds.","",...jobs,""].join("\n"));
