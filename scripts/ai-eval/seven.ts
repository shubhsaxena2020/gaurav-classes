// Run in bounded batches under the shared three-request limiter, with the exam seed only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { aiCalls } from "@/db/schema";
import { agentConfigFromEnv, openAiChat } from "@/server/ai/agent/llm";
import { clearHistory, runTurn } from "@/server/ai/agent/loop";
import { sample, type Persona } from "./round-facts";
import { measureGaps, prioritizeRunner } from "./timing.mjs";

prioritizeRunner();
const dir = "../gc-logs/web-round7/joined/";
const old = "../gc-logs/web-round6/";
type Job = { role:Persona; id:string; question:string; expected:unknown[] };
const prior: Job[] = JSON.parse(readFileSync(old+"key-questions.json","utf8"));
// Recalculate the moving attendance denominator if another lesson has been held since the browser run.
const seed = existsSync(dir+"../totals.json") ? dir+"../" : old;
const {me} = JSON.parse(readFileSync(seed+"totals.json","utf8"));
for (const j of prior) if(j.id==="student-09")j.expected=[me.rate];
const marked = readFileSync(old+"answers.md","utf8").split("\n");
const jobs = prior.filter(c=>marked.some(line=>line.startsWith("| ["+c.id+"]") && !line.includes("| right |")));
if (jobs.length!==23) throw Error("Check sixth-round marks");
function group(role:Persona, items:[string,...unknown[]][]) {
  items.forEach(([question,...expected],i)=>jobs.push({role,question,expected,id:role+"-new"+(i+1)}));
}
group("owner",[
  ["How many occupied seats between TGT English and Airforce Science?",33],
  ["Unpaid amount in NDA Foundation including future instalments?",134200],
  ["Attendance rate in SSC CHSL Evening in December so far?",81.2],
  ["How much has Bank Clerk Evening paid as a group in all?",108000],
  ["Which group is bigger, Railway NTPC or Airforce Science, and by how many?", "Airforce Science",3],
  ["Show the overdue rupees for UPSSSC PET alone.",11500],
]);
group("reception",[
  ["How many active learners in Bank Clerk Evening and how many of those owe money including future dues?",15,14],
  ["TGT English, what is the full unpaid balance including future amounts?",80000],
  ["What is overdue now for Bank PO Morning?",18000],
  ["Attendance rate for Airforce Science so far this month please.",89.6],
  ["How many enrolments are active in SSC CHSL Evening?",18],
  ["If Aditi Tiwari paid another 500 today what would remain? Just calculate, don't record anything.",6500],
]);
group("teacher",[
  ["What fraction of the Bank PO Morning syllabus has been marked complete? Give counts.",12,18],
  ["How many topics remain to cover in SSC CGL Morning?",8],
  ["Two printed pages per Railway NTPC learner. How many pages in all?",30],
  ["What did I ask the class to write in Percentages revision for SSC CGL Morning?", "two examples"],
  ["When is the clock assignment for SSC CGL Morning due?",30],
  ["How many absences has Aditi Tiwari had in December so far?",3],
]);
group("student",[
  ["Do I have enough paid in to cover half of my agreed fee yet? How much short?",1000],
  ["In my maths revision homework how many examples should I write?",2],
  ["What day is the timed ratio task due?",30],
  ["Which date was my earliest absence this month?",8],
  ["How many classes have I attended beyond twenty this month?",me.attended-20],
  ["How much unpaid fee would remain after a payment of 1200? Just figuring it out.",5800],
]);
group("parent",[
  ["Is my child's attendance above 85 percent this month? Give actual percent.",me.rate],
  ["Which was my child's most recent missed date in December?",24],
  ["If we split the remaining dues over four equal payments, what is each?",1750],
  ["How many examples did the teacher want for percentages revision?",2],
  ["What date did the percentages homework fall due?",26],
  ["What is the time target in the feedback to my child about ratios?", "five"],
]);
jobs.sort((a,b)=>a.id.split("-")[1].localeCompare(b.id.split("-")[1]));
async function main() {
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+"../key.json",JSON.stringify(jobs,null,2));
  const {db,scopes} = await sample();
  const llm = openAiChat(agentConfigFromEnv()!);
  const active = new Set<string>();
  const batch = jobs.filter(j=>!existsSync(dir+j.id+".json")).slice(0,8);
  async function worker() {
    for(let i=0;i<8;i++) {
      const index=batch.findIndex(j=>!active.has(j.role));
      if(index<0) return;
      const [{role,id,question}]=batch.splice(index,1);
      active.add(role);
      const scope=scopes[role];
      await clearHistory(db,scope.userId);
      await db.delete(aiCalls).where(eq(aiCalls.userId,scope.userId));
      const steps:string[]=[];
      const begin=Date.now(),end=measureGaps(),signal=AbortSignal.timeout(60000);
      const answer=await runTurn({db,scope,llm,signal,ip:"127.0.0.1",clientId:crypto.randomUUID()},question,
        e=>{if(e.type==="step"&&e.step.status==="running")steps.push(e.step.label);})
        .then(r=>({text:r.text,cards:r.cards})).catch(()=>({text:signal.aborted?"Timeout":"Turn error",cards:[]}));
      writeFileSync(dir+id+".json",JSON.stringify({question,...answer,steps,ms:Date.now()-begin,...end()},null,2));
      console.log(id, Date.now()-begin);
      active.delete(role);
    }
  }
  await Promise.all([worker(),worker()]);
}
void main();
