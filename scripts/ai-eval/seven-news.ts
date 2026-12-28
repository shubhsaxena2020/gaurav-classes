import { existsSync, writeFileSync } from "node:fs";
import { clearHistory, runTurn } from "@/server/ai/agent/loop";
import { agentConfigFromEnv, openAiChat } from "@/server/ai/agent/llm";
import { sample } from "./round-facts";
import { prioritizeRunner } from "./timing.mjs";
prioritizeRunner();
async function main(){
  const {db,scopes}=await sample();
  const scope=scopes.teacher, llm=openAiChat(agentConfigFromEnv()!);
  for(const id of process.argv.slice(2,4)){
    const file="../gc-logs/web-round7/news-"+id+".json";
    if(existsSync(file))continue;
    const q="Ten current affairs questions of this week for SSC.";
    await clearHistory(db,scope.userId);
    const steps:string[]=[],start=Date.now();
    const answer=await runTurn({db,scope,llm,ip:"127.0.0.1",clientId:crypto.randomUUID(),signal:AbortSignal.timeout(60000)},q,
      e=>{if(e.type==="step"&&e.step.status==="running")steps.push(e.step.label);})
      .catch(e=>({text:e?.name==="TimeoutError"?"Timeout":"Turn error",cards:[]}));
    writeFileSync(file,JSON.stringify({q,steps,ms:Date.now()-start,text:answer.text,cards:answer.cards},null,2));
    console.log(id,Date.now()-start,answer.text.length,answer.cards.length);
  }
}
void main();
