import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { Chart } from "@/components/assistant-chart";
import { WorkResults } from "@/server/ai/agent/work";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { fileSpec, resolveSpec } from "@/server/ai/agent/documents/spec";
import { pdf } from "@/server/ai/agent/documents/pdf";
import { xlsx } from "@/server/ai/agent/documents/sheets";
import { slides } from "@/server/ai/agent/documents/slides";
import "@/server/ai/agent/data";

const names=["SSC Combined Graduate Level","Railway Non Technical Popular Categories","Bank Probationary Officer",
  "Police Sub Inspector Foundation","National Defence Academy","Teacher Eligibility Test"];
const now=new Date("2026-12-28");
const cases:[number,number|undefined,number][]=[[4,1,4],[10,10,10],[12,undefined,12],[13,undefined,11],[15,15,15],[18,14,14],[18,15,15]];
it.each(cases)("keeps batch names and totals for %i rows with top %s",async (count,top,kept)=>{
  const results=new WorkResults();
  const rows=Array.from({length:count},(_,i)=>({batch:names[i%6]+" · "+["Morning","Evening","Weekend"][Math.floor(i/6)],sum_net:55000-i*1900}));
  const r=results.add({title:"Fees by batch",basis:"December 2026",asOf:now.toISOString(),source:{tool:"query_data",args:{}},
    columns:[{key:"batch",type:"text",label:"Batch"},{key:"sum_net",type:"rupees",label:"Fees collected"}],rows});
  const args={ref:r.ref,label:"batch",kind:"bar",values:["net"],top};
  const t=toolByName("make_chart")!;
  const res=await t.prepare({results} as ToolCtx,t.schema.parse(args));
  if(res.kind!=="answer" || res.card?.type!=="chart") throw Error();
  const card=res.card;
  expect(card.labels).toEqual([...rows.slice(0,kept).map(r=>r.batch),...(count>kept?["Others"]:[])]);
  expect(card.series[0].values.reduce((a,b)=>a+b,0)).toBe(rows.reduce((a,r)=>a+r.sum_net,0));
  const doc=await resolveSpec(fileSpec.parse({format:"pdf",title:r.title,blocks:[{type:"chart",...args}]}),results,now,async()=>{throw Error();});
  const [block]=doc.blocks;
  if(block.type!=="chart") throw Error();
  expect(block.rows).toEqual(card.labels.map((l,i)=>[l,card.series[0].values[i]]));
  if(count!==12) return;
  const html=renderToStaticMarkup(createElement(Chart,{chart:card}));
  for(const name of card.labels) expect(html).toContain(name);
  const out=process.env.GC_REVIEW_DIR;
  if(out) writeFileSync(join(out,"ai-data-chart-8.html"),html);
  for(const [ext,build] of [["pdf",pdf],["xlsx",xlsx],["pptx",slides]] as const){
    const {bytes}=await build(doc);
    if(out) writeFileSync(join(out,"ai-data-chart-8."+ext),bytes);
    if(ext==="pdf") continue;
    const xml=Object.entries(unzipSync(bytes)).filter(([path])=>/\/charts\/chart\d+\.xml$/.test(path)).map(([,v])=>strFromU8(v)).join("");
    for(const row of rows){
      expect(xml).toContain(row.batch);
      expect(xml).toContain(String(row.sum_net));
    }
  }
});
it("keeps the full date series in order even if top is filled in",async()=>{
  const results=new WorkResults();
  const rows=Array.from({length:14},(_,i)=>({date:"2026-12-"+String(14-i).padStart(2,"0"),net:14-i}));
  const r=results.add({title:"Daily fees",basis:"December",asOf:now.toISOString(),source:{tool:"query_data",args:{}},
    columns:[{key:"date",type:"date",label:"Date"},{key:"net",type:"rupees",label:"Fees collected"}],rows});
  const args={ref:r.ref,label:"date",kind:"line",values:["net"],top:10};
  const t=toolByName("make_chart")!;
  const result=await t.prepare({results} as ToolCtx,t.schema.parse(args));
  if(result.kind!=="answer" || result.card?.type!=="chart") throw Error();
  const doc=await resolveSpec(fileSpec.parse({format:"pdf",title:r.title,blocks:[{type:"chart",...args}]}),results,now,async()=>{throw Error();});
  const [block]=doc.blocks;
  if(block.type!=="chart") throw Error();
  expect(result.card.labels).toEqual(rows.map(row=>row.date).reverse());
  expect(block.rows.map(row=>row[0])).toEqual(result.card.labels);
});
