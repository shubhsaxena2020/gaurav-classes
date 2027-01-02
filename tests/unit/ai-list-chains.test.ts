import { beforeAll, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createTestDb } from "@/db";
import { seedExam } from "@/db/seed-exam";
import { pilotAccounts, groups } from "@/db/exam-config";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { execRows } from "@/server/attendance";
import { todayIST } from "@/lib/money";
import { toolsFor, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults, type WorkResult } from "@/server/ai/agent/work";
import { restoreRefs } from "@/server/ai/agent/memory";
import "@/server/ai/agent/reports";
import "@/server/ai/agent/actions";
import "@/server/ai/agent/make-file";

let owner:ToolCtx;
const now=new Date(), today=todayIST(now);
const girls="Girls' Evening";
beforeAll(async()=>{
  const db=await createTestDb(false);
  await seedExam(db);
  await db.execute(sql`update batches set name=${girls} where id=${groups[8].id}`);
  owner={db,now,scope:makeScope((await loadAuthedUser(db,pilotAccounts[0].id))!),ip:""};
},180000);

function conversation(scope=owner.scope){
  const tools=toolsFor(scope.role);
  const saved=new Map<string,Pick<WorkResult,"ref"|"source"|"title"|"basis">>();
  const turns:string[]=[];
  async function send(userText:string,name:string,args:object){
    const results=new WorkResults(saved.size),ctx={...owner,scope,userText,results};
    turns.push(userText);
    const tool=tools.find(t=>t.name===name)!;
    const input=tool.schema.parse(args);
    await restoreRefs(ctx,tools,saved,input);
    const result=await tool.prepare(ctx,input);
    for(const {ref,source,title,basis} of results.all()) saved.set(ref,{ref,source,title,basis});
    return {result,rows:results.all().at(-1)?.rows??[],results};
  }
  return {send,turns};
}

it("keeps selection and order for twenty four-turn chains from saved descriptors alone",async()=>{
  const report=["# Four-turn list checks","","Each turn restores authorised sources from the previous messages. All changes stop at a confirmation preview.","","|List|Sort|Narrow|Follow-up|Rows|Result|","|---|---|---|---|---:|---|"];
  const all=execRows<{student_id:string;batch:string;paid_today:boolean}>(await owner.db.execute(sql`
    select e.student_id,b.name batch,exists(select from payments p where p.student_id=e.student_id and p.received_on=${today}) paid_today
    from enrolments e join batches b on b.id=e.batch_id where e.status='active'`));
  const snapshot=async()=>execRows(await owner.db.execute(sql`select id,batch_id,student_id,status from enrolments order by id`));
  const before=await snapshot();
  for(const [i,key] of ["total","balance","paid","overdue","base_fee"].entries()){
    const label=["fee","balance","amount paid","overdue amount","base fee"][i];
    for(const end of ["chart","file","move","exclude"]){
      const {send,turns}=conversation();
      const target=end==="exclude"?groups[0].name:end==="move"?groups[i].name:end==="file"?girls:groups[9].name;
      const first=await send("List the "+label+" for each student"+(end==="chart"?" in SSC Morning.":"."),"query_data",
        {dataset:"fees",columns:["student","batch",key],filters:end==="chart"?[{column:"batch",op:"is",value:groups[0].name}]:[]});
      expect(first.rows.length).toBeGreaterThan(1);
      const direction=i%2?"asc":"desc";
      const sorted=await send("Sort by "+label+(direction==="desc"?", highest first.":", lowest first."),"query_data",
        {dataset:"fees",ref:"R1",sort:{column:key,direction}});
      expect(sorted.rows).toEqual([...first.rows].sort((a,b)=>(Number(a[key])-Number(b[key]))*(i%2?1:-1)));
      const narrowed=await send(end==="exclude"?"Only SSC Morning, without the ones who paid today.":end==="chart"?"Same but for Bank Evening.":"Only the "+target+" batch.",
        "query_data",{dataset:"fees",ref:"R2",filters:[{column:"batch",op:"is",value:target}],exclude:end==="exclude"?"paid_today":"auto"});
      const expected=all.filter(r=>r.batch===target && (end!=="exclude"||!r.paid_today));
      expect(narrowed.rows.length).toBe(expected.length);
      expect(narrowed.rows.every(r=>r.batch===target)).toBe(true);
      expect(narrowed.rows.map(r=>r[key])).toEqual(narrowed.rows.map(r=>r[key]).sort((a,b)=>(Number(a)-Number(b))*(i%2?1:-1)));
      if(end==="move"){
        const {result}=await send("Move that list to "+groups[5].name+".","do_action",
          {action:"move_batch",values:{student:"R3",from:target,to:groups[5].name}});
        if(result.kind!=="preview") throw Error(JSON.stringify(result));
        expect(result.preview.lines).toHaveLength(expected.length);
        const selected=(result.payload.values as {student:string[]}).student;
        expect(new Set(selected)).toEqual(new Set(expected.map(r=>r.student_id)));
      }else if(end==="chart"){
        const {result}=await send("Plot their "+label+".","make_chart",{ref:"R3",kind:"bar",label:"student",values:[key],top:15});
        if(result.kind!=="answer"||result.card?.type!=="chart") throw Error(JSON.stringify(result));
        expect(result.card.series[0].values.reduce((n,v)=>n+v,0)).toBeCloseTo(narrowed.rows.reduce((n,r)=>n+Number(r[key]),0));
      }else{
        const {result,results}=await send("Put that list in Excel.","make_file",{format:"xlsx",title:"Student fees",blocks:[{type:"table",ref:"R3"}]});
        expect(result).toMatchObject({kind:"answer",card:{type:"file",format:"xlsx"}});
        expect(results.get("R3")!.rows).toEqual(narrowed.rows);
      }
      report.push("|"+[...turns,expected.length,"same"].join("|")+"|");
    }
  }
  expect(await snapshot()).toEqual(before);
  if(process.env.GC_REVIEW_DIR) writeFileSync(join(process.env.GC_REVIEW_DIR,"ai-data-chains-9.md"),report.join("\n"));
},240000);
