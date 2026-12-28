// Run against an isolated sample with copies checked by eight-notices.ts.
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { DB } from "@/db";
import { boards, storedPages, saveNotices } from "@/server/ai/agent/web-notices";
import { clearHistory, runTurn } from "@/server/ai/agent/loop";
import { agentConfigFromEnv, openAiChat } from "@/server/ai/agent/llm";
import { sample } from "./round-facts";
import { prioritizeRunner } from "./timing.mjs";
prioritizeRunner();
const root="../gc-logs/web-round8/";
const questions=[
  "On what dates was SSC CGL 2026 Tier I held?",
  "How many vacancies does the SSC CGL 2026 notice give?",
  "What was the IBPS PO mains General cut-off in the published score sheet?",
  "SSC CGL 2026 application fee kitni thi?",
  "IBPS PO mains OBC cut off with official source?",
  "SSC CGL 2026 Tier 1 ki actual exam dates batao.",
  "When was the last date to apply for SSC CGL 2026?",
  "What is the category-wise mains cut-off for IBPS PO?",
  "SSC CGL 2026 me kitni vacancies thi?",
  "When did the 2026 SSC Combined Graduate Level Tier-I examination end?"
];
async function main(){
  const {db,scopes}=await sample();
  const client=new PGlite(resolve(root+"notices-db"));
  try {
    const cache=drizzle(client) as unknown as DB;
    for(const board of boards){
      const pages=await storedPages(cache,board,()=>{});
      await saveNotices(db,board,pages.map(p=>({...p,storable:true})));
    }
  } finally {await client.close()}
  const scope=scopes.teacher, llm=openAiChat(agentConfigFromEnv()!);
  for(const arg of process.argv.slice(2,5)){
    const q=questions[Number(arg)];
    await clearHistory(db,scope.userId);
    const steps:{label:string;ms:number}[]=[],start=Date.now();
    const drafts:string[]=[];
    const answer=await runTurn({db,scope,llm:{...llm,chat:async(messages,options)=>{
      const result=await llm.chat(messages,options);
      if(result.content)drafts.push(result.content);
      return result;
    }},ip:"127.0.0.1",clientId:crypto.randomUUID(),signal:AbortSignal.timeout(60000)},q,
      e=>{if(e.type==="step"&&e.step.status==="running")steps.push({label:e.step.label,ms:Date.now()-start});})
      .catch(e=>({text:e?.name==="TimeoutError"?"Timeout":"Turn error",cards:[]}));
    const ms=Date.now()-start;
    writeFileSync(root+"speed-"+arg+".json",JSON.stringify({q,steps,ms,text:answer.text,cards:answer.cards,drafts},null,2));
    console.log(arg,ms,answer.text.length,answer.cards.length);
  }
}
void main();
