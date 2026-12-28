// Synthetic pages only. Draw each test page in a real canvas so Windows fonts and Hindi shaping are available.
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";

const dir = "../gc-logs/web-round5/photos/";
const fixtures = {
  handwriting: ["Maths practice", "Find 15% of 840", "Show your steps."],
  rotated: ["Railway practice", "A train covers 225 km in 3 hours.", "Find its speed in km/h."],
  shadow: ["Library register", "Blue atlas   17 copies", "Green atlas   29 copies"],
  faint: ["Science quiz", "Water boils at 100 C at sea level.", "Lesson 12"],
  paper: ["SSC CGL Morning", "Maths practice",
    "1. What is 20% of 350?", "A) 60     B) 70     C) 75     D) 80",
    "2. What is 144 divided by 12?", "A) 10     B) 11     C) 12     D) 14",
    "3. Solve 2x + 6 = 20.", "A) 7       B) 10     C) 13     D) 14"],
  marks: ["SSC CGL Morning", "Maths quiz     Marks out of 25", "Aditi Tiwari     19", "Nisha Yadav     22", "Aditi     16"],
  receipt: ["Sample fee receipt", "Receipt GC-471", "Aditi Tiwari", "Paid INR 2,350 by UPI", "Balance INR 650"],
  schedule: ["Monday timetable", "06:00   Maths       Room 2", "07:30   English     Room 4", "09:00   Reasoning   Room 1"],
  hindi: ["गणित अभ्यास", "प्रश्न १", "36 + 48 = ?"],
  blurred: ["Exercise 8", "Compute 738 + 251."],
};
mkdirSync(dir,{recursive:true});
const browser = await chromium.launch({channel:"chrome",args:["--use-angle=d3d11","--enable-gpu","--ignore-gpu-blocklist","--enable-gpu-rasterization"]});
try {
  const page = await browser.newPage();
  for (const [id,lines] of Object.entries(fixtures)) {
    const url=await page.evaluate(({id,lines})=>{
      const c=document.createElement("canvas");
      c.width=1120;
      c.height=200+lines.length*88;
      const ctx=c.getContext("2d");
      ctx.fillStyle="#faf9f5";
      ctx.fillRect(0,0,c.width,c.height);
      if(id==="rotated"){ctx.translate(80,0);ctx.rotate(0.11)}
      for(const [i,line] of lines.entries()){
        ctx.font=(i ? "42px " : "bold 48px ")+(id==="handwriting" ? "'Segoe Print'" : id==="hindi" ? "'Nirmala UI'" : "Arial");
        ctx.fillStyle=id==="faint"?"#d5d3d1":"#14223c";
        ctx.filter=id==="blurred"&&i===1 ? "blur(28px)" : "none";
        ctx.fillText(line,82,108+i*88);
      }
      if(id==="shadow"){
        const g=ctx.createLinearGradient(190,0,750,370);
        g.addColorStop(0,"#0000");g.addColorStop(.5,"#101020aa");g.addColorStop(1,"#0000");
        ctx.fillStyle=g;ctx.fillRect(0,0,c.width,c.height);
      }
      return c.toDataURL();
    },{id,lines});
    writeFileSync(dir+id+".png",Buffer.from(url.split(",")[1],"base64"));
  }
  writeFileSync(dir+"expected.json",JSON.stringify(fixtures,null,2));
} finally { await browser.close() }
