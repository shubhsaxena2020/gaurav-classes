import { writeFileSync, mkdirSync } from "node:fs";
import { toolByName } from "@/server/ai/agent/tools";
import "@/server/ai/agent/web-research";
import { sample } from "./round-facts";
import { prioritizeRunner } from "./timing.mjs";

prioritizeRunner();
const cases = [
  "UPSC Combined Medical Services 2024 Category I General final cut-off marks",
  "UPSC Indian Forest Service examination 2024 General final cut-off marks",
  "UPSC Combined Geo Scientist 2024 Geologist General final cut-off marks",
  "UPSC Central Armed Police Forces Assistant Commandants 2024 General final cut-off marks",
  "UPSC Combined Defence Services I 2026 exam date",
  "UPSC Engineering Services Preliminary 2026 exam date",
  "UPSC Indian Statistical Service 2025 vacancies in the original notification",
  "SSC Junior Engineer 2025 vacancies in the original notification",
  "Compare SSC CGL notifications 2026 and 2025, vacancies, application dates, correction window and fee",
  "Ten current affairs questions of this week for SSC",
];
async function main() {
  const {db,scopes} = await sample();
  const dir = "../gc-logs/web-round7/" + (process.argv[2] || "official");
  mkdirSync(dir,{recursive:true});
  const tool = toolByName("research")!;
  for (const i of process.argv.slice(3,8).map(Number)) {
    const question = cases[i-1];
    const steps:string[] = [];
    const args = {question,currentAffairs:i===10?"this_week":undefined, queries:i===9 ? [2026,2025].map(y=>"site:ssc.gov.in Combined Graduate Level examination "+y+" notice pdf") :
      i===10 ? undefined : [question+" site:"+(i===8?"ssc":"upsc")+".gov.in pdf"], depth:"standard"};
    const start = Date.now();
    const result = await tool.prepare({db,scope:scopes.teacher,ip:"127.0.0.1",now:new Date(),
      emit(e){if(e.type==="step")steps.push([e.step.status,e.step.label,e.step.detail].join(" "));}},tool.schema.parse(args));
    writeFileSync(dir+"/"+i+".json",JSON.stringify({args,steps,ms:Date.now()-start,result},null,2));
    console.log(i, Date.now()-start,steps.filter(s=>s.startsWith("done Reading")).length);
  }
}
void main();
