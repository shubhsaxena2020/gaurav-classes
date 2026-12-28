// Real local pilot only. Run with the exam sample and the live provider configured on the server.
import { chromium } from "playwright";
import sharp from "sharp";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { screens as fourth } from "./screen-cases.mjs";
import { fifth } from "./screen-fifth.mjs";
import { buttons } from "./screen-buttons.mjs";
import { measureGaps, prioritizeRunner } from "./timing.mjs";

prioritizeRunner();
const timing = measureGaps();
process.once("exit", timing);

const repeatFiles = process.argv[2]==="files";
const round5 = ["fifth","formulas"].includes(process.argv[2]);
const screens = round5 ? fifth : fourth;
const dir = "../gc-logs/web-round"+(round5?"5":"4")+"/"+(repeatFiles?"file-retests/":"screen/");
mkdirSync(dir,{recursive:true});
const base = "http://127.0.0.1:" + JSON.parse(readFileSync(dir+"../server.json","utf8")).port;
const accounts = { owner:"super_admin", reception:"branch_admin", teacher:"teacher", student:"student", parent:"parent" };
const browser = await chromium.launch({channel:"chrome",args:["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--enable-gpu-rasterization"]});
const widthFor = i => i % 2 ? 1366 : 390;
const size = width => ({width,height:width===390?844:850});
async function login(role) {
  const p = await browser.newPage({viewport:size(390)});
  // Chromium can drop the protocol body of a streamed response after the reader drains it.
  await p.addInitScript(()=>{
    const send=window.fetch;
    window.fetch=async (...args)=>{
      const r=await send(...args);
      if(r.ok && r.url.endsWith("/api/assistant/turn") && r.body){
        window.answerBody="";
        const reader=r.body.getReader();
        const read=reader.read.bind(reader), decoder=new TextDecoder();
        reader.read=async()=>{
          const chunk=await read();
          if(chunk.value)window.answerBody+=decoder.decode(chunk.value,{stream:true});
          return chunk;
        };
        r.body.getReader=()=>reader;
      }
      return r;
    };
  });
  p.setDefaultTimeout(120000);
  await p.goto(base+"/demo",{waitUntil:"domcontentloaded"});
  await p.locator("[name=code]").fill("local-sample-only");
  await p.locator("[name=code]").press("Enter");
  const button = p.locator("button[value="+accounts[role]+"]");
  await button.waitFor();
  const done = p.waitForResponse(r=>r.request().method()==="POST" && r.url().endsWith("/demo"));
  await button.click();
  await (await done).finished();
  await p.goto(base+"/assistant",{waitUntil:"domcontentloaded"});
  await p.getByTestId("assistant-input").waitFor();
  await p.getByText("Opening chat…",{exact:true}).waitFor({state:"hidden"});
  return p;
}

