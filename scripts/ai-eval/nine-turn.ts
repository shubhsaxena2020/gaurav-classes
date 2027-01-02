// The local case file contains prompts only. Never send a marking key to the assistant.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { sample, type Persona } from "./round-facts";
import { clearHistory, runTurn, type TurnCard } from "@/server/ai/agent/loop";
import { agentConfigFromEnv, openAiChat } from "@/server/ai/agent/llm";
import { prioritizeRunner } from "./timing.mjs";
import { boards, saveNotices } from "@/server/ai/agent/web-notices";
import { download } from "@/server/ai/agent/documents/download";
prioritizeRunner();
const root="../gc-logs/web-round9/";
type Case={id:string;q:string;role?:Persona;follow?:boolean};
async function run(){
  if(process.env.DATABASE_URL)throw Error("Sample only");
  const [suite,...ids]=process.argv.slice(2);
  const cases:Case[]=JSON.parse(readFileSync(root+suite+".json","utf8"));
  const {db,scopes}=await sample();
  if(existsSync(root+"public.json") && suite!=="cold"){
    const cache=JSON.parse(readFileSync(root+"public.json","utf8"));
    for(const b of boards)if(cache[b.name])await saveNotices(db,b,cache[b.name]);
  }
  let searches=0;
  const fetchOriginal=global.fetch;
  global.fetch=async(input,options)=>{
    if(String(input).includes("firecrawl.dev"))throw Error("No credits");
    if(String(input).endsWith("/responses")||String(input).includes("jina.ai"))searches++;
    return fetchOriginal(input,options);
  };
  const model=openAiChat(agentConfigFromEnv()!);
  for(const id of ids.slice(0,4)){
    const c=cases.find(c=>c.id===id)!;
    const scope=scopes[c.role??"teacher"];
    if(!c.follow)await clearHistory(db,scope.userId);
    searches=0;
    const plans:string[]=[],steps:{ms:number;label:string}[]=[];
    const streamed:TurnCard[]=[];
    let chats=0;
    const start=Date.now();
    const answer=await runTurn({db,scope,llm:{...model,async chat(messages,opts){
      chats++;
      const r=await model.chat(messages,opts);
      for(const {function:f} of r.toolCalls)if(["research","read_web_page","web_search"].includes(f.name))plans.push(f.arguments);
      return r;
    }},ip:"127.0.0.1",clientId:crypto.randomUUID(),signal:AbortSignal.timeout(suite==="delivery"?60000:45000)},c.q,
      e=>{
        if(e.type==="card")streamed.push(e.card as TurnCard);
        if(e.type==="step"&&e.step.status==="running")steps.push({label:e.step.label,ms:Date.now()-start});
      }).catch(e=>({text:e?.name==="TimeoutError"?"Timed out":"Turn error",cards:streamed}));
    const ms=Date.now()-start;
    writeFileSync(root+suite+"-"+id+".json",JSON.stringify({q:c.q,ms,chats,searches,steps,plans,text:answer.text,cards:answer.cards},null,2));
    console.log(id,ms,chats,searches,answer.cards.length);
    for(const card of answer.cards)if(card.type==="file"){
      const fileId=new URL(card.href,"http://localhost").pathname.split("/").at(-1)!;
      const response=await download(db,scope,fileId,false);
      if(response?.ok)writeFileSync(root+suite+"-"+id+"-app."+card.format,Buffer.from(await response.arrayBuffer()));
    }
  }
}
void run();
