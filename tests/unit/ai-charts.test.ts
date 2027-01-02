import { afterAll, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults, type CellType } from "@/server/ai/agent/work";
import type { ChartCard } from "@/server/ai/agent/events";
import "@/server/ai/agent/data";

const cases:[string,string,CellType,string[],number[],string?][]=[
  ["Daily receipts","Received","rupees",["2026-12-08","2026-12-06","2026-12-07"],[2100,1400,1650]],
  ["Monthly fees","Fees","rupees",["2026-12","2026-09","2026-11","2026-10"],[150000,350000,210000,320000]],
  ["How many joined each week?","Joined","number",["2026-12-14","2026-12-07","2026-12-21"],[11,8,15]],
  ["Attendance trend","Attendance","percent",["2026-11","2026-10","2026-12"],[86.3,91.7,88.2]],
  ["Exam trend","Score","percent",["2026-03","2026-01","2026-02"],[67.2,51.7,56.2]],
  ["Daily net after refunds","Net","rupees",["2026-12-14","2026-12-15","2026-12-16"],[-300,0,520]],
  ["Absences this month","Absent","number",Array.from({length:28},(_,i)=>"2026-12-"+String(i+1).padStart(2,"0")),Array.from({length:28},(_,i)=>(i*5)%9)],
  ["Payment modes","Received","rupees",["Cash","UPI","Bank"],[2000,1000,500],"donut"],
  ["How much is overdue?","Overdue","rupees",["SSC","Bank","NDA"],[7000,12500,0]],
  ["New admissions by source","Admissions","number",["Walk-in","Referral","Web"],[9,13,2]],
  ["Batches by attendance","Attendance","percent",["Morning","Afternoon","Evening"],[99.2,98.7,98.1]],
  ["Results by topic","Score","percent",["Ratio","Algebra","Geometry","Time"],[75,44,50,92]],
  ["Work submitted","Submitted","number",["On time","Late","Pending"],[24,7,5]],
  ["Split of lessons","Lessons","number",["Completed","Cancelled"],[32,4]],
  ["Free seats","Seats","number",["NDA","Bank","SSC"],[3,0,5]],
  ["Outstanding by batch","Balance","rupees",Array.from({length:11},(_,i)=>"Set "+(i+1)),Array.from({length:11},(_,i)=>100*i)],
  ["Long comparison of scores","Score","percent",Array.from({length:14},(_,i)=>"Set "+(i+1)),Array.from({length:14},(_,i)=>40+i)],
  ["Which class is full?","Occupancy","percent",["Bank PO Morning","NDA Foundation","Railway NTPC"],[100,70,84]],
  ["How many doubts were answered?","Answered","number",["Ravi","Tara","Ali"],[1,0,0]],
  ["Net by office","Net","rupees",["East","West","South"],[-200,250,400]],
  ["Refund-only balances","Net","rupees",["UPI","Bank","Cash"],[-672,-225,-1450],"donut"],
  ["Any cancellations?","Cancelled","number",["SSC","NDA","PET"],[0,0,0]],
  ["One published quiz","Score","percent",["Quiz 1"],[86.7]],
  ["Exact small balances","Balance","rupees",["SSC","NDA","Railway"],[0.25,0.55,0.75]],
  ["Future results","Marks","number",[],[]],
];
const cards:ChartCard[]=[];
for(const [request,name,type,labels,values,kind] of cases) it(request,async()=>{
  const results=new WorkResults();
  const date=labels.length>0 && labels[0].startsWith("2026-");
  const result=results.add({title:request,basis:request,source:{tool:"query_data",args:{}},asOf:"2026-12-28",
    columns:[{key:"label",label:"Group",type:date?"date":"text"},{key:"metric",label:name,type}],
    rows:labels.map((label,i)=>({label,metric:values[i]}))});
  const tool=toolByName("make_chart")!;
  const reply=await tool.prepare({results} as ToolCtx,{ref:result.ref,label:"label",values:["metric"],kind:kind??(date?"bar":"line")});
  if(reply.kind!=="answer" || reply.card?.type!=="chart") throw Error("No chart");
  const c=reply.card;
  cards.push(c);
  expect(c.kind).toBe(date?"line":"bar");
  expect(c.unit).toBe(type==="number"?"count":type);
  if(!labels.length) {expect(c.title).toMatch(/no recorded/i);return;}
  expect(c.title).toContain(name);
  if(date) expect(c.labels).toEqual([...labels].sort());
  if(!date) expect(c.labels.length).toBe(Math.min(12,labels.length));
  if(type==="percent" && labels.length>12 && !date) expect(c.note).toContain("12 of 14 shown");
  for(const [i,label] of c.labels.entries()) {
    if(label!=="Others") expect(c.series[0].values[i]).toBe(values[labels.indexOf(label)]);
    else expect(c.series[0].values[i]).toBe(values.reduce((n,v,j)=>n+(c.labels.includes(labels[j])?0:v),0));
  }
});
afterAll(()=>{ if(process.env.GC_CHART_REVIEW) writeFileSync(process.env.GC_CHART_REVIEW,JSON.stringify(cards)); });
