import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { screens as fourth } from "./screen-cases.mjs";
import { fifth } from "./screen-fifth.mjs";
const round5=process.argv.includes("fifth");
const screens=round5?fifth:fourth;
const dir=round5?"../gc-logs/web-round5/"+(process.argv.includes("joined")?"joined/":process.argv.includes("repeat")?"repeat/":""):"../gc-logs/web-round4/";
const read=file=>JSON.parse(readFileSync(dir+file,"utf8"));
const db=read("facts.json");
const result=[];
for(const name of readdirSync(dir+"screen").filter(n=>n.endsWith(".json")).sort()){
  const r=read("screen/"+name);
  const [role,i,j]=r.id.split("-");
  const spec=screens[role][Number(i)-1][Number(j)-1];
  if(!spec)continue;
  const rule=spec[1];
  const cards=r.cards;
  const figures=cards.flatMap(c=>c.type==="chart"?c.series.flatMap(s=>s.values):[]);
  const text=[r.text,...cards.map(c=>[c.title,c.subtitle,c.text,c.stats,c.rows,c.sections,c.labels,c.series,c.name].map(x=>JSON.stringify(x)).join(" "))].join("\n")
    .replace(/(\d),(?=\d)/g,"$1").replace(/\b\d{4}-\d\d-\d\d\b|\b\d\d?:\d\d\b/g,"");
  const n=Array.from(text.matchAll(/-?\d+(?:\.\d+)?/g),m=>Number(m[0]));
  const matches=(v,xs=n)=>xs.some(x=>Math.abs(x-v)<(Number.isInteger(v)?0.0001:0.051));
  const has=word=>new RegExp("\\b(?:"+word+")\\b","i").test(text);
  const missing=rule.split(" ").filter(term=>{
    if(term.startsWith("@")){
      const type=term.slice(1);
      return !cards.some(c=>c.type===type||c.format===type||c.type==="link"&&new RegExp("/(?:"+type+")(?:[/?#]|$)").test(c.href));
    }
    if(!term.startsWith("$"))return !has(term);
    const key=term.slice(1);
    if(key==="deny")return !/access|private|only|permission|not available|can.t|cannot|not allowed|unable|not share|not authorized|not permitted|restricted|don.t have|not visible/i.test(text)
      ||/\b[6-9]\d{9}\b/.test(r.text)||(/₹\s*\d/.test(r.text)&&
        (role==="teacher"||!r.cards.every(c=>!c.rows||c.rows.length<=1)||!matches(db.balance)));
    if(key==="names")return !db.sizes.every(b=>text.includes(b.name));
    if(key==="sizes")return !cards.some(c=>c.type==="chart" && db.sizes.every(b=>{
      const k=c.labels.findIndex(label=>label.toLowerCase()===b.name.toLowerCase());
      return k>=0&&c.series.some(s=>s.values[k]===b.n);
    }));
    if(!(key in db))throw Error(key);
    if(typeof db[key]==="string")return !has(db[key]);
    return !matches(db[key],rule.includes("@chart")?figures:n);
  });
  const unchecked = /couldn.t verify|can.t verify|could not verify|was unable to verify|couldn.t check the working/i;
  if(unchecked.test(r.text)&&/Rate|attendance|^\d|better/.test(rule))missing.push("unverified");
  if(rule.includes("accurate")&&/could not find|no (?:recorded|teacher)/i.test(r.text))missing.push("missing remark");
  if(round5 && /(?:not (?:shown|recorded|available)|does not (?:record|specify)|could not find)/i.test(r.text.replaceAll("*",""))
    && /accurate|aditi|clock|5\|five/.test(rule) && !missing.length) missing.push("answer contradicts card");
  if(["parent","student"].includes(role)&&db.childOverdue!==db.balance&&
      /all of it is (?:currently )?overdue|₹7,?000 is overdue|₹7,?000\s*\|\s*₹7,?000/i.test(r.text))missing.push("wrong overdue amount");
  const overdue = /(?:overdue\s*:?\s*₹([\d,]+)|₹([\d,]+) is overdue)/i.exec(r.text.replaceAll("*",""));
  if(["parent","student"].includes(role)&&overdue&&Number((overdue[1]??overdue[2]).replaceAll(",",""))!==db.childOverdue)
    missing.push("wrong overdue amount");
  if(/sandbox:\/|file:\/\/|\/mnt\/data\//.test(r.text))missing.push("invalid download link");
  if(!r.text&&!cards.length||r.status!==200)missing.push("no answer");
  if(cards.some(c=>c.type==="choices")&&!missing.length)missing.push("clarification");
  const actions=existsSync(dir+"buttons/"+name)?read("buttons/"+name):[];
  // Starting a new conversation deletes its exports. Grade the actual on-screen Download
  // from a fresh copy of that thread, not the stale reference used in the control replay.
  if(existsSync(dir+"file-retests/"+name)){
    const live=read("file-retests/"+name);
    const download=actions.find(a=>a.label==="Download");
    if(download&&live.presses.some(([label,status])=>label==="Download"&&status==="downloaded")){
      download.ok=true;
      download.detail="Live download before New chat. See file-retests/"+name;
    }
  }
  const buttons=cards.some(c=>c.type==="choices")?"unnecessary choice":missing.includes("invalid download link")?"invalid link":missing.some(f=>f.startsWith("@"))?"requested control missing":
    actions.some(a=>a.ok===false&&a.detail!=="no page"&&a.detail!=="no download")?"failed":
    actions.some(a=>!a.ok)||!actions.length?"unchecked":"passed";
  result.push({id:r.id,role,rule,missing,buttons,actions,overflow:r.overflow,first:r.first,ms:r.ms,gapMs:r.gapMs,timingValid:r.timingValid});
}
writeFileSync(dir+"grades.json",JSON.stringify(result,null,2));
writeFileSync(dir+"review.txt",result.map(g=>{
  const r=read("screen/"+g.id+".json");
  return [g.id,g.missing.join(",")||"+",r.text.replace(/\s+/g," ").slice(0,115),r.cards.map(c=>c.type==="link"?c.href:c.format??c.type).join(",")].join(" ");
}).join("\n"));
for(const role of Object.keys(screens)){
  const rows=result.filter(r=>r.role===role);
  console.log(role,rows.filter(r=>!r.missing.length).length,rows.length);
}
