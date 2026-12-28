import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { auditLog, enrolments, feeInstalments } from "@/db/schema";
import { audit } from "@/lib/audit";
import { formatINR, todayIST } from "@/lib/money";
import { allocateInstalments, enrolmentFees, overduePaiseFor } from "../../../fees";
import { branchCond } from "../../../scope";
import type { ToolCtx } from "../tools";
import { action, Ask, batch, change, money, text, type Undo } from "./base";

async function accounts(c:ToolCtx, batchId?:string, ids?:string[]) {
  const rows=await c.db.select().from(enrolments).where(and(
    branchCond(c.scope,enrolments.branchId),eq(enrolments.status,"active"),
    batchId ? eq(enrolments.batchId,batchId) : undefined, ids ? inArray(enrolments.id,ids) : undefined
  )).orderBy(enrolments.id);
  const keys=rows.map(r=>r.id);
  const fees=new Map((await enrolmentFees(c.db,c.scope,keys)).map(f=>[f.enrolmentId,f]));
  const parts=await c.db.select().from(feeInstalments).where(inArray(feeInstalments.enrolmentId,keys)).orderBy(feeInstalments.seq);
  const grouped=Map.groupBy(parts,i=>i.enrolmentId);
  return rows.flatMap(e=>{
    const fee=fees.get(e.id);
    return fee ? [{e,fee,parts:grouped.get(e.id)??[],label:fee.studentName+" · "+fee.batchName}] : [];
  });
}

export const lateFee=action("late_fee","Add one late fee per overdue account","fees.manage",
  z.strictObject({amount:money.positive().max(1000000),batch:text.optional()}),async(c,v)=>{
    const rows=await accounts(c,v.batch ? (await batch(c,v.batch)).id : undefined);
    const amount=Math.round(v.amount*100), today=todayIST(c.now);
    // An ordinary instalment due today is not a late charge. Undone charges have no surviving part.
    const charges=await c.db.select({id:feeInstalments.enrolmentId,amount:feeInstalments.amountPaise})
      .from(feeInstalments).innerJoin(auditLog,sql`${auditLog.details}->>'instalmentId'=${feeInstalments.id}::text`)
      .where(and(eq(auditLog.action,"fee.late"),eq(feeInstalments.dueOn,today),
        inArray(feeInstalments.enrolmentId,rows.map(r=>r.e.id))));
    const previous=new Map<string,number>();
    for(const charge of charges) previous.set(charge.id,(previous.get(charge.id)??0)+charge.amount);
    const plans=rows.flatMap(({e,fee,parts,label})=>{
      const overdue=overduePaiseFor(allocateInstalments(parts,fee.netPaidPaise,today));
      if(!overdue) return [];
      const id=e.id, branchId=e.branchId;
      // The previewed amount includes any GST. Never change the plan, discount or existing payments.
      const base=Math.round(amount*100/(100+e.gstPercent)), tax=amount-base;
      const total=e.totalFeePaise+amount;
      if(total>2147483647) throw new Ask("The fee for "+label+" exceeds the ledger limit.");
      const later=parts.filter(p=>p.dueOn>today);
      const seq=later[0]?.seq ?? (parts.at(-1)?.seq??0)+1;
      return [change(label,formatINR(overdue)+" overdue, "+formatINR(fee.balancePaise)+" unpaid"+
        (previous.has(id) ? ". Already charged "+formatINR(previous.get(id)!)+" today" : ""),
        "Add "+formatINR(amount)+" due "+today+" including tax. New balance "+formatINR(fee.balancePaise+amount),
        [e,fee,parts],async db=>{
          // Keep sequence order chronological for the ledger's oldest-first allocation.
          for(const p of [...later].reverse()) await db.update(feeInstalments).set({seq:p.seq+1}).where(eq(feeInstalments.id,p.id));
          const [part]=await db.insert(feeInstalments).values({enrolmentId:id,branchId,seq,dueOn:today,amountPaise:amount}).returning();
          const [saved]=await db.update(enrolments).set({totalFeePaise:total,baseFeePaise:e.baseFeePaise+base,
            gstPaise:e.gstPaise+tax,updatedAt:new Date()}).where(eq(enrolments.id,id)).returning();
          await audit(db,{userId:c.scope.userId,userName:c.scope.userName,branchId,action:"fee.late",entity:"enrolment",entityId:id,
            details:{amountPaise:amount,instalmentId:part.id},ip:c.ip});
          return {id,part:part.id,version:saved.updatedAt.toISOString(),paid:fee.paidPaise,refunded:fee.refundedPaise,amount,base};
        },result=>({undo:{action:"late_fee",values:result as Undo["values"]}}))];
    });
    if(!plans.length) throw new Ask("There are no overdue accounts in this selection.");
    return plans;
  });

export async function undoLateFees(c:ToolCtx, items:Undo[]) {
  const rows=await accounts(c,undefined,items.map(i=>String(i.values.id)));
  const lookup=new Map(rows.map(r=>[r.e.id,r]));
  return items.map(({values:v})=>{
    const row=lookup.get(String(v.id)), part=row?.parts.find(p=>p.id===v.part);
    if(!row || !part || row.e.updatedAt.toISOString()!==v.version || row.fee.paidPaise!==v.paid ||
        row.fee.refundedPaise!==v.refunded || part.amountPaise!==v.amount)
      throw new Ask("A fee account or payment changed since this charge. Review the ledger before undoing.");
    const {e,fee,parts,label}=row, amount=part.amountPaise, base=Number(v.base);
    return change(label,formatINR(fee.balancePaise)+" unpaid","Remove late fee of "+formatINR(amount),[e,fee,parts],async db=>{
      await db.delete(feeInstalments).where(eq(feeInstalments.id,part.id));
      for(const p of parts.filter(p=>p.seq>part.seq)) await db.update(feeInstalments).set({seq:p.seq-1}).where(eq(feeInstalments.id,p.id));
      await db.update(enrolments).set({totalFeePaise:e.totalFeePaise-amount,baseFeePaise:e.baseFeePaise-base,
        gstPaise:e.gstPaise-(amount-base),updatedAt:new Date()}).where(eq(enrolments.id,e.id));
      await audit(db,{userId:c.scope.userId,userName:c.scope.userName,branchId:e.branchId,action:"fee.late.undo",entity:"enrolment",
        entityId:e.id,details:{amountPaise:amount,instalmentId:part.id},ip:c.ip});
    });
  });
}
