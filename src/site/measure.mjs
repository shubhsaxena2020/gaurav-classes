import { chromium } from "playwright";
import { gzipSync } from "node:zlib";

const browser = await chromium.launch({channel:"chrome",args:["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--enable-gpu-rasterization"]});
try {
  const phone = process.argv[2] === "phone";
  const page = await browser.newPage({viewport:phone?{width:390,height:844}:{width:1440,height:900}, isMobile:phone, hasTouch:phone});
  const cdp=await page.context().newCDPSession(page);
  const sizes=new Map();
  if(process.argv.includes("profile"))await page.addInitScript(()=>{
    window.renders=[];
    const raf=window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame=cb=>raf(t=>{
      const start=performance.now();
      cb(t);
      const cost=performance.now()-start;
      if(cost>2)window.renders.push({cost:Math.round(cost),at:scrollY});
    });
  });
  page.on("pageerror",e=>console.log(e.message));
  page.on("response",res=>{
    if(res.request().resourceType()==="script")sizes.set(res.url(),res.body().then(data=>gzipSync(data).length).catch(()=>0));
  });
  await page.goto("http://localhost:3311/",{waitUntil:"domcontentloaded"});
  await page.locator("canvas[data-ready]").waitFor({timeout:12000});
  await page.waitForTimeout(2000);
  const metrics=await page.evaluate(()=>{
    const start=performance.getEntriesByName("omr-load-3d")[0].startTime;
    const ready=performance.getEntriesByName("omr-ready")[0].startTime;
    const assets=performance.getEntriesByType("resource");
    return {start,ready,firstPaint:performance.getEntriesByName("first-contentful-paint")[0]?.startTime,
      before:assets.filter(r=>r.startTime<start).map(r=>r.name),
      bytes:assets.reduce((n,r)=>n+r.encodedBodySize,performance.getEntriesByType("navigation")[0].encodedBodySize)};
  });
  let pre3d=0,all=0;
  for(const [url,bytes] of sizes){
    if(metrics.before.includes(url))pre3d+=await bytes;
    all+=await bytes;
  }
  console.log({phone,pre3dGzip:pre3d,allScriptsGzip:all,firstSceneBytes:metrics.bytes,
    start:metrics.start,ready:metrics.ready,firstPaint:metrics.firstPaint});
  if(phone)await cdp.send("Emulation.setCPUThrottlingRate",{rate:4});
  if(process.argv.includes("profile"))console.log("idle baseline",await page.evaluate(async()=>{
    const start=performance.now();
    let count=0;
    for(;count<500 && performance.now()-start<2400;count++)await new Promise(requestAnimationFrame);
    return 1000*count/(performance.now()-start);
  }));
  for(let pass=0;pass<2;pass++){
    await page.evaluate(()=>scrollTo(0,0));
    await page.waitForTimeout(500);
    console.log("pass",pass+1,await page.evaluate(async()=>{
    const gl=document.querySelector("canvas").getContext("webgl2");
    const ext=gl.getExtension("WEBGL_debug_renderer_info");
    const gpu=ext&&gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    const max=document.documentElement.scrollHeight-innerHeight;
    const times=[];
    const bins=Array(8).fill(0);
    const starts=[...document.querySelectorAll('main section')].map(s=>s.offsetTop);
    let start;
    await new Promise(resolve=>{
      function next(t){
        start??=t;
        times.push(t);
        bins[Math.max(0,starts.findLastIndex(v=>v<=scrollY))]++;
        const p=Math.min(1,(t-start)/12000);
        scrollTo(0,p*max);
        if(p<1 && times.length<4000)requestAnimationFrame(next);
        else resolve();
      }
      requestAnimationFrame(next);
    });
    const gaps=times.slice(1).map((t,i)=>t-times[i]).sort((a,b)=>a-b);
    return {gpu,max,bins,slowest:window.renders?.sort((a,b)=>b.cost-a.cost).slice(0,5),end:scrollY,frames:gaps.length,fps:1000*gaps.length/(times.at(-1)-start),p95:gaps[Math.floor(gaps.length*.95)],slow:gaps.filter(t=>t>50).length};
    }));
  }
}finally{await browser.close()}
