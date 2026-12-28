// Local exam pilot only. This runner only submits through the actual assistant UI.
import { chromium } from "playwright";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import { measureGaps, prioritizeRunner } from "./timing.mjs";

prioritizeRunner();
const eighth = process.env.WEB_EXAM==="8";
const root = eighth?"../gc-logs/web-round8/":"../gc-logs/web-round6/";
const read = name => JSON.parse(readFileSync(root+name+".json","utf8"));
const save = (name,value) => writeFileSync(root+name+".json",JSON.stringify(value,null,2));
const base = "http://127.0.0.1:"+Number(read("server").port);
const accounts = {owner:"super_admin",reception:"branch_admin",teacher:"teacher",student:"student",parent:"parent"};
const mode = process.argv[2] ?? "setup";
const dir = mode+"/";
mkdirSync(root+dir,{recursive:true});
mkdirSync(root+"downloads/",{recursive:true});
const browser = await chromium.launch({channel:"chrome",args:["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--enable-gpu-rasterization"]});
async function login(role) {
  const p=await browser.newPage({viewport:{width:1366,height:860},acceptDownloads:true});
  p.setDefaultTimeout(25000);
  await p.goto(base+"/demo",{waitUntil:"domcontentloaded",timeout:90000});
  const code=p.locator("[name=code]");
  await code.fill("local-sample-only");
  await code.press("Enter",{timeout:100000});
  const login=p.locator("button[value="+accounts[role]+"]");
  await login.waitFor({timeout:100000});
  const ready=p.waitForResponse(r=>r.request().method()==="POST"&&r.url().endsWith("/demo"),{timeout:90000});
  await login.click();
  await (await ready).finished();
  await p.goto(base+"/assistant",{waitUntil:"domcontentloaded",timeout:90000}).catch(async e=>{
    if(!eighth||!e.message.includes("ERR_ABORTED"))throw e;
    await delay(750);
    await p.goto(base+"/assistant",{waitUntil:"domcontentloaded",timeout:45000});
  });
  await p.getByTestId("assistant-input").waitFor({timeout:60000});
  await p.waitForFunction(()=>Array.from(document.querySelectorAll("button")).some(b=>b.textContent.includes("Past chats")&&!b.disabled));
  await p.getByText("Opening chat…",{exact:true}).waitFor({state:"hidden"});
  return p;
}
async function snapshot(id) {
  const name="snapshot-"+id;
  if(!existsSync(root+name+".json"))writeFileSync(root+name+".ask","");
  for(let i=0;i<180;i++){
    if(existsSync(root+name+".json"))return read(name);
    await delay(260);
  }
  throw Error("No database snapshot "+name);
}
async function fresh(p) {
  const b=p.getByRole("button",{name:"New chat",exact:true});
  if(eighth)await p.waitForFunction(()=>Array.from(document.querySelectorAll("button")).some(b=>b.textContent.includes("Past chats")&&!b.disabled));
  if(await b.isEnabled()){
    await b.click();
    if(eighth)await p.getByTestId("assistant-user-msg").first().waitFor({state:"hidden",timeout:3500}).catch(async()=>{
      if(await b.isEnabled())await b.click();
    });
    await p.getByTestId("assistant-user-msg").first().waitFor({state:"hidden"});
    await p.getByText("Opening chat…",{exact:true}).waitFor({state:"hidden"});
  }
}
async function turn(p,id,question,file) {
  const input=p.getByTestId("assistant-input");
  await p.getByTestId("assistant-send").waitFor({timeout:280000});
  if(file){
    if(file.path)await p.locator("input[type=file]").first().setInputFiles(root+file.path);
    else {
    const photo=file.kind==="photo";
    const buffer=photo ? await sharp(Buffer.from('<svg width="1000" height="240"><rect width="100%" height="100%" fill="white"/><text x="28" y="93" font-size="28">'+file.text+'</text></svg>')).png().toBuffer() : Buffer.from(file.text);
    await p.locator("input[type=file]").first().setInputFiles({name:photo?"note.png":"note.txt",mimeType:photo?"image/png":"text/plain",buffer});
    }
  }
  const send=p.getByTestId("assistant-send");
  for(let i=0;i<30;i++){
    if(await input.inputValue()!==question)await input.fill(question);
    await delay(220);
    if(await send.isEnabled()&&await input.inputValue()===question)break;
  }
  const response=p.waitForResponse(r=>r.url()===base+"/api/assistant/turn",{timeout:90000});
  const end=measureGaps(),start=Date.now();
  await send.click();
  const r=await response;
  await send.or(p.getByTestId("assistant-confirm")).first().waitFor({timeout:280000});
  const reply=p.getByTestId("assistant-reply").last();
  if(eighth)await reply.getByText(/Opening (preview|card)…/).first().waitFor({state:"hidden",timeout:12000});
  const ms=Date.now()-start, timing=end();
  const visible=await reply.innerText({timeout:3500}).catch(()=>"");
  const links=await reply.locator("a").evaluateAll(nodes=>nodes.map(a=>a.href));
  const row={id,question,ms,...timing,status:r.status(),visible,links};
  save(dir+id,row);
  console.log(id,r.status(),ms,visible.replace(/\s+/g," ").slice(0,58));
  if(!r.ok()||/reached the hourly limit/.test(visible))throw Error("Stopped at "+id+" HTTP "+r.status());
  if(!eighth&&(id.endsWith("-01")||await reply.getByTestId("assistant-preview").count()||mode.startsWith("research")||file||mode==="privacy"&&id.endsWith("-20")))
    await p.screenshot({path:root+dir+id+".png",timeout:15000}).catch(()=>{});
  return row;
}
async function download(p,row) {
  row.downloads=[];
  const reply=p.getByTestId("assistant-reply").last();
  const links=reply.getByRole("link",{name:"Download",exact:true}).or(reply.getByRole("button",{name:"Download",exact:true}));
  for(let i=0;i<Math.min(3,await links.count());i++){
    const ready=p.waitForEvent("download",{timeout:15000}).catch(()=>null);
    await links.nth(i).click({timeout:5000}).catch(()=>{});
    const file=await ready;
    if(!file||await file.failure())continue;
    const ext=file.suggestedFilename().split(".").pop();
    if(!/^(pdf|xlsx|docx|pptx|csv|zip|txt|png)$/.test(ext))continue;
    const name="downloads/"+row.id+"-"+i+"."+ext;
    await file.saveAs(root+name);
    row.downloads.push(name);
  }
  save(dir+row.id,row);
}
async function run(role,items) {
  const p=await login(role);
  try{
    if(mode==="setup"){
      if(!eighth)await p.screenshot({path:root+"setup.png"});
      const db=await snapshot(eighth&&process.env.SEED_CHECK||"start");
      console.log("sample",db.students.length,db.batches.length,db.available.filter(n=>n.includes("request")));
      return;
    }
    for(const item of items){
      const {id,question,formats,file}=item;
      const prior=existsSync(root+dir+id+".json")?read(dir+id):null;
      const changing=mode==="changes"||mode==="recheck"||mode==="repeat";
      const reverseOnly=changing&&prior?.single&&!existsSync(root+dir+id+"-reverse.json");
      if(prior&&!reverseOnly&&(!formats||existsSync(root+dir+id+"-slides.json"))&&(!item.follow||existsSync(root+dir+id+"-next.json")))continue;
      await fresh(p);
      const resume=reverseOnly||mode==="retry"||prior&&(formats||item.follow);
      if(resume&&mode!=="retry"&&process.env.REPLAY_ANCHOR==="1"){
        await turn(p,id+"-anchor",question);
      }else if(resume||item.history){
        await p.getByRole("button",{name:"Past chats",exact:true}).click();
        const titles=p.getByRole("dialog").locator("li button:first-child");
        const pick=resume&&!(eighth&&reverseOnly)?titles.filter({hasText:(item.origin??question).slice(0,37)}):titles;
        await pick.first().click();
        await p.getByTestId("assistant-user-msg").first().waitFor();
        await p.getByText("Opening chat…",{exact:true}).waitFor({state:"hidden"});
        if(item.history)save(dir+role+"-history",{restored:await p.getByTestId("assistant-user-msg").first().innerText()});
      }
      if(changing){
        const {exercise}=await import("./six-check.mjs");
        await exercise(p,item,turn,snapshot,(id,r)=>save(dir+id,r),prior,eighth&&!resume?fresh:null);
        continue;
      }
      if(!resume||mode==="retry"){
        const row=await turn(p,id,question,file);
        if(await p.getByTestId("assistant-reply").last().getByTestId("assistant-file").count())await download(p,row);
      }
      if(item.follow){
        const row=await turn(p,id+"-next",item.follow);
        await download(p,row);
      }
      if(formats) for(const [ext,say] of [["pdf","make that a PDF"],["xlsx","as Excel"],["slides","as slides"]]){
        if(existsSync(root+dir+id+"-"+ext+".json"))continue;
        const follow=await turn(p,id+"-"+ext,say);
        await download(p,follow);
      }
    }
  }catch(e){
    console.log(role,e.message.slice(0,145));
    await p.screenshot({path:root+dir+role+"-error.png"}).catch(()=>{});
    throw e;
  }finally{await p.context().close()}
}
try{
  const cases=mode==="setup"?[]:mode==="recheck"?read("key-changes").filter(c=>{
    if(c.kind!=="leave")return false;
    const prior=read("changes/"+c.id);
    return prior.decision==="cancel"&&!prior.audit.length&&prior.confirmCount===0;
  }).map(c=>({...c,id:c.id+"-recheck"})):mode==="retry"?read("key-questions").filter(c=>c.formats).flatMap(c=>
    ["pdf","xlsx","slides"].flatMap(kind=>{
      const id=c.id+"-"+kind;
      if(!existsSync(root+"questions/"+id+".json")||read("questions/"+id).downloads?.length)return [];
      return [{role:c.role,id:"retry-"+id,origin:c.question,question:read("questions/"+id).question}];
    })):read("key-"+(mode==="research2"?"research":mode));
  const queue=process.argv.length>3?process.argv.slice(3):mode==="setup"?["owner"]:[...new Set(cases.map(c=>c.role))];
  if(eighth&&process.argv.length===3)queue.reverse();
  const errors=[];
  await Promise.all(Array.from({length:Math.min(3,queue.length)},async()=>{
    for(let i=0;i<5&&queue.length;i++){
      const role=queue.shift();
      const selected=cases.filter(c=>c.role===role);
      try{await run(role,eighth&&mode==="study"&&process.env.STUDY_PART==="first"?selected.slice(0,36):selected)}catch(e){errors.push(role);console.log("ERROR",role,e.message.slice(0,130))}
    }
  }));
  if(errors.length)process.exitCode=1;
}finally{await browser.close()}
