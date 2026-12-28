import { expect, it } from "vitest";
import { ROLES } from "@/lib/permissions";
import { datasetsFor } from "@/server/ai/agent/data";
import { column } from "@/server/ai/agent/datasets/base";
import { query, queryCard, querySchema } from "@/server/ai/agent/datasets/query";
import { grid } from "@/server/ai/agent/documents/spec";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";

const jargon=/_|\b(sum net|count distinct|avg|min|max|weighted percent)\b/i;
it("uses readable headings across every role, dataset and measure",()=>{
  const labels=new Set<string>();
  for(const role of ROLES) for(const ds of datasetsFor(role)){
    labels.add(column(ds.name).label);
    for (const c of ds.columns) {
      labels.add(c.label);
      for(const fn of ["sum","count","count_distinct","avg","min","max"]) labels.add(column(fn+"_"+c.key).label);
    }
  }
  expect([...labels].filter(l=>jargon.test(l))).toEqual([]);
  expect(["sum_net","count_distinct_student_id","avg_score","weighted_percent"].map(k=>column(k).label))
    .toEqual(["Fees collected","Students","Average marks","Attendance"]);
});
it("shares headings across the on-screen table, file grid and chart, and accepts an unambiguous short measure",async()=>{
  const results=new WorkResults();
  const ctx={results,scope:{role:"super_admin"},now:new Date()} as ToolCtx;
  const ds=datasetsFor("super_admin").find(d=>d.name==="payments")!;
  const q=querySchema.parse({dataset:"payments",filters:[{column:"mode",op:"in",value:["cash","upi"]}],group_by:["mode"],measures:[{fn:"sum",column:"net"}],sort:{column:"net",direction:"desc"}});
  await query(ctx,{...ds,load:async()=>[{mode:"cash",net:53000},{mode:"upi",net:7500}]},q);
  const r=results.all()[0], card=queryCard(r);
  expect(card.sections[0].columns).toEqual(["Payment mode","Fees collected"]);
  expect(grid(r).columns.map(c=>c.label)).toEqual(card.sections[0].columns);
  const chart=await toolByName("make_chart")!.prepare(ctx,{ref:r.ref,kind:"bar",values:["net"],label:"mode"});
  if(chart.kind!=="answer" || chart.card?.type!=="chart") throw Error();
  expect(chart.card.title).toContain("Fees collected");
  expect(chart.card.series[0].name).toBe("Fees collected");
  expect([r.title,card.title,chart.card.title,chart.card.series[0].name].join(" ")).not.toMatch(jargon);
});
