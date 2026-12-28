// Probe the regular provider cascade without logging requests, response bodies or credentials.
import {appendFileSync} from "node:fs";
import {search} from "@/server/ai/agent/web-search";
const topics=["SSC CGL exam dates official result Tier I","SSC CGL current vacancies official notice pdf",
  "IBPS PO Main cut off General official","RRB NTPC graduate exam schedule","UP Police constable latest recruitment"];
const dir="../gc-logs/web-round8/";
async function main(){
 const original=global.fetch;
 const calls:{service:string;ms:number;outcome:string}[]=[];
 global.fetch=async (input,init)=>{
   const address=String(input),service=address.endsWith("/responses")?"gateway":address.includes("jina.ai")?"Jina":"Firecrawl";
   const at=Date.now();
   try{
     const r=await original(input,init);
     calls.push({service,ms:Date.now()-at,outcome:"HTTP "+r.status});
     return r;
   }catch(e){
     calls.push({service,ms:Date.now()-at,outcome:init?.signal?.aborted?"deadline":(e as {cause?:{code?:string}}).cause?.code??"network"});
     throw e;
   }
 };
 try{
   const start=Number(process.argv[2]??0);
   for(let i=start;i<Math.min(20,start+5);i++){
     calls.length=0;
     const at=Date.now(),question=topics[i%topics.length];
     const hits=await search(question,AbortSignal.timeout(9500)).catch(()=>null);
     appendFileSync(dir+"search.jsonl",JSON.stringify({i,question,ms:Date.now()-at,hits:hits?.length??null,calls})+"\n");
   }
 }finally{global.fetch=original}
}
void main();
