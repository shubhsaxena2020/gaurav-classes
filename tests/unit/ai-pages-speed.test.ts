import { sql } from "drizzle-orm";
import { todayIST } from "@/lib/money";
import { execRows } from "@/server/attendance";
import { toolsFor } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { measureGaps } from "./ai-measure";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import React from "react";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DB } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { canAccessPath, type Role } from "@/lib/permissions";
import { loadAuthedUser, type AuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { scaleDatabase } from "./ai-scale";
import { realSizeCentre } from "./ai-centre";
import { lookup, lookups } from "./ai-lookups";
const large = process.env.GC_REAL_SIZE === "1";
let centre: Awaited<ReturnType<typeof realSizeCentre>>;

let gaps: ReturnType<typeof measureGaps>;
let db: DB, user: AuthedUser;
const queries: string[] = [];
const timings: {role:Role;page:string;ms:number;sql:string[];warm:number[]}[]=[];
vi.mock("@/db",async original=>({...await original<typeof import("@/db")>(),getDb:async()=>db}));
vi.mock("@/lib/auth",async original=>({...await original<typeof import("@/lib/auth")>(),
  getUser:async()=>user,scopeOf:makeScope,requirePath:async(path:string)=>{
    if(!canAccessPath(user.role,path)) throw Error(path);
    return user;
  },
}));
vi.mock("@/server/session-user",async original=>({...await original<typeof import("@/server/session-user")>(),userFromToken:async()=>user}));
vi.mock("next/headers",()=>({cookies:async()=>({get:()=>undefined}),headers:async()=>new Headers()}));
beforeAll(async()=>{
  vi.stubGlobal("React",React);
  if (large) {
    centre = await realSizeCentre();
    db=centre.db;
    return;
  }
  db=(await scaleDatabase(q=>queries.push(q.replace(/\s+/g," ")))).db;
  gaps = measureGaps();
},240000);
afterAll(()=>{
  vi.unstubAllGlobals();
  const timing = gaps?.stop();
  console.table(timings.map(({sql,...t})=>({...t,...timing,queries:sql.length})));
  if(process.env.GC_PAGE_TIMINGS) writeFileSync(join(tmpdir(),"gc4-"+process.env.GC_PAGE_TIMINGS+".json"),JSON.stringify({timing,timings}));
});

// Exercise the server page and all its async data sections, including those behind Suspense.
// Do not mount interactive controls, run client hooks, or count module imports and login.
async function visit(node:unknown):Promise<void>{
  if(Array.isArray(node)) {await Promise.all(node.map(visit));return;}
  if(!React.isValidElement<Record<string,unknown>>(node)) return;
  const {type,props}=node;
  if(typeof type==="function" && type.constructor.name==="AsyncFunction") {
    await visit(await (type as (p:unknown)=>Promise<unknown>)(props));
  } else await Promise.all(Object.values(props).filter(v=>Array.isArray(v)||React.isValidElement(v)).map(visit));
}
const pages:Record<string,()=>Promise<{default:unknown}>>={
  "home":async()=>{
    const {getServerSideProps}=await import("@/pages/home");
    return {default:()=>getServerSideProps({req:{cookies:{},headers:{}},res:{setHeader(){}},query:{}} as unknown as Parameters<typeof getServerSideProps>[0])};
  },
  "dashboard":()=>import("@/app/(app)/dashboard/page"),
  "students":()=>import("@/app/(app)/students/page"),
  "attendance":()=>import("@/app/(app)/attendance/page"),
  "fees":()=>import("@/app/(app)/fees/page"),
  "fees/dues":()=>import("@/app/(app)/fees/dues/page"),
  "reports":()=>import("@/app/(app)/reports/page"),
  "tests":()=>import("@/app/(app)/tests/page"),
  "batches":()=>import("@/app/(app)/batches/page"),
  "admissions":()=>import("@/app/(app)/admissions/page"),
  "timetable":()=>import("@/app/(app)/timetable/page"),
  "portal":()=>import("@/app/(app)/portal/page"),
  "homework":()=>import("@/app/(app)/homework/page"),
  "content":()=>import("@/app/(app)/content/page"),
  "approvals":()=>import("@/app/(app)/approvals/page"),
  "announcements":()=>import("@/app/(app)/announcements/page"),
  "syllabus":()=>import("@/app/(app)/syllabus/page"),
  "inbox":()=>import("@/app/(app)/inbox/page"),
  "learn":()=>import("@/app/(app)/learn/page"),
  "learn/tests":()=>import("@/app/(app)/learn/tests/page"),
  "learn/attendance":()=>import("@/app/(app)/learn/attendance/page"),
  "learn/fees":()=>import("@/app/(app)/learn/fees/page"),
  "progress":()=>import("@/app/(app)/progress/page"),
  "notices":()=>import("@/app/(app)/notices/page"),
  "requests":()=>import("@/app/(app)/requests/page"),
  "parent/results":()=>import("@/app/(app)/parent/results/page"),
  "parent/attendance":()=>import("@/app/(app)/parent/attendance/page"),
  "parent/fees":()=>import("@/app/(app)/parent/fees/page"),
  "statement":()=>import("@/app/(app)/statement/page"),
};
const routes:Record<Role,string>={
  "super_admin": "dashboard students attendance fees fees/dues reports tests batches admissions timetable",
  "branch_admin": "dashboard students attendance fees fees/dues reports tests batches admissions timetable",
  "teacher": "portal attendance tests timetable homework content approvals announcements syllabus inbox",
  "student": "learn learn/tests learn/attendance learn/fees timetable homework progress notices requests inbox home",
  "parent": "parent/results parent/attendance parent/fees statement timetable homework progress notices requests inbox home"
};
const accounts={super_admin:ids.owner,branch_admin:ids.adminGeeta,teacher:ids.teacherMath,student:ids.student,parent:ids.parent};
for(const role of Object.keys(routes) as Role[]){
  it.each(large ? [role==="parent" || role==="student" ? "home" : routes[role].split(" ")[0]] : routes[role].split(" "))(role+" /%s",async page=>{
    user=(await loadAuthedUser(db,accounts[role]))!;
    const Page=(await pages[page]()).default as (args:unknown)=>Promise<unknown>;
    // Pages Router imports its server modules inside getServerSideProps.
    if (page==="home") await Page({});
    const measure=async()=>{
      queries.length=0;
      const start=performance.now();
      await visit(await Page({searchParams:Promise.resolve({}),params:Promise.resolve({})}));
      return Math.round(performance.now()-start);
    };
    if (large) {
      const timer=measureGaps();
      try {
        const ms=await measure();
        console.log("PAGE",JSON.stringify({role,page,ms,...timer.tick()}));
      } finally { timer.stop(); }
      return;
    }
    const ms=await measure(), sql=[...queries], warm:number[]=[];
    if(process.env.GC_PAGE_TIMINGS && ["dashboard","portal","home"].includes(page))
      for(let i=0;i<3;i++) warm.push(await measure());
    timings.push({role,page,ms,sql,warm});
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.length).toBeLessThan(100);
  });
}
if (large) for (const row of lookups) it("lookup "+row[0],()=>lookup(centre,row),30000);

