import { chromium } from "playwright";
import sharp from "sharp";
const browser = await chromium.launch({channel:"chrome",args:["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--enable-gpu-rasterization"]});
const [version="v1",sizes="both",which="0",mode=""] = process.argv.slice(2);
const out = "../gc-logs/shots-site/";
sharp.concurrency(2);
const tiles=[];
try {
  for(const phone of [false,true]){
    const prefix=phone?"phone":"desktop";
    if(sizes!=="both" && sizes!=="review" && sizes!==prefix)continue;
    const page = await browser.newPage({viewport:phone?{width:390,height:844}:{width:1440,height:900}, isMobile:phone, hasTouch:phone, reducedMotion:mode==="reduce"?"reduce":"no-preference"});
    page.on("pageerror",e=>console.log(e.message.slice(0,800)));
    page.on("console",m=>{if(m.type()==="error" && mode!=="poster-only")console.log(m.text().slice(0,1300))});
    if(mode==="off")await page.addInitScript(()=>{const get=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(t,...args){return t==="webgl2"?null:get.call(this,t,...args)}});
    if(mode==="poster-only")await page.route("**/*",route=>route.request().resourceType()==="script"?route.abort():route.continue());
    await page.goto("http://localhost:3311/",{waitUntil:"domcontentloaded",timeout:45000});
    await page.addStyleTag({content:"nextjs-portal{display:none!important}"});
    await page.evaluate(()=>document.fonts.ready);
    if(!mode)await page.locator("canvas[data-ready]").waitFor({timeout:15000});
    await page.waitForTimeout(which.startsWith('0') ? 1450 : 220);
    const records=which.split(",").slice(0,16);
    for(const record of records){
      if(phone && sizes==="review" && record!==records.at(-1))continue;
      const [index,p="0",action]=record.split("-");
      const section=page.locator("main section").nth(+index);
      await section.evaluate((s,t)=>scrollTo(0,s.offsetTop+(s.offsetHeight-s.firstElementChild.offsetHeight)*Math.min(1,t)+Math.max(0,t-1)*innerHeight),+p);
      if(action==="flip"){
        await section.locator(".options button").nth(4).click();
        await section.locator(".deck").click();
        await page.waitForTimeout(1000);
      }
      if(action==="name"){await section.locator("input").fill("Sample Student");await page.waitForTimeout(800)}
      if(action==="play")await section.getByText("Start the round").click();
      if(action==="answer" || action==="right"){
        if(await section.getByText("Start the round").count())await section.getByText("Start the round").click();
        await page.keyboard.press(action==="answer"?"a":"b");
      }
      await page.waitForTimeout(version.startsWith("final-")?700:320);
      const file=out+version+"-"+prefix+"-"+record;
      await page.screenshot({path:file+".png",caret:"initial",timeout:8000});
      if(!phone)await sharp(file+".png").resize(960).jpeg({quality:88}).toFile(file+".jpg");
      tiles.push(await sharp(file+".png").resize({width:phone?(sizes==="phone"?254:180):608}).toBuffer());
      if(version==="poster" || version==="sundial"){
        await page.addStyleTag({content:".omr .rail,.omr .mast,.omr .frame>*:not(.art),.omr .art>* {visibility:hidden!important}"});
        const shot=await page.screenshot();
        const suffix=version==="sundial"?"day-"+records.indexOf(record):index;
        await sharp(shot).webp({quality:87}).toFile("public/site/"+prefix+"-"+suffix+".webp");
      }
    }
    await page.close();
  }
}finally{ await browser.close() }
if(tiles.length && tiles.length<=16){
  const columns=sizes==="phone"?4:2;
  const width=columns===4?264:618, height=columns===4?560:390;
  const rows=Math.ceil(tiles.length/columns);
  await sharp({create:{width:columns*width+10,height:height*rows+10,channels:3,background:"#18233c"}})
    .composite(tiles.map((input,i)=>({input,top:10+height*Math.floor(i/columns),left:10+i%columns*width})))
    .jpeg({quality:90}).toFile(out+version+"-review.jpg");
}
