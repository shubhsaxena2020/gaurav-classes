// Audit the setter before rejection so that acceptance filtering cannot hide errors.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { branchId } from "@/db/exam-config";
import { callModel } from "@/server/ai/agent/call";
import { rosterNames } from "@/server/ai/boundary";
import { buildGeneratePrompt, buildSolvePrompt } from "@/server/ai/testgen/generate";
import { parseJsonArray, parseSolver, reviewFlags, validateGenerated, type GeneratedQuestion } from "@/server/ai/testgen/checks";
import { sample } from "./round-facts";
import { prioritizeRunner } from "./timing.mjs";

prioritizeRunner();
const topics = {
  Maths:["percentages","profit and loss","average speed","time and work"],
  Reasoning:["letter coding","directions","family relations","syllogisms"],
  English:["subject verb agreement","prepositions","synonyms in context","active and passive voice"],
  Physics:["motion","electrical circuits","light","heat"],
  Geography:["Indian rivers","Indian states","Indian national parks","Indian mountain ranges"],
};
const improve=process.argv.includes("--improve");
const dir="../gc-logs/web-round7/"+(improve?"improved":"quality")+"/";
// Paste into the existing create_paper instructions field to reproduce the second pass.
const englishReview="Use formal standard written English. Supply enough context to fix meaning, timing and register. Substitute each distractor into the entire sentence. Replace it if a second reading, idiom, variant or tense would make it valid. For prepositions, use fixed expressions with a single accepted completion. Hard items must require at least two independent decisions. Vary option positions.";
const mathsReview="Choose an exact solution first and construct the inputs backwards. Solve again from only the final stem using fractions. Check total distance divided by total elapsed time, including stops, or add work rates over each actual interval. The exact result must occur once among four distinct options. Never select the nearest answer. No unstated rounding. Write calc as a pure arithmetic expression. Even easy questions require a calculation. Hard problems must combine two steps.";
async function main() {
  mkdirSync(dir,{recursive:true});
  const {db,scopes}=await sample();
  const scope=scopes.teacher;
  const ctx={db,scope,ip:"127.0.0.1",branchId,names:new Set(await rosterNames(db,scope))};
  async function ask({system,prompt}:{system:string;prompt:string}) {
    const r=await callModel(ctx,"test_generator",[{role:"system",content:system},{role:"user",content:prompt}],
      {maxTokens:3600,timeoutMs:40000});
    return r.content??"";
  }
  const jobs=Object.entries(topics).flatMap(([subject,sections])=>sections.map((section,i)=>({subject,section,i})));
  async function run(index:number) {
    const {subject,section,i}=jobs[index];
    const file=dir+subject+i;
    if(existsSync(file+".json"))return;
    const avoid:string[]=[];
    for(let j=0;j<i;j++) if(existsSync(dir+subject+j+".json"))
      avoid.push(...JSON.parse(readFileSync(dir+subject+j+".json","utf8")).map((r:{q:GeneratedQuestion})=>r.q.body));
    const prompt=buildGeneratePrompt({exam:"SSC CGL Tier I",subject,section,count:5,alloc:{easy:1,medium:3,hard:1},
      instructions:"Four-option single-answer questions. Include calc for arithmetic. "+section+
        (improve?" "+(subject==="Maths"?mathsReview:englishReview):""),sources:[],avoid});
    for(const suffix of [".raw",".second",".third"]) {
      if(!existsSync(file+suffix)) writeFileSync(file+suffix,await ask(prompt));
      const items=parseJsonArray(readFileSync(file+suffix,"utf8")).map(validateGenerated)
        .flatMap(v=>v.ok?[v.q]:[]).slice(0,5).map((q,n)=>({q,id:String(n+1)}));
      if(items.length!==5)continue;
      const solved=parseSolver(await ask(buildSolvePrompt(items)));
      const checked=items.map(({id,q})=>{
        const verdict=solved.find(s=>s.id===id);
        return {q,verdict,flags:reviewFlags(q,verdict)};
      });
      writeFileSync(file+".json",JSON.stringify(checked,null,2));
      console.log(subject,i,checked.filter(r=>!r.flags.length).length);
      return;
    }
    throw Error("Check setter output for "+subject+i);
  }
  await Promise.allSettled(process.argv.slice(2,4).map(n=>run(Number(n)))).then(rows=>{
    for(const r of rows)if(r.status==="rejected"){
      console.log("Review the saved batch",r.reason?.name);
      process.exitCode=1;
    }
  });
}
void main();
