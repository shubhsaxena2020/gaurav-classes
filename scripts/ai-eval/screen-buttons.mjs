import { readdirSync, readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from "node:fs";

// New chat removes old controls. Replay recorded answers in the real client.
// Exports and navigation hit the pilot. For choices verify the outbound text only.
export async function buttons(p,role,dir,base) {
  const names=readdirSync(dir).filter(n=>n.startsWith(role+"-")&&/-\d.json$/.test(n));
  p.setDefaultTimeout(15000);
  mkdirSync(dir+"../buttons",{recursive:true});
  await p.context().grantPermissions(["clipboard-read","clipboard-write"],{origin:base});
  await p.addInitScript(()=>{window.print=()=>{
    window.printed=!!document.querySelector(".assistant-print");
    window.dispatchEvent(new Event("afterprint"));
  }});
  await p.reload({timeout:30000});
  let row, sent;
  await p.route("**/api/assistant/turn",async route=>{
    sent=route.request().postDataJSON().text;
    const events=[{type:"text",text:row.text},...row.cards.map(card=>({type:"card",card})),
      {type:"suggestions",items:row.suggestions},{type:"done",outcome:"answer",cards:row.cards}];
    await route.fulfill({contentType:"application/x-ndjson",body:events.map(x=>JSON.stringify(x)).join("\n")+"\n"});
  });
  if(role==="owner"){
    row={text:JSON.parse(readFileSync(dir+"../initial/5.json","utf8")).answer,cards:[],suggestions:[]};
    await p.getByTestId("assistant-input").fill("Review the recorded percentage handout");
    await p.getByTestId("assistant-send").click({timeout:45000});
    await p.getByTestId("assistant-send").waitFor();
    await p.getByTestId("assistant-reply").last().screenshot({path:dir+"../formula.png",timeout:15000}).catch(()=>{});
  }
  const last=p.getByTestId("assistant-reply").last();
  for(const name of names) {
    row=JSON.parse(readFileSync(dir+name,"utf8"));
    const out=dir+"../buttons/"+name;
    const prior=existsSync(out)?JSON.parse(readFileSync(out,"utf8")):[];
    const retry=a=>a.ok===null||["no download","no page","no submission"].includes(a.detail)||!rightFormat(a.label,a.detail);
    if(prior.length&&!prior.some(retry))continue;
    const results=[];
    const choices=row.cards.flatMap(c=>c.type==="choices"?c.options:[]);
    try{
      await p.setViewportSize({width:row.width,height:850});
      await p.getByTestId("assistant-input").fill(row.say);
      const ready=p.waitForResponse(r=>r.url().endsWith("/assistant/turn")).catch(()=>null);
      await p.getByTestId("assistant-send").click();
      await ready;
      await p.getByTestId("assistant-send").waitFor();
      const counts=new Map();
      for(const {label,href,disabled} of row.controls.sort((a,b)=>Number(!!a.href)-Number(!!b.href))){
        if(disabled||/^(Worked for|Working|Stopped|Confirm|Cancel|Retry)/i.test(label))continue;
        const k=counts.get(label)??0;
        counts.set(label,k+1);
        const old=prior.filter(a=>a.label===label)[k];
        if(old&&!retry(old)){results.push(old);continue}
        const el=last.getByRole("button",{name:label==="Live"?"Live updates":label,exact:true}).nth(k);
        const record=(ok,detail)=>results.push({label,ok,detail});
        try {
          if(href?.startsWith("/")&&!href.startsWith("//")){
            const target=new URL(href,base).pathname;
            try{
              await last.locator('a[href="'+href+'"]').first().click({timeout:6000});
              await p.waitForURL(url=>url.pathname===target,{timeout:25000});
              record(true,target);
            }finally{
              if(new URL(p.url()).pathname!=="/assistant")await p.goto(base+"/assistant",{timeout:35000});
            }
          }else if(/^(PDF|Excel|Word|PowerPoint|Download.*)$/.test(label)){
            const got=p.waitForEvent("download",{predicate:file=>rightFormat(label,file.suggestedFilename()),timeout:30000}).catch(()=>null);
            await el.click({timeout:12000});
            const failed=last.getByRole("alert").first().waitFor({timeout:30000}).then(()=>null,()=>null);
            const file=await Promise.race([got,failed]);
            if(file){
              const size=statSync(await file.path()).size;
              record(size>0,file.suggestedFilename()+" ("+size+" bytes)");
              await file.delete();
            }else {
              const reason=(await last.getByRole("alert").allInnerTexts()).join(" ")||(await last.getByRole("status").allInnerTexts()).join(" ")||"no download";
              record(false,reason);
              if(label==="Download"||row.id==="owner-01-1")
                await p.screenshot({path:dir+"../buttons/"+row.id+"-"+label+".png"});
            }
          }else if(/^Print/.test(label)){
            await p.evaluate(()=>{window.printed=false});
            await el.click();
            record(await p.evaluate(()=>window.printed),"print sheet and print request");
          }else if(label==="Live"||label==="Table"){
            await el.click();
            const changed=last.getByText(label==="Live"?"Paused":"Chart",{exact:true}).first();
            await changed.waitFor({timeout:1800});
            record(true,await changed.innerText());
            await changed.click();
          }else if(label==="Copy"){
            await el.click();
            record(await last.getByText("Copied",{exact:true}).waitFor({timeout:1500}).then(()=>true,()=>false),"clipboard feedback");
          }else if(choices.includes(label)||row.suggestions.includes(label)){
            sent=null;
            const done=p.waitForResponse(r=>r.url().endsWith("/assistant/turn")).catch(()=>null);
            await el.click();
            await done;
            await p.getByTestId("assistant-send").waitFor();
            record(sent===label,sent??"no submission");
          }else record(null,"not exercised");
        }catch(e){record(null,e.name+" "+e.message.split("\n")[0].slice(0,90))}
      }
      writeFileSync(out,JSON.stringify(results,null,2));
      console.log(row.id,results.length,results.filter(x=>!x.ok).length);
    }catch(e){console.log(row.id,e.message.split("\n")[0]);await p.reload({timeout:25000})}
  }
}
function rightFormat(label,detail){
  const extension={PDF:".pdf",Excel:".xlsx",Word:".docx",PowerPoint:".pptx","Download CSV":".csv"}[label];
  return !extension||!(/\.(pdf|xlsx|docx|pptx|csv)\b/i.test(detail))||detail.toLowerCase().includes(extension);
}
