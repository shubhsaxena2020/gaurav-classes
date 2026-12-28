import { addDays, formatDate, formatINR, isRealDate, todayIST } from "@/lib/money";
import { AuthzError, UserError } from "@/lib/errors";
import { can } from "@/lib/permissions";
import type { ToolCtx } from "../tools";
import { batchFor } from "./performance";
import { balances, records } from "./records";

export const scenarios=["discount","new_joiners","settle"] as const;
type Options={batches?:string[];percent?:number;students?:number;amount?:number;by_date?:string};
export async function scenario(ctx:ToolCtx,topic:typeof scenarios[number],options:Options) {
  if(!can(ctx.scope.role,"fees.view")) throw new AuthzError();
  const batch=await batchFor(ctx,options.batches);
  if(topic==="new_joiners" && !batch) throw new UserError("Which batch would the students join?");
  const fees=(await balances(ctx)).filter(r=>!batch || r.batchId===batch.id).map(r=>r.fee);
  const today=todayIST(ctx.now);
  const owing=fees.filter(f=>f.balance>0);
  const total=owing.reduce((n,r)=>n+Math.round(r.balance*100),0);
  const students=new Set(owing.map(f=>f.student_id)).size;
  let finding:string, assumptions:string;
  const figures:Record<string,number>={students_owing:students,outstanding:total/100};
  if(topic==="discount"){
    const rate=options.percent;
    if(!rate) throw new UserError("What percentage should I model?");
    const saving=owing.reduce((n,r)=>n+Math.round(Math.round(r.balance*100)*Math.round(rate*100)/10000),0);
    figures.discount=saving/100;
    figures.remaining=(total-saving)/100;
    finding=students+" students would save "+formatINR(saving)+". "+formatINR(total-saving)+" would remain due.";
    assumptions=rate+"% off each positive unpaid balance, including future instalments, rounded to the nearest paisa per account. Paid amounts stay unchanged.";
  }else if(topic==="new_joiners" && batch){
    const count=options.students;
    if(!count) throw new UserError("How many new students should I model?");
    const group=(await records.find(d=>d.name==="batches")!.load(ctx,{})).find(r=>r.batch_id===batch.id);
    if(!group) throw new AuthzError();
    const prices=new Set(fees.map(f=>f.total));
    const price=options.amount??(prices.size===1?fees[0].total:undefined);
    if(price==null) throw new UserError("There is no single recorded fee. Give the assumed fee per new student.");
    const seats=Number(group.enrolled)+count, added=Math.round(price*100)*count;
    Object.assign(figures,{enrolled:seats,additional_fees:added/100,fee_per_student:price});
    finding=batch.name+" would have "+seats+" students and "+formatINR(added)+" in additional agreed fees.";
    if(group.capacity!=null && seats>Number(group.capacity)) finding+=" That exceeds capacity by "+(seats-Number(group.capacity))+".";
    assumptions=count+" new students at "+formatINR(Math.round(price*100))+" each ("+(options.amount?"assumed fee":"current common fee")+"). No departures or additional discounts. Collection is not guaranteed.";
  }else{
    const fifth=today.slice(0,8)+"05";
    const by=options.by_date??(today<=fifth?fifth:addDays(today.slice(0,8)+"28",7).slice(0,8)+"05");
    if(!isRealDate(by)||by<today) throw new UserError("Use a date today or later in India.");
    figures.additional_cash=total/100;
    figures.remaining=0;
    finding="By "+formatDate(by)+", "+students+" students would pay "+formatINR(total)+" and no balance would remain.";
    assumptions="Everyone pays the full current balance, including future instalments. No new charges or refunds.";
  }
  return {kind:"answer" as const,model:{scenario:topic,batch:batch?.name,as_of:today,finding,assumptions,figures,record_changes:"None. Estimate only."}};
}
