import { describe, expect, it } from "vitest";
import { z } from "zod";
import { toolByName } from "@/server/ai/agent/tools";
import { actions } from "@/server/ai/agent/actions";
import "@/server/ai/agent/reports";
import "@/server/ai/agent/data";
import "@/server/ai/agent/operations";

const cases:[string,object,object][]=[
  ["query_data",{dataset:"students"},{ref:"",exclude:"auto",columns:[],filters:[],group_by:[],measures:[],sort:[],limit:0,from:"",to:"",period:"any",show:false}],
  ["make_chart",{ref:"R1",kind:"bar",label:"student",values:["paid"]},{sort:[],top:0}],
  ["person_report",{name:"Aditi Tiwari"},{kind:"auto",by:"auto"}],
  ["insights",{},{topic:"auto",period:"auto",teachers:[],batches:[],percent:0,amount:0,students:0,by_date:"",weekday:"auto",split:"auto"}],
  ["collections",{},{group:"auto",from:"",to:""}],
  ["attendance_trend",{},{batch:""}],["test_results",{},{batch:"",test:""}],
  ["timetable",{},{days:0,batch:"",date:""}],
  ["change_class",{batch:"Batch A",date:"today",action:"cancel"},{start:"",newDate:"",newStart:"",newEnd:"",room:"",reason:"auto"}],
  ["top_dues",{},{top:0,branch:""}],
  ["post_notice",{title:"Closed",body:"Holiday",target:"all"},{batch:"",branch:"",category:"auto"}],
  ["record_fee",{student:"Aditi",mode:"cash"},{amountRupees:0,receivedOn:"",reference:"",note:"",batch:""}],
  ["mark_attendance",{batch:"Batch A"},{date:"",absent:[],late:[],leave:[],medical:[],present:[],allPresentExcept:false}],
  ["ask_user",{question:"Which batch?"},{options:[]}],
  ["action_help",{},{action:""}],
  ["list_batches",{},{query:""}],["find_students",{query:"A"},{batch:""}],["fee_dues",{},{branch:"",student:""}],
  ["attendance_status",{batch:"Batch A"},{date:""}],["list_tests",{},{batch:""}],["list_paper_sources",{},{exam:""}],
  ["add_student",{name:"Aditi",phone:"9555555555"},{className:"",school:"",guardianName:"",guardianPhone:"",batch:"",branch:"",allowDuplicatePhone:false}],
  ["create_homework",{batch:"Batch A",title:"Read",subject:"Maths",dueOn:"today"},{details:""}],
  ["open_page",{page:"dashboard"},{only:false}],
];
const meaningful=(x:object)=>Object.fromEntries(Object.entries(x).filter(([,v])=>v!==undefined && v!=="any" && v!=="" && v!==false && !(Array.isArray(v)&&!v.length)));
describe("model fills unused fields",()=>{
  for(const [name,required,filled] of cases) it(name,()=>{
    const schema=toolByName(name)!.schema;
    const json=z.toJSONSchema(schema) as {properties:Record<string,{enum?:string[]}>};
    for(const [k,v] of Object.entries(filled)) if(v==="auto" || v==="any") expect(json.properties[k].enum?.[0]).toBe(v);
    expect(meaningful(schema.parse({...required,...filled}) as object)).toEqual(meaningful(schema.parse(required) as object));
  });
  it("ignores unused grouping and sorting settings without dropping filters for zero",()=>{
    const q=toolByName("query_data")!.schema.parse({dataset:"fees",group_by:[{column:"batch",period:"auto"}],
      filters:[{column:"balance",op:"is",value:0}],sort:{column:"batch",direction:"auto"}});
    expect(q).toMatchObject({filters:[{value:0}],group_by:[{column:"batch",period:undefined}],sort:{direction:undefined}});
  });
  it("ignores a blank sort column in a chart or a list",()=>{
    const sort={column:"",direction:"asc"};
    expect(toolByName("query_data")!.schema.parse({dataset:"students",sort})).toMatchObject({sort:undefined});
    expect(toolByName("make_chart")!.schema.parse({ref:"R1",values:["paid"],label:"batch",kind:"bar",sort})).toMatchObject({sort:undefined});
  });
  for(const [name,values,fill] of [
    ["save_batch",{batch:"X"},{capacity:0,teachers:[]}],["edit_staff",{staff:"X"},{branches:[]}],
    ["edit_test",{test:"X"},{minutes:0}],["live_class",{operation:"open"},{provider:"auto"}],
    ["order_status",{order:"X",status:"Ready"},{mode:"auto"}],["cancel_classes",{date:"2026-12-30"},{reason:"auto"}],
    ["edit_product",{product:"X"},{price:0,mrp:0,stock:0}]
  ] as const) it("do_action "+name,()=>{
    const schema=actions.find(x=>x.name===name)!.schema;
    expect(schema.parse({...values,...fill})).toEqual(schema.parse(values));
    expect(()=>z.toJSONSchema(schema)).not.toThrow();
  });
});
