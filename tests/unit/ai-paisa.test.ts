import { it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { Workbook } from "exceljs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { batches, students, enrolments, feePlans, feeInstalments, payments, refunds } from "@/db/schema";
import { makeScope } from "@/server/scope";
import { loadAuthedUser } from "@/server/auth-core";
import { getLedger, overduePaiseFor } from "@/server/fees";
import { lateFee } from "@/server/ai/agent/actions/late-fee";
import { grid } from "@/server/ai/agent/documents/spec";
import { xlsx } from "@/server/ai/agent/documents/sheets";
import { toolByName } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import "@/server/ai/agent/data";

// Independent pencil totals in paise. The payment and schedule inputs are below.
const cases:[string,number[]][]=[
  ["Discount",[87655,50001,37654,37654]],
  ["Part payments",[100000,30003,69997,69997]],
  ["Partial refund",[100000,66766,33234,33234]],
  ["Cancelled receipt",[100000,0,100000,100000]],
  ["Late fee",[110001,25001,85000,74999]],
  ["Two batches",[150005,70007,79998,59999]],
  ["Advance",[100000,90090,9910,0]],
  ["Revised plan",[77777,12345,65432,65432]],
];
const keys=["total","paid","balance","overdue"];
const paisa=(v:unknown)=>Math.round(Number(v)*100);

it("agrees to the paisa on 40 ledger pages, tool answers, chart points and reopened workbooks",async()=>{
  const db=await createTestDb("multi"),branchId=ids.geeta,today="2026-12-28";
  const scope=makeScope((await loadAuthedUser(db,ids.owner))!);
  const ctx={db,scope,now:new Date(today),ip:"",results:new WorkResults()};
  const [main,extra,late]=await db.insert(batches).values(["Ledger A","Ledger B","Ledger late"].map(name=>({branchId,programmeId:ids.progBank,name}))).returning();
  const [plan,revised]=await db.insert(feePlans).values([100000,77777].map(totalPaise=>({branchId,name:"Plan "+totalPaise,totalPaise}))).returning();
  const people=await db.insert(students).values(Array.from({length:40},(_,i)=>({branchId,name:"Ledger "+(i+1),phone:String(9800000000+i)}))).returning();
  const accounts=new Map<string,string[]>();
  let receiptNo=90000;
  for(const [i,s] of people.entries()){
    const k=i%8, studentId=s.id;
    const account=async(batchId:string,total:number,receipts:number[],refund=0,future=false)=>{
      const discount=k===0 ? 12345 : 0;
      const [e]=await db.insert(enrolments).values({branchId,studentId,batchId,joinedOn:"2026-01-01",
        feePlanId:k===7?plan.id:null,baseFeePaise:total+discount,totalFeePaise:total,discountPaise:discount}).returning();
      const enrolmentId=e.id;
      accounts.set(s.name,[...(accounts.get(s.name)??[]),e.id]);
      await db.insert(feeInstalments).values({branchId,enrolmentId,seq:1,dueOn:future?"2027-01-01":"2026-12-01",amountPaise:total});
      const [payment]=await db.insert(payments).values(receipts.map(amountPaise=>({branchId,enrolmentId,studentId,
        receiptNo:++receiptNo,receivedOn:"2026-12-02",mode:"cash" as const,amountPaise}))).returning();
      if(refund) await db.insert(refunds).values({branchId,enrolmentId,paymentId:payment.id,amountPaise:refund,
        mode:"cash",refundedOn:"2026-12-03",reason:k===3?"Cancelled in full":"Part returned"});
      if(k===7){
        await db.update(enrolments).set({feePlanId:revised.id,baseFeePaise:77777,totalFeePaise:77777}).where(eq(enrolments.id,e.id));
        await db.update(feeInstalments).set({amountPaise:77777}).where(eq(feeInstalments.enrolmentId,e.id));
      }
    };
    await account(k===4?late.id:main.id,k===0?87655:100000,[[50001],[10001,20002],[80003],[45005],[25001],[40001],[90090],[12345]][k],
      k===2?13237:k===3?45005:0,k===6);
    if(k===5) await account(extra.id,50005,[30006],0,true);
  }
  const plans=await lateFee.prepare(ctx,{amount:100.01,batch:late.id});
  if(!Array.isArray(plans)) throw Error("Expected five charges");
  expect(plans).toHaveLength(5);
  for(const p of plans) await p.run(db);

  const lines=["# Fee comparison in paise","","A cancellation is a full refund. The late charge becomes overdue tomorrow.",
    "","|Student|Case|Fee|Net paid|Balance|Overdue|Ledger, answer, chart and XLSX|","|---|---|---:|---:|---:|---:|---|"];
  for(let offset=0;offset<40;offset+=8){
    const group=people.slice(offset,offset+8);
    const query=toolByName("query_data")!, chart=toolByName("make_chart")!;
    const a=await query.prepare(ctx,query.schema.parse({dataset:"fees",group_by:["student"],measures:keys.map(column=>({fn:"sum",column})),
      filters:[{column:"student_id",op:"in",value:group.map(s=>s.id)}]}));
    if(a.kind!=="answer") throw Error();
    const model=a.model as {ref:string;groups:Record<string,unknown>[]};
    const source=ctx.results.get(model.ref)!;
    const values=keys.map(k=>"sum_"+k);
    const c=await chart.prepare(ctx,chart.schema.parse({kind:"bar",label:"student",ref:source.ref,values}));
    if(c.kind!=="answer" || c.card?.type!=="chart") throw Error();
    const file=await xlsx({title:"Ledger",date:today,blocks:[grid(source)]});
    const book=new Workbook();
    await book.xlsx.load(new Uint8Array(file.bytes).buffer);
    const sheet=book.worksheets[0];
    for(const [i,s] of group.entries()){
      const [scenario,expected]=cases[i];
      const actual=[0,0,0,0];
      for(const id of accounts.get(s.name)!){
        const l=(await getLedger(db,scope,id,today))!;
        [l.totalFeePaise,l.netPaidPaise,l.balancePaise,overduePaiseFor(l.instalments)].forEach((v,j)=>actual[j]+=v);
      }
      expect(actual,scenario).toEqual(expected);
      const row=model.groups.find(r=>r.student===s.name)!;
      expect(values.map(k=>paisa(row[k]))).toEqual(expected);
      const index=c.card.labels.indexOf(s.name);
      expect(c.card.series.map(series=>paisa(series.values[index]))).toEqual(expected);
      const line=sheet.getRows(1,sheet.rowCount)!.find(r=>r.getCell(1).value===s.name)!;
      expect(keys.map((_,j)=>paisa(line.getCell(j+2).value))).toEqual(expected);
      lines.push("|"+[s.name,scenario,...actual,"same"].join("|")+"|");
    }
  }
  if(process.env.GC_REVIEW_DIR) writeFileSync(join(process.env.GC_REVIEW_DIR,"ai-data-money-8.md"),lines.join("\n"));
},180000);
