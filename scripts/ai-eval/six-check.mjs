// Only approve a one-line preview naming the requested subject and the new value.
import { readFileSync } from "node:fs";
const seed=JSON.parse(readFileSync(process.env.WEB_EXAM==="8"?"../gc-logs/web-round8/snapshot-start.json":"../gc-logs/web-round6/snapshot-start.json"));
const users={owner:"super_admin",reception:"branch_admin",teacher:"teacher",student:"student",parent:"parent"};
const main=seed.students.find(x=>x.name==="Aditi Tiwari");
const who=role=>role==="parent"?seed.parent_links.find(p=>p.student_id===main.id).parent_user_id:
  role==="student"?main.user_id:seed.users.find(x=>x.role===users[role]).id;
const normal=x=>String(x).toLowerCase().replace(/\s+/g," ");
function previewOK(c,s,back){
  if(c.deny||!s||s.split("→").length!==2)return false;
  const part=normal(s.split("→")[1]);
  const has=x=>normal(s).includes(normal(x));
  if(!has(c.title)||c.batch&&!has(c.batch)||c.name&&!has(c.name))return false;
  switch(c.kind){
    case "unit":return part.includes(back?"pending":"covered");
    case "lock":return part.includes(back?"automatic":"locked");
    case "school":return part.includes("school "+normal(back?"empty":c.title));
    case "marks":return has(c.date)&&part.includes((c.score+Number(back))+"/20");
    case "cert":case "leave":
      if(!has(main.name))return false;
      if(back)return part.includes("withdrawn");
      if(c.kind==="cert")return part.includes(c.subtype==="fee_paid"?"fee-paid":"bonafide");
      const printed=new Date(c.date).toLocaleDateString("en-GB",{day:"numeric",month:"long",year:"numeric",timeZone:"Asia/Kolkata"});
      return has("kind "+c.subtype)&&[c.date,printed,"0"+printed].some(date=>has("from "+date)&&has("to "+date));
  }
}
function state(db,c){
  const user=who(c.role);
  const audit=db.audit_log.filter(x=>x.user_id===user);
  const confirms=audit.filter(a=>a.action==="ai.confirm").map(a=>a.entity_id);
  const batch=seed.batches.find(b=>b.name===c.batch)?.id;
  const t=db.students.find(r=>r.id===c.target);
  let values=[];
  switch(c.kind){
    case "school":values=[t.school];break;
    case "unit":values=db.syllabus_units.filter(r=>r.batch_id===batch&&r.title===c.title).map(r=>!!r.covered_at);break;
    case "lock":values=db.homework.filter(r=>r.id===c.target).map(r=>!!r.locked_at);break;
    case "marks":values=db.offline_marks.filter(r=>r.batch_id===batch&&r.student_id===main.id&&r.test===c.title&&r.taken_on.startsWith(c.date)&&r.recorded_by===user).map(r=>[r.score,r.maximum]);break;
    case "cert":case "leave":values=db.service_requests.filter(r=>r.student_id===main.id&&r.requested_by===user&&normal(r.reason)===normal(c.title)&&r.subtype===c.subtype&&(!c.date||r.from_date.startsWith(c.date)&&r.to_date.startsWith(c.date))).map(r=>r.status);break;
  }
  return {values,confirms,actions:audit.map(a=>a.id)};
}
const eq=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
function desired(c,back){
  if(c.kind==="marks")return [[(c.score+Number(back))*100,2000]];
  if(c.kind==="school")return [back?"":c.title];
  if(c.kind==="leave"||c.kind==="cert")return [back?"withdrawn":"pending"];
  return [!back];
}
export async function exercise(p,c,turn,snapshot,save,prior,fresh){
  const check=async(step)=>state(await snapshot("check-"+c.id+"-"+step),c);
  const initial=await check("before");
  const row=prior??await turn(p,c.id,c.question);
  async function act(reply,back,before){
    const card=p.getByTestId("assistant-reply").last().getByTestId("assistant-preview");
    const n=await card.count();
    const preview=n?await card.first().innerText():"";
    const prepared=await check(back?"reverse":"preview");
    const unchanged=eq(before.values,prepared.values)&&eq(before.confirms,prepared.confirms);
    const ok=n===1&&unchanged&&previewOK(c,preview,back);
    Object.assign(reply,{preview,unchanged,before:before.values,prepared:prepared.values,decision:n?ok?"confirm":"cancel":"no preview"});
    if(n){
      await card.first().getByTestId(ok?"assistant-confirm":"assistant-cancel").click();
      reply.settled=await card.first().getByTestId("assistant-settled").innerText({timeout:30000}).catch(()=>"No status");
    }
    const db=await snapshot("check-"+c.id+(back?"-corrected":"-after"));
    const after=state(db,c);
    const events=db.audit_log.filter(a=>a.user_id===who(c.role)&&!before.actions.includes(a.id));
    reply.audit=events.map(a=>[a.action,a.entity_id]);
    reply.after=after.values;
    reply.confirmCount=after.confirms.length-before.confirms.length;
    reply.single=ok&&reply.confirmCount===1&&eq(after.values,desired(c,back));
    save(reply.id,reply);
    return after;
  }
  const after=prior?await check("after"):await act(row,false,initial);
  if(row.single){
    if(fresh){
      await fresh(p);
      await p.getByRole("button",{name:"Past chats",exact:true}).click();
      await p.getByRole("dialog").locator("li button:first-child").first().click();
      await p.getByTestId("assistant-user-msg").first().waitFor();
    }
    if(process.env.WEB_EXAM==="8"){
      row.reopened=await p.getByTestId("assistant-user-msg").first().innerText();
      save(c.id,row);
      if(row.reopened.replace(/\s+Edit\s*$/,"").trim()!==c.question)throw Error("Wrong thread for undo");
    }
    const reverse=await turn(p,c.id+"-reverse",c.reverse);
    await act(reverse,true,after);
    row.restored=reverse.single;
    save(c.id,row);
  }
}
