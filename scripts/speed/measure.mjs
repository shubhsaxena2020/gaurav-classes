import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const [output, offset="0", length="5", mode="bench"] = process.argv.slice(2);
const dir = "test-results/speed";
const {url,tokens,routes,size} = JSON.parse(readFileSync(dir+"/local.json"));
assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
mkdirSync(output,{recursive:true});
const median = values => values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
for (const {key,role,path} of routes.slice(+offset,+offset + Number(length))) {
  const report = {key,role,path,size,samples:[],summary:{}};
  const visit = async delay => {
    const id = randomUUID();
    const r = await fetch(url+path,{headers:{cookie:"gc_session="+tokens[role],"accept-encoding":"identity",
      "x-speed-id":id,"x-delay":String(delay)},redirect:"manual",signal:AbortSignal.timeout(30000)});
    const html = await r.text();
    assert.equal(r.status,200,key+" "+r.status+" "+r.headers.get("location"));
    const errors = [...html.matchAll(/data-dgst="([^"]+)"/g)].map(m=>m[1]).filter(d=>d!=="BAILOUT_TO_CLIENT_SIDE_RENDERING");
    assert(!html.includes("NEXT_REDIRECT") && !html.includes('self.__next_error__') && !errors.length,key+" render failure "+errors);
    // The server writes after finish, so the last HTTP chunk may arrive first.
    const file = dir+"/"+id+".json";
    let metrics;
    for (let i=0;i<100;i++) {
      try { metrics = JSON.parse(readFileSync(file)); break; }
      catch { await wait(10); }
    }
    assert(metrics?.done,key+" missing trace");
    unlinkSync(file);
    const {calls,rows,ms} = metrics;
    assert(calls.length>0,key+" uninstrumented");
    return {trips:calls.length,rows,ms,bytes:Buffer.byteLength(html),calls};
  };
  const warm = await visit(0);
  report.trace = warm.calls;
  for (const delay of mode==="bench" ? [0,2,30] : [0]) {
    const runs=[];
    for(let i=0;i<(mode==="bench"?7:1);i++){
      const {calls,...sample}=await visit(delay);
      if (!i && !delay) report.trace=calls;
      runs.push(sample);
    }
    report.samples.push({delay,runs});
    report.summary[delay]=Object.fromEntries(["trips","rows","ms","bytes"].map(k=>[k,median(runs.map(r=>r[k]))]));
  }
  writeFileSync(output+"/"+key+".json",JSON.stringify(report,null,2));
  console.log(key, JSON.stringify(report.summary));
}
