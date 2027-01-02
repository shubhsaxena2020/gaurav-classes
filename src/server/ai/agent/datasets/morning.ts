import { and, count, eq, inArray, sql } from "drizzle-orm";
import { registrationRequests, timetableOccurrences as o } from "@/db/schema";
import { nowMinIST } from "@/lib/dashboard-math";
import { AuthzError } from "@/lib/errors";
import { todayIST } from "@/lib/money";
import { can, canAccessPath } from "@/lib/permissions";
import { branchCond } from "../../../scope";
import { pendingRequestCount } from "../../../requests";
import type { ToolCtx } from "../tools";
import { balances } from "./records";
import { missingSheet } from "./learning";

export async function morning(ctx:ToolCtx){
  const {db,scope,now}=ctx, role=scope.role;
  if(!can(role,"attendance.mark")) throw new AuthzError();
  const today=todayIST(now), minute=nowMinIST(now);
  const lessons=await db.select({teacher:o.teacherId,end:o.endMin,missing:sql<boolean>`${missingSheet}`})
    .from(o).where(and(branchCond(scope,o.branchId),eq(o.date,today),inArray(o.status,["scheduled","extra"]),
      role==="teacher"?eq(o.teacherId,scope.userId):undefined));
  const lines:string[]=[];
  function task(page:string,n:number,text:string){
    const href="/"+page;
    if(!n || !canAccessPath(role,href)) return;
    const title=text.replace("#",n===100 && page==="approvals"?"100+":String(n));
    lines.push(title);
    ctx.emit?.({type:"card",card:{type:"link",href,title,label:"Open"}});
  }
  const upcoming=lessons.filter(c=>c.end>minute);
  if(role==="teacher") task("timetable",upcoming.length,"Check your remaining classes today (#).");
  else task("timetable",upcoming.filter(c=>!c.teacher).length,"Arrange teachers for uncovered classes today (#).");
  task("attendance",lessons.filter(c=>c.end<=minute && c.missing).length,"Finish today's missing registers (#).");
  task("approvals",await pendingRequestCount(db,scope),"Review pending requests (#).");
  if(can(role,"admissions.manage")){
    const [n]=await db.select({total:count()}).from(registrationRequests)
      .where(and(branchCond(scope,registrationRequests.branchId),eq(registrationRequests.status,"pending")));
    task("admissions",n.total,"Review pending admissions (#).");
  }
  if(can(role,"fees.view")){
    const accounts=await balances(ctx);
    const due=new Set(accounts.filter(a=>a.instalments.some(i=>i.date<=today && i.balance>0)).map(a=>a.fee.student_id));
    task("fees/dues",due.size,"Follow up with students whose fees are due or overdue (#).");
  }
  if(!lines.length) lines.push("Nothing needs attention today.");
  return {kind:"answer" as const,summary:lines.join("\n"),model:{today,lines,instruction:"Use only these lines, once each. The page links are already attached."}};
}