if(large){
  const reviews:[string,string,object][]=[
    ["teacher report","person_report",{name:"Tutor 1",kind:"teacher"}],
    ["batch report","insights",{topic:"batch_report",batches:["Group 1"]}],
    ["collections change","insights",{topic:"why_collections",split:"batch"}],
    ["Monday attendance","insights",{topic:"why_attendance",weekday:"Monday"}],
    ["attendance by student","insights",{topic:"why_attendance",weekday:"Monday",split:"person"}],
    ["topic loss","insights",{topic:"why_marks",batches:["Group 1"]}],
    ["discount","insights",{topic:"discount",percent:10}],
    ["extra admissions","insights",{topic:"new_joiners",batches:["Group 1"],students:10}],
    ["settlement","insights",{topic:"settle"}],
    ["morning summary","insights",{topic:"morning"}],
    ["exclude payers","query_data",{dataset:"fees",exclude:"paid_today"}],
  ];
  for(const [name,tool,args] of reviews) it("lookup "+name,async()=>{
    const t=toolsFor(centre.scope.role).find(t=>t.name===tool)!;
    const start=performance.now();
    const result=await t.prepare({...centre,results:new WorkResults()},t.schema.parse(args));
    const ms=Math.round(performance.now()-start);
    console.log("LOOKUP",JSON.stringify({name,ms}));
    expect(result.kind).toBe("answer");
  },30000);
  it("inspects the selective reads on the three-year fixture",async()=>{
    // These two tables start empty on the original timing fixture. Populate them after the timed comparisons.
    await db.execute(sql`insert into timetable_occurrences(batch_id,branch_id,date,start_min,end_min)
      select batch_id,branch_id,sheet_date,480,540 from attendance_sheets`);
    await db.execute(sql`insert into refunds(branch_id,payment_id,enrolment_id,amount_paise,mode,reason,refunded_on)
      select branch_id,id,enrolment_id,100,mode,'Sample adjustment',received_on+receipt_no::int%30 from payments`);
    await db.execute(sql`analyze timetable_occurrences`);
    await db.execute(sql`analyze refunds`);
    const student=sql`(select id from students where deleted_at is null and name='Sample 1')`;
    const [paper]=execRows<{id:string}>(await db.execute(sql`select id from tests limit 1`));
    const probes=[
      sql`select amount_paise from payments where student_id=${student} order by received_on desc`,
      sql`select batch_id,roster_size from attendance_sheets where counts and sheet_date=${todayIST()}`,
      sql`select id from timetable_occurrences where date=${todayIST()} and status in ('scheduled','extra')`,
      sql`select count(*) from attempts where submitted_at is not null and test_id=${paper.id}`,
      sql`select id from refunds where refunded_on=${todayIST()}`,
    ];
    for(const probe of probes){
      const plan=execRows<Record<string,string>>(await db.execute(sql`explain ${probe}`));
      const details=plan.map(p=>p["QUERY PLAN"].trim()).join(" ");
      console.log("PLAN",details);
      expect(details).toContain("Index");
      expect(details).not.toContain("Seq Scan");
    }
  });
}
