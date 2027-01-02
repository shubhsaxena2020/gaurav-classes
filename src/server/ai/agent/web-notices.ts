import { sql } from "drizzle-orm";
import { after } from "next/server";
import type { DB } from "@/db";
import { listingLifetime, official, researchPage, type Page } from "./web-reader";
import { publicUrl } from "./web-fetch";

// Official starting points. All answers and years come from the documents that were read.
type Board = { name:string; subject:RegExp; listing:string; seeds:string[] };
export const boards:Board[] = [
  { name:"SSC", subject:/\bcgl\b|combined graduate level/i, listing:"https://ssc.gov.in/home/notice-board", seeds:[
    "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_adv_cgl_2026.pdf",
    "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/writeup_04112026.pdf"] },
  { name:"CHSL", subject:/\bchsl\b|combined higher secondary/i, listing:"https://ssc.gov.in/home/notice-board", seeds:[
    "https://ssc.gov.in/api/attachment/uploads/masterData/NoticeBoards/Notice_of_adv_chsl_2025.pdf"] },
  { name:"IBPS", subject:/\bibps\b.*?(?:\bpo\b|probationary officer|management trainee)|\bCRP[- ]*PO\s*\/\s*MT/i, listing:"https://www.ibps.in/index.php/management-trainees-xvi/", seeds:[
    "https://www.ibps.in/wp-content/uploads/4_Process-for-Arriving-at-Standard-Scores-in-the-Online-CWE-After-ME.pdf",
    "https://www.ibps.in/wp-content/uploads/Detailed-Notification_CRP-PO-XVI_Final_V1_30.06.2026.pdf",
    "https://www.ibps.in/wp-content/uploads/Corrigendum-CRP-PO_MT-XVI_Vacancy_Update3.pdf"] },
  { name:"RRB", subject:/ntpc|non.technical popular/i, listing:"https://www.rrbkolkata.gov.in/", seeds:[
    "https://www.rrbkolkata.gov.in/file/CBT-1%20Tentative%20Exam%20Date%2006%202025%20NTPC%20Graduate%20English.pdf",
    "https://www.rrbkolkata.gov.in/file/Objection%20Tracker%20CBT%20I%2006-2025%20NTPC%20Graduate%20English.pdf"] },
  { name:"UPSSSC", subject:/\bupsssc\b/i, listing:"https://upsssc.gov.in/OuterPages/View_Advertisement.aspx", seeds:[
    "https://upidadv.up.gov.in/upload/PublicationRequest/168413/UPSSSCLKO070525Notice638822208905855378.pdf"] },
  { name:"UP Police", subject:/up police|uppbpb|उत्तर प्रदेश पुलिस/i, listing:"https://www.uppbpb.gov.in/Home/Notice", seeds:[
    "https://www.uppbpb.gov.in/FilesUploaded/Notice/Notice_Constable_2026eb1b9005-fc79-4111-bc25-4b935dc60727.pdf"] },
  { name:"NDA", subject:/\bnda\b|national defence academy/i, listing:"https://www.upsc.gov.in/exam-notification/", seeds:[
    "https://upsc.gov.in/uploads/2026/09/Notif-NDANA-I-27-Engl-02122027.pdf"] },
  { name:"Airforce", subject:/afcat|air ?force/i, listing:"https://www.careerairforce.gov.in/notification", seeds:[
    "https://www.careerairforce.gov.in/sites/default/files/2026-11/Notification-for-AFCAT-2027.pdf",
    "https://www.careerairforce.gov.in/sites/default/files/inline-files/AFCAT-Cycle-02-2026-Notification.pdf"] },
  { name:"TGT", subject:/\btgt\b|trained graduate teacher/i, listing:"https://upessc.up.gov.in/", seeds:[] },
  { name:"CTET",subject:/\bctet\b|central teacher eligibility test/i,listing:"https://ctet.nic.in/information-bulletin/",seeds:[
    "https://cdnbbsr.s3waas.gov.in/s3443dec3062d0286986e21dc0631734c9/uploads/2026/05/202605111250310617.pdf"] },
  { name:"SBI",subject:/\bsbi\b|state bank of india/i,listing:"https://sbi.bank.in/web/careers/current-openings",seeds:[
    "https://sbi.bank.in/documents/77530/57941334/18062026_1_Detailed_Adv.2026.pdf/1f1a9532-8a2f-6e59-08a0-616d62a497b1"] },
];
// Scope the document index to the public plan after the planner chose research.
export function boardsFor(plan:string){return boards.filter(b=>b.subject.test(plan))}
export function boardFor(plan:string){
  const found=boardsFor(plan);
  return found.length===1?found[0]:undefined;
}
function site(board:Board,url:string){
  const u=publicUrl(url);
  return u.protocol==="https:" && !u.search && official(u.hostname) &&
    (board.seeds.includes(u.href) || u.hostname.replace(/^www\./,"")===publicUrl(board.listing).hostname.replace(/^www\./,""));
}
export async function storedPages(db:DB,board:Board,check:(address:string)=>void) {
  const result=await db.execute(sql`SELECT url,title,body,checked FROM ai_public_notices
    WHERE board=${board.name} ORDER BY checked DESC LIMIT 8`);
  const rows = ("rows" in result ? result.rows : result) as unknown as {url:string;title:string;body:string;checked:string}[];
  return rows.flatMap(({url,title,body,checked}):Page[]=>{
    if(!site(board,url))return [];
    check(url);
    return [{url,title,body,checkedAt:Number(checked),date:"",links:[]}];
  });
}
export async function saveNotices(db:DB,board:Board,pages:Page[]){
  const safe=pages.filter(p=>p.storable && p.checkedAt && site(board,p.url) && p.body.length>=80);
  if(!safe.length)return;
  await db.execute(sql`CREATE TABLE IF NOT EXISTS ai_public_notices
    (url text PRIMARY KEY, board text NOT NULL, title text NOT NULL, body text NOT NULL, checked bigint NOT NULL)`);
  for(const p of safe)await db.execute(sql`INSERT INTO ai_public_notices(url,board,title,body,checked)
    VALUES(${p.url},${board.name},${p.title.replaceAll("\0"," ")},${p.body.replaceAll("\0"," ")},${p.checkedAt})
    ON CONFLICT(url) DO UPDATE SET title=excluded.title,body=excluded.body,checked=excluded.checked
    WHERE ai_public_notices.checked < excluded.checked`);
  await db.execute(sql`DELETE FROM ai_public_notices WHERE url IN
    (SELECT url FROM ai_public_notices WHERE board=${board.name} ORDER BY checked DESC OFFSET 8)`);
}

