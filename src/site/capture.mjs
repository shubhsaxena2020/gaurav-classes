import { chromium } from "playwright";
import sharp from "sharp";
sharp.concurrency(2);
const browser = await chromium.launch({channel:"chrome",args:["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--enable-gpu-rasterization"]});
const [role="student",port="3311",route] = process.argv.slice(2);
const baseURL="http://localhost:"+port;
try {
  const page = await browser.newPage({baseURL, viewport:{width:1180,height:738}});
  page.setDefaultTimeout(25000);
  await page.goto("/login");
  await page.getByRole("button",{name:new RegExp(role,"i")}).first().click();
  await page.locator("button[type=submit]").first().click();
  await page.waitForURL("**/home");
  await page.goto("/");
  console.log("redirect from signed-in /",page.url());
  for(const [name, url] of route?[[route==="/calendar/week"?"timetable":"live",route]]:role==="student"?[["home","/home"],["fees","/learn/fees"]]:[["parent","/home"]]){
    await page.goto(url);
    if(name==="live") await page.getByText(/Which is 65/).first().waitFor();
    console.log(name,page.url());
    for(const [device,width,height] of [["wide",1280,800],["small",390,844]]){
      await page.setViewportSize({width,height});
      if(name==="fees" && device==="wide")await page.evaluate(()=>{document.body.style.zoom="1.25"});else await page.evaluate(()=>{document.body.style.zoom=""});
      await page.addStyleTag({content:"nextjs-portal{display:none!important}"});
      await page.evaluate(()=>document.fonts.ready);
      await page.waitForTimeout(350);
      await sharp(await page.screenshot()).webp({quality:91}).toFile("../gc-logs/shots-site/"+name+"-"+device+".webp");
    }
  }
}finally{await browser.close()}
