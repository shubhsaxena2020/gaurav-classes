import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { chatThread } from "@/server/ai/agent/chat-thread";
import { runTurn } from "@/server/ai/agent/loop";
import { openAiChat } from "@/server/ai/agent/llm";
import { goBase, goHeaders } from "@/server/ai/agent/harness/go";
import { fixture } from "./cases";
import { grade } from "./grade";

async function main() {
  const model = process.argv[2];
  if (!["gpt-6-luna","iceman-contributor-free"].includes(model)) throw Error("Choose the requested Go model.");
  const out = "../gc-logs/agent-harness/round2/"+model+"/";
  mkdirSync(out,{recursive:true});
  delete process.env.AI_HARNESS;
  process.loadEnvFile("../gc-refs/secrets/opencode-go.env");
  const apiKey = process.env.OPENCODE_GO_KEY;
  if (!apiKey) throw Error("Missing Go key");
  const f = await fixture(2);
  const reportThread = randomUUID();
  if (f.tasks.length!==40) throw Error("Incomplete fixture");
  for (const [i,t] of f.tasks.entries()) {
    const n = i+1, path = out+n+".json";
    if (existsSync(path)) continue;
    if (n===35 && !existsSync(out+"32.json")) throw Error("Missing preceding report");
    const thread = [32,35].includes(n) ? reportThread : randomUUID();
    const scope = await f.scope(t.role);
    const statuses:number[] = [], tools:string[] = [], events:string[] = [];
    let firstCard:number|null = null, firstText:number|null = null;
    const start = Date.now(), elapsed = () => Date.now()-start;
    const signal = AbortSignal.timeout(55000);
    const llm = openAiChat({ baseUrl:goBase,apiKey,model, extraHeaders:goHeaders(thread) },async(url,init)=>{
      if (String(url)!==goBase+"/chat/completions" || JSON.parse(String(init?.body)).model!==model) throw Error("Unexpected route");
      const at = statuses.push(0)-1;
      const res = await fetch(url,init);
      statuses[at] = res.status;
      return res;
    },true);
    llm.name = "opencode-go";
    let result = "error", total = 0, evidence:object = {};
    try {
      const r = await chatThread.run(thread,()=>runTurn({db:f.db,scope,ip:"",llm,signal,
        onToolResult(name,error){tools.push(name+(error?" — "+error.slice(0,160):""));},
      },t.question,e=>{
        if(e.type==="card") { firstCard ??= elapsed(); events.push("card"); }
        if(e.type==="text" && e.text.trim()) { firstText ??= elapsed(); if(events.at(-1)!=="text") events.push("text"); }
      }));
      total = elapsed();
      const check = await grade(f,n,r);
      result = total>=55000 || signal.aborted && total>=54990 ? "slow" : r.offline ? "error" : check.pass ? "pass" : "wrong";
      evidence = { answer:r.text, outcome:r.outcome, ...check };
    } catch {
      total ||= elapsed();
      if(signal.aborted) result = "slow";
    }
    const row = { n, question:t.question, expected:t.expected, result, total, calls:statuses.length, firstCard, firstText, events, statuses, tools, ...evidence };
    writeFileSync(path,JSON.stringify(row,null,2),{flag:"wx"});
    console.log(n,result,total,statuses,tools.map(s=>s.split(" — ")[0]));
    if(statuses.some(code=>[401,402,403,429].includes(code))) break;
  }
}
main().catch(()=>{ console.error("Round 2 stopped before completion."); process.exitCode=1; });