export async function refreshBoard(db:DB,board:Board,check:(url:string)=>void){
  const deadline=AbortSignal.timeout(45000);
  const failed:{url:string;error:string}[]=[];
  const read=(url:string)=>researchPage(url,check,deadline,undefined,undefined,true).catch(e=>{
    failed.push({url,error:e.status?String(e.status):e.message});
    throw e;
  });
  const listing=await read(board.listing).catch(()=>undefined);
  const links=listing?.links.filter(l=>site(board,l.url)&&/\.pdf$/i.test(l.url)&&board.subject.test(l.text+" "+l.url))??[];
  const urls=[...new Set([...board.seeds,...links.slice(0,3).map(l=>l.url)])];
  const pages:Page[]=[];
  for(let i=0;i<urls.length&&!deadline.aborted;i+=2){
    const results=await Promise.allSettled(urls.slice(i,i+2).map(read));
    for(const r of results)if(r.status==="fulfilled")pages.push(r.value);
  }
  if(listing && !pages.length)pages.push(listing);
  await saveNotices(db,board,pages);
  return {failed,pages:pages.map(p=>({url:p.url,checked:p.checkedAt,stored:!!p.storable,length:p.body.length}))};
}

const nextRefresh=new Map<string,number>();
export function scheduleRefresh(db:DB,board:Board,check:(url:string)=>void){
  if((nextRefresh.get(board.name)??0)>Date.now())return;
  try{
    after(async()=>{
      try{await refreshBoard(db,board,check)}
      catch{nextRefresh.delete(board.name)}
    });
    nextRefresh.set(board.name,Date.now()+listingLifetime);
  }catch{ /* Standalone tools have no response lifecycle. */ }
}
