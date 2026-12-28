import { expect } from "vitest";
import { addDays, todayIST } from "@/lib/money";
import { toolsFor, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import "@/server/ai/agent/data";
import { measureGaps } from "./ai-measure";

const today = todayIST(), from = addDays(today,-729);
const by = (column:string, value:string) => ({filters:[{column,op:"is",value}]});
const single = by("student","Sample 1"), batch = by("batch","Group 1");
const sum = (column:string) => ({measures:[{column,fn:"sum"}]});
const month = [{column:"date",period:"month"}];
const recent = {from:addDays(today,-6),to:today};
const year = {from:addDays(today,-364),to:today};
type Lookup = [string,string,number,object?,Record<string,number>?];
export const lookups:Lookup[] = [
  ["roster","students",1200],["active","students",1200,by("status","active")],["student","students",1,single],
  ["enrolled","enrolments",1200],["batch list","enrolments",48,batch],["memberships","enrolments",1,single],
  ["batches","batches",25,{}, {enrolled:1200}],["seats","batches",25,sum("capacity"),{capacity:1250}],
  ["teachers","teachers",12],["courses","courses",1],
  ["two year receipts","payments",9600,{from,...sum("net")},{net:9000000}],
  ["today","payments",1200,{from:today,to:today},{net:600000}],
  ["by mode","payments",1200,{...recent,group_by:["mode"],...sum("net")},{net:600000}],
  ["monthly cash","payments",9600,{from,group_by:month,...sum("net")},{net:9000000}],
  ["batch receipts","payments",384,batch,{net:360000}],["personal receipts","payments",8,single,{net:7500}],
  ["outstanding","fees",1200,{}, {balance:600000,paid:9000000,total:9600000}],
  ["by batch","fees",1200,{group_by:["batch"],...sum("balance")},{balance:600000}],
  ["late","fees",1200,{filters:[{column:"overdue",op:"gt",value:0}]},{overdue:600000}],
  ["my account","fees",1,single,{balance:500}],["schedule","instalments",9600,{from},{amount:9600000}],
  ["my schedule","instalments",8,single,{balance:500}],
  ["two year attendance","attendance",876000,{from,group_by:month,...sum("absent")},{classes:876000,absent:18250}],
  ["year by batch","attendance",438000,{...year,group_by:["batch"],...sum("present")},{classes:438000}],
  ["day register","attendance",1200,{from:today,to:today},{absent:25}],
  ["week absences","attendance",175,{...recent,...by("status","absent")}],
  ["single learner","attendance",730,{from,...single}],["week batch","attendance",336,{...recent,...batch}],
  ["daily rates","batch_attendance",175,recent,{classes:8400}],
  ["class comparison","attendance",8400,{...recent,group_by:["batch"],measures:[{fn:"avg",column:"percent"}]}],
  ["tests","tests",600],["batch tests","tests",24,batch],
  ["results","test_results",28800,{from},{score:28800}],["personal marks","test_results",24,{from,...single}],
  ["latest marks","test_results",1200,recent,{score:1200}],["batch marks","test_results",1152,{from,...batch}],
  ["assignments","homework",25],["pending","submissions",1200,{group_by:["status"]}],
  ["batch homework","submissions",48,batch],["my homework","submissions",1,single],
];

export async function lookup(ctx:ToolCtx, [name,dataset,count,opts,totals]:Lookup) {
  const tool = toolsFor(ctx.scope.role).find(t=>t.name==="query_data")!;
  const args=tool.schema.parse({dataset,...opts});
  const gaps=measureGaps();
  try {
    const start=performance.now();
    const result=await tool.prepare({...ctx,results:new WorkResults()},args);
    const ms=Math.round(performance.now()-start);
    console.log("LOOKUP",JSON.stringify({name,ms,...gaps.tick()}));
    if(result.kind!=="answer") throw Error(JSON.stringify(result));
    expect(result.model).toMatchObject({row_count:count, ...(totals ? {totals} : {})});
  } finally {gaps.stop();}
}