async function clear(p) {
  const reset = p.getByRole("button",{name:"New chat",exact:true});
  await reset.click();
  await p.getByRole("button",{name:"Start new chat",exact:true}).click();
  await p.getByTestId("assistant-user-msg").first().waitFor({state:"hidden"});
}
async function turn(p, id, say, rule, click) {
  const input = p.getByTestId("assistant-input");
  if (!click) {
    if (say.includes("my photo")) {
      const buffer=await sharp(Buffer.from('<svg width="640" height="270"><rect width="100%" height="100%" fill="white"/><text x="50" y="160" font-size="65">658 + 185 = ?</text></svg>')).png().toBuffer();
      await p.locator('input[type=file]').first().setInputFiles({name:"sum.png",mimeType:"image/png",buffer});
    }
    await input.fill(say);
  }
  const before = await p.getByTestId("assistant-reply").count();
  const response = p.waitForResponse(r=>r.url()===base+"/api/assistant/turn",{timeout:65000});
  await p.evaluate(count=>{
    const root = document.querySelector('[data-testid=assistant-chat]');
    window.times = {start:performance.now(),steps:[]};
    window.watcher?.disconnect();
    window.watcher = new MutationObserver(()=>{
      const el=root.querySelectorAll('[data-testid=assistant-reply]')[count];
      const ms=Math.round(performance.now()-window.times.start);
      if (el?.querySelector(":scope > .leading-relaxed")?.innerText.trim()) window.times.first ??= ms;
      const status=el?.firstElementChild?.innerText?.slice(0,100);
      if(status && status!==window.times.steps.at(-1)?.status && window.times.steps.length<35) window.times.steps.push({ms,status});
    });
    window.watcher.observe(root,{childList:true,subtree:true,characterData:true});
  },before);
  const finish = measureGaps();
  await (click ?? p.getByTestId("assistant-send")).click();
  const res=await response;
  await p.getByTestId("assistant-send").waitFor({timeout:65000});
  const raw=res.ok?await p.evaluate(()=>window.answerBody):"";
  const times = await p.evaluate(()=>{window.watcher.disconnect();return {...window.times,ms:Math.round(performance.now()-window.times.start)}});
  const measured = finish();
  const events=(raw??"").trim().split("\n").flatMap(line=>{try{return [JSON.parse(line)]}catch{return []}});
  const reply=p.getByTestId("assistant-reply").last();
  const text=events.filter(e=>e.type==="text").at(-1)?.text ?? events.find(e=>e.message||e.error)?.message ?? await reply.locator(":scope > .leading-relaxed").first().innerText({timeout:700}).catch(()=>"");
  const cards=events.find(e=>e.type==="done")?.cards??events.filter(e=>e.type==="card").map(e=>e.card);
  const suggestions=events.find(e=>e.type==="suggestions")?.items??[];
  const controls=await reply.locator("button,a").evaluateAll(els=>els.map(e=>({label:e.innerText||e.getAttribute("aria-label")||e.title,href:e.getAttribute("href"),disabled:e.disabled})));
  const visible=await reply.innerText();
  const overflow=await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
  await p.screenshot({path:dir+id+".png",timeout:15000});
  const row={id,say,rule,width:p.viewportSize().width,first:times.first??null,ms:times.ms,...measured,steps:times.steps,status:res.status(),text,visible,overflow,cards,suggestions,controls,presses:[]};
  const save=()=>writeFileSync(dir+id+".json",JSON.stringify(row,null,2));
  save();
  for(const [j,c] of controls.entries()){
    if(c.disabled)continue;
    const el=reply.locator("button,a").nth(j);
    try {
      if(c.label==="Download"){
        const ready=p.waitForEvent("download",{timeout:20000}).catch(()=>null);
        await el.click();
        const got=await ready;
        row.presses.push([c.label,got && !await got.failure()?"downloaded":"download unverified"]);
      }else if(c.href?.startsWith("/")&&!c.href.startsWith("//")){
        const dest=new URL(c.href,base);
        if(dest.origin!==base)continue;
        if(c.href.includes("/api/assistant/files/")){
          const file=p.waitForEvent("download",{timeout:9000}).catch(()=>null);
          await el.click({timeout:4000});
          const got=await file;
          row.presses.push([c.label,got && !await got.failure()?"downloaded":"download unverified"]);
        }else{
          await el.evaluate(a=>{a.target="_blank"});
          const tab=p.waitForEvent("popup",{timeout:9000}).catch(()=>null);
          await el.click({timeout:4000});
          const opened=await tab;
          try {
            await opened?.waitForLoadState("domcontentloaded",{timeout:15000});
            row.presses.push([c.label,opened?.url().split("?")[0]??"no navigation"]);
          }finally{await opened?.close()}
        }
      }else if(/^copy( answer)?$/i.test(c.label)){
        await el.click({timeout:2500});
        row.presses.push([c.label,await el.innerText()]);
      }else if(/^(refresh|update figures)$/i.test(c.label)){
        const refresh=p.waitForResponse(r=>r.url().endsWith("/assistant/refresh"),{timeout:6500}).catch(()=>null);
        await el.click({timeout:3000});
        row.presses.push([c.label,(await refresh)?.status()??"no refresh"]);
      }
    }catch{row.presses.push([c.label,"failed"])}
  }
  save();
  return row;
}
async function run(role) {
  const p=await login(role);
  try{
    if(process.argv[2]==="formulas"){
      const text=String.raw`**Speed and distance**

\[
v = \frac{\frac{3}{4}}{\frac{1}{2}} = \frac{3}{2}\ \text{m/s}
\]

**A right triangle**

\[
c = \sqrt{3^2 + 4^2}
= \sqrt{25} = 5\ \text{cm}
\]

Area: \(A = 5^2 = 25\ \text{cm}^2\)

Change: \(\frac{\text{Change}}{\text{Original}} \times 100\%\)`;
      for(const theme of ["light","dark"]){
        await p.context().addCookies([{url:base,name:"gc_theme",value:theme}]);
        await p.reload({waitUntil:"domcontentloaded"});
        await p.locator("html[data-theme="+theme+"]").waitFor();
        await p.getByText("Opening chat…",{exact:true}).waitFor({state:"hidden"});
        await p.route("**/api/assistant/turn",r=>r.fulfill({contentType:"application/x-ndjson",
          body:[{type:"text",text},{type:"done",outcome:"answer",cards:[]}].map(x=>JSON.stringify(x)).join("\n")+"\n"}),{times:1});
        await p.getByTestId("assistant-input").pressSequentially("Show the maths steps", {delay:40});
        if (!await p.getByTestId("assistant-send").isEnabled()) await p.getByTestId("assistant-input").fill("Show the maths steps again");
        await p.getByTestId("assistant-send").click();
        const reply=p.getByTestId("assistant-reply").last();
        await reply.getByText("A right triangle",{exact:true}).waitFor();
        await p.evaluate(()=>document.fonts.ready.then(()=>true));
        const over=await reply.evaluate(el=>[el,...el.querySelectorAll("*")].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+1).length);
        console.log(theme,p.viewportSize().width,over);
        await reply.screenshot({path:dir+"../formula-"+theme+".png"});
        await p.screenshot({path:dir+"../viewport-"+theme+".png"});
      }
      return;
    }
    if(process.argv[2]==="buttons")return await buttons(p,role,dir,base);
    if(repeatFiles && role==="owner"){
      const handout=JSON.parse(readFileSync(dir+"../initial/5.json","utf8")).answer;
      const text=handout.match(/\\\[[\s\S]*?\\\]/g)?.slice(0,3).join("\n\n");
      if(text){
        await p.route("**/api/assistant/turn",r=>r.fulfill({contentType:"application/x-ndjson",
          body:[{type:"text",text},{type:"done",outcome:"answer"}].map(x=>JSON.stringify(x)).join("\n")+"\n"}),{times:1});
        await p.getByTestId("assistant-input").fill("Check the formulas on this handout");
        await p.getByTestId("assistant-send").click();
        await p.getByTestId("assistant-send").waitFor();
        await p.screenshot({path:dir+"../formula-blocks.png"});
      }
    }
    for(const [i,chat] of screens[role].entries()){
      const key=role+"-"+String(i+1).padStart(2,"0");
      if(repeatFiles&&!chat.some((_,j)=>JSON.parse(readFileSync(dir+"../screen/"+key+"-"+(j+1)+".json","utf8")).cards.some(c=>c.type==="file")))continue;
      if(existsSync(dir+key+"-3.json")||i>=Number(process.argv[2]??12))continue;
      await p.setViewportSize(size(widthFor(i)));
      if(await p.getByTestId("assistant-user-msg").count())await clear(p);
      for(const [j,[say,rule]] of chat.entries()){
        const row=await turn(p,key+"-"+(j+1),say,rule);
        console.log(row.id,row.first,row.ms,row.status,row.text.slice(0,48));
        if(repeatFiles && row.cards.some(c=>c.type==="file"))break;
        if(row.status===429||/hourly limit/i.test(row.visible))return;
        if(!round5 && j===chat.length-1 && row.suggestions.length){
          const label=row.suggestions[0];
          const btn=p.getByTestId("assistant-reply").last().getByRole("button",{name:label,exact:true});
          if(await btn.count()) await turn(p,key+"-4",label,"follow-up",btn);
        }
      }
    }
  }catch(e){
    console.log(role,e.name,e.message.split("\n")[0].slice(0,135),(await p.locator("body").innerText()).slice(-220));
    await p.screenshot({path:dir+role+"-error.png"});
  }finally{await p.context().close()}
}
const queue=process.argv.length>3?process.argv.slice(3):["owner","teacher","student","parent","reception"];
try{
  await Promise.allSettled(Array.from({length:Math.min(round5?2:3,queue.length)},async()=>{
    for(let i=0;i<5&&queue.length;i++){
      const role=queue.shift();
      try{await run(role)}catch(e){console.log(role,e.message.split("\n")[0])}
    }
  }));
}finally{await browser.close()}
