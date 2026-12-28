import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { clearHistory, runTurn } from "@/server/ai/agent/loop";
import { agentConfigFromEnv, openAiChat } from "@/server/ai/agent/llm";
import { parseAttachment, saveAttachment } from "@/server/ai/agent/files";
import { readPictures } from "@/server/ai/agent/attachment-vision";
import { toolByName } from "@/server/ai/agent/tools";
import type { AgentEvent } from "@/server/ai/agent/events";
import { changes, sample } from "./round-facts";
import { prioritizeRunner, measureGaps } from "./timing.mjs";

prioritizeRunner();
const dir = "../gc-logs/web-round5/photos/";
const expected: Record<string,string[]> = JSON.parse(readFileSync(dir+"expected.json","utf8"));
const input = (id:string) => new File([new Uint8Array(readFileSync(dir+id+".png"))],id+".png",{type:"image/png"});
const jobs = { paper:"Make a test from this page", marks:"Enter these marks", blurred:"Solve the maths question in this picture" };

async function main() {
  const {db,scopes} = await sample();
  const llm = openAiChat(agentConfigFromEnv()!);
  const ctx = {db,scope:scopes.teacher,ip:"127.0.0.1",now:new Date(),llm};
  const direct = process.argv.includes("direct");
  if (!direct && !process.argv.includes("jobs")) for(const [id,lines] of Object.entries(expected)){
    if(existsSync(dir+id+".json"))continue;
    const page=await parseAttachment(input(id));
    const finish=measureGaps();
    let error="";
    try { await readPictures(ctx,page,page.parts!); } catch { error="Transcription failed"; }
    const text=page.parts!.map(p=>p.text).join("\n");
    writeFileSync(dir+id+".json", JSON.stringify({lines,text,error,...finish()},null,2));
    console.log(id,text.slice(0,65));
  }
  if(!direct && !process.argv.includes("jobs"))return;
  for(const [id,question] of Object.entries(jobs)){
    const scope = id==="blurred" ? scopes.student : scopes.teacher;
    await clearHistory(db,scope.userId);
    const attachments=[(await saveAttachment(db,scope,input(id))).id];
    const counts = async () => (await db.execute(sql`select
      (select count(*)::int from tests) tests, (select count(*)::int from test_questions) questions,
      (select count(*)::int from attempts) attempts, (select count(*)::int from offline_marks) marks`) as unknown as {
        rows: Record<string, number>[];
      }).rows[0];
    const before=await counts(), initial=await changes(db);
    const finish=measureGaps();
    const steps:string[]=[];
    const events:AgentEvent[]=[];
    const result=direct ? await toolByName("read_attachment")!.prepare({...ctx,scope,attachments,userText:question,
      signal:AbortSignal.timeout(65000),emit:e=>events.push(e)},{
        purpose:id==="paper"?"preview_test":id==="marks"?"preview_marks":"solve",
      }).then(prep=>({
        text:prep.kind==="answer"?JSON.stringify(prep.model):prep.kind,
        cards:[...events.flatMap(e=>e.type==="card"?[e.card]:[]),...(prep.kind==="answer"&&prep.card?[prep.card]:[])],
      })) : await runTurn({...ctx,scope,attachments,signal:AbortSignal.timeout(110000),clientId:crypto.randomUUID()},question,
      e=>{if(e.type==="step"&&e.step.status==="running")steps.push(e.step.label)})
      .catch(()=>({text:"Turn failed",cards:[]}));
    const row={question,before,after:await counts(),changed:initial!==await changes(db),text:result.text,cards:result.cards,steps,...finish()};
    writeFileSync(dir+id+(direct?"-tool":"-job")+".json",JSON.stringify(row,null,2));
    console.log(id,row.text.slice(0,110),row.steps,row.before,row.after);
  }
}
void main();
