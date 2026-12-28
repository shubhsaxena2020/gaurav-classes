import { afterEach, describe, expect, it, vi } from "vitest";
import https from "node:https";
import { Readable } from "node:stream";
import { allowed, checkSite } from "@/server/ai/agent/web-robots";
import { day, factsFrom, searches, timeContext } from "@/server/ai/agent/web-research";
import { boards, saveNotices, storedPages } from "@/server/ai/agent/web-notices";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { toolByName, type ToolCtx } from "@/server/ai/agent/tools";
import { WorkResults } from "@/server/ai/agent/work";
import { checkPages } from "@/server/ai/agent/evidence";
import { makeScope } from "@/server/scope";
import { makePagedPdf } from "../../scripts/ai-eval/fixtures/pdf";
import * as vision from "@/server/ai/agent/attachment-vision";
import * as daily from "@/server/ai/agent/web-daily";

vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("research", () => {
  it("retains the cycle on notices with ordinal eligibility dates and vacancy subtotals",()=>{
    const notice={url:"https://upsc.gov.in/document.pdf",title:"Notice",date:"",links:[],
      body:"Academy Examination- I, 2027\nApplications close on 10.02.2027.\fVacancies by Service Male Female Total\n"+
        "Branch one 170 20 190\nBranch two 130 10 140\nTotal 300 30 330\fOnly candidates born not earlier than 01st July, 2008 and not later than 01st July, 2011 are eligible."};
    const posts=factsFrom([notice],"Combined vacancy count for Academy 2027")[0];
    expect(posts.year).toBe(2027);
    expect(posts.quote).toContain("Male Female Total");
    expect(posts.quote).toContain("Total 300 30 330");
    const birth=factsFrom([notice],"Academy 2027 date of birth range")[0];
    expect(birth.year).toBe(2027);
    expect(day(birth.quote)).toBe("2008-07-01");
    expect(day("2nd March, 2028")).toBe("2028-03-02");
    const advert={...notice,body:"JOIN OUR TEAM: 1350 VACANCIES\f"+"Background. ".repeat(165)+"\n(ADVERTISEMENT NO: ABC/FE/2026-27/03)"};
    expect(factsFrom([advert],"How many posts in the new notification?")[0]).toMatchObject({year:2026,vacancies:1350});
  });
  it("marks past windows, today's date and future events without changing the quote",()=>{
    expect(timeContext("Planned for August–September 2026. Result 28.12.2026. Next 02.01.2027.","2026-12-28"))
      .toEqual({today:"2026-12-28",dates:[{value:"2026-12-28",status:"current"},
        {value:"2027-01-02",status:"future"},{value:"2026-09",status:"past"}]});
  });
  it("serves the requested line with a check time across connections and reuses it within the turn",async()=>{
    const client=new PGlite();
    const board=boards[0], url="https://ssc.gov.in/test-notice.pdf";
    const notice={url,date:"",links:[],title:"CGL examination 2026",checkedAt:Date.now(),storable:true,
      body:"Combined Graduate Level Examination, 2026. Dates for submission of online applications 01.03.2026 to 08.03.2026.\f10.1 Fee payable: ₹100/- (Rs one hundred only)."};
    try{
      const writer=drizzle(client) as unknown as ToolCtx["db"];
      await saveNotices(writer,board,[notice,{...notice,url:url+"?token=x"},{...notice,url:"https://www.ibps.in/a.pdf"},
        {...notice,url:"https://ssc.gov.in/private",storable:false}]);
      await saveNotices(writer,board,[{...notice,checkedAt:notice.checkedAt-1,body:notice.body.replace("100","300")}]);
      const db=drizzle(client) as unknown as ToolCtx["db"];
      expect(await storedPages(db,board,()=>{})).toMatchObject([{body:notice.body,checkedAt:notice.checkedAt}]);
      const network=vi.spyOn(https,"get").mockImplementation(()=>{throw Error("Unexpected network")});
      const search=vi.fn().mockRejectedValue(Error("Unexpected search"));
      vi.stubGlobal("fetch",search);
      const scope=makeScope({role:"teacher",id:"demo",name:"Test",branchIds:[]});
      const ctx={db:{execute:db.execute.bind(db),select:()=>({from:()=>({where:async()=>[]})})} as unknown as ToolCtx["db"],
        scope,ip:"localhost",now:new Date()};
      const answer=await toolByName("research")!.prepare(ctx,{question:"SSC CGL 2026 application fee",depth:"quick"});
      expect(answer).toMatchObject({card:{items:[{title:expect.stringContaining("checked at"),quote:expect.stringContaining("₹100")}]},
        model:{searched:0}});
      expect(answer).toMatchObject({card:{items:[{title:expect.stringContaining("[PDF p. 2] “10.1 Fee payable")}]}});
      expect(await toolByName("read_web_page")!.prepare(ctx,{url,focus:"application fee"}))
        .toMatchObject({model:{excerpts:expect.stringContaining("₹100")}});
      const second="https://ssc.gov.in/other-notice.pdf";
      await saveNotices(writer,board,[{...notice,checkedAt:Date.now(),body:notice.body+"\fIndicative syllabus for the graduate examination"}]);
      await saveNotices(writer,boards[1],[{...notice,url:second,body:"Combined Higher Secondary Level Examination, 2025.\fIndicative syllabus for the higher secondary examination."}]);
      expect(await toolByName("research")!.prepare({...ctx},{question:"Compare CGL and CHSL syllabus"}))
        .toMatchObject({model:{searched:0,facts:[{url},{url:second}]}});
      expect(network).not.toHaveBeenCalled();
      expect(search).not.toHaveBeenCalled();
      const clock=vi.spyOn(Date,"now").mockReturnValue(notice.checkedAt+31*60000);
      const fallback=await toolByName("research")!.prepare({...ctx},{question:"SSC CGL 2026 application fee",depth:"quick"});
      expect(network.mock.calls.some(([url])=>String(url).startsWith("https://ssc.gov.in/"))).toBe(true);
      expect(fallback).toMatchObject({model:{savedCopy:expect.any(String),facts:[{quote:expect.stringContaining("₹100")}]}});
      clock.mockRestore();
    }finally{await client.close()}
  },60000);
  it("checks the next official notice when a tentative window has passed",async()=>{
    vi.stubEnv("AI_API_KEY","test").stubEnv("AI_MODEL","demo").stubEnv("AI_BASE_URL","http://127.0.0.1:20128/v1");
    const db={select:()=>({from:()=>({where:async()=>[]})})} as unknown as ToolCtx["db"];
    const scope=makeScope({role:"teacher",id:"demo",name:"Test",branchIds:[]});
    const queries:string[]=[];
    vi.stubGlobal("fetch",vi.fn(async (_:string,o:RequestInit)=>{
      queries.push(JSON.parse(String(o.body)).input.split("\n").at(-1));
      return Response.json({output:[{type:"web_search_call",action:{sources:[
        {url:"https://exam.gov.in/"+queries.length,title:"Recruitment examination"}
      ]}}]});
    }));
    vi.spyOn(https,"get").mockImplementation(((url:URL,_:unknown,done:(r:Readable)=>void)=>{
      const stream=Readable.from([Buffer.from(url.pathname==="/robots.txt"?"User-agent: *":
        url.pathname==="/1"?"Recruitment examination was tentatively scheduled for August–September 2026.":
        "Recruitment examination was conducted on 14.10.2026.")]);
      done(Object.assign(stream,{statusCode:200,headers:{"content-type":"text/plain"}}));
      return stream;
    }) as never);
    const result=await toolByName("research")!.prepare({db,scope,ip:"localhost",now:new Date("2026-12-28")},
      {question:"Recruitment examination date",queries:["Recruitment notification"]});
    expect(queries[1]).toContain("result admit card");
    expect(JSON.stringify(result)).toContain("conducted on 14.10.2026");
  });
  it("keeps a single fact lookup out of quiz generation with all optional defaults filled",()=>{
    const schema=toolByName("research")!.schema;
    const question="When does the next examination start?";
    expect(schema.parse({question,currentAffairs:"auto",bulletinSize:0,quizSize:0,queries:[],depth:"standard"}))
      .toEqual({question,queries:[],depth:"standard"});
    expect(schema.parse({question,currentAffairs:"this_week",quizSize:10}))
      .toMatchObject({currentAffairs:"this_week",quizSize:10});
  });
  it("keeps a delivered quiz successful when the planner calls twice",async()=>{
    const db={select:()=>({from:()=>({where:async()=>[]})})} as unknown as ToolCtx["db"];
    const scope=makeScope({role:"teacher",id:"demo",name:"Test",branchIds:[]});
    const ctx={db,scope,ip:"localhost",now:new Date()};
    const release={title:"New route",url:"https://www.pib.gov.in/news",date:"2026-12-28",quote:"The new route serves Delhi."};
    const news=vi.spyOn(daily,"dailyNews").mockResolvedValue([release]);
    const item={...release,title:"Which city? — Delhi · 2026-12-28"};
    const setter=vi.spyOn(daily,"makeQuiz").mockResolvedValue([item]);
    const run=()=>toolByName("research")!.prepare(ctx,{question:"Daily news",currentAffairs:"today",quizSize:1});
    expect(await run()).toMatchObject({card:{items:[{url:item.url,quote:item.quote,title:expect.stringContaining(item.title+" · checked at ")}]},model:{status:"Quiz delivered",verified:1,
      facts:[{quote:"Which city? — Delhi"}]}});
    expect(await run()).toMatchObject({model:{status:"Quiz delivered",verified:1}});
    expect(setter).toHaveBeenCalledOnce();
    expect(news).toHaveBeenCalledOnce();
    news.mockResolvedValue([release,{...release,title:"Another release",url:release.url+"2"}]);
    const bulletin=await toolByName("research")!.prepare({...ctx},{question:"Weekly bulletin",currentAffairs:"this_week",bulletinSize:2,quizSize:1});
    expect(bulletin).toMatchObject({model:{verified:2,questions:1,facts:[
      {url:release.url,date:release.date,questionAndKey:item.title},{url:release.url+"2",date:release.date}]}});
  });
  it("does not treat two spellings of an index date as an application deadline",async()=>{
    vi.stubEnv("AI_API_KEY","test").stubEnv("AI_MODEL","demo").stubEnv("AI_BASE_URL","http://127.0.0.1:20128/v1");
    const db={select:()=>({from:()=>({where:async()=>[]})})} as unknown as ToolCtx["db"];
    const scope=makeScope({role:"teacher",id:"demo",name:"Test",branchIds:[]});
    const board=boards.find(b=>b.name==="UP Police")!;
    vi.spyOn(https,"get").mockImplementation(((url:URL,_:unknown,done:(r:Readable)=>void)=>{
      if(url.pathname.endsWith(".pdf"))throw Error("No readable text");
      const stream=Readable.from([Buffer.from(url.pathname==="/robots.txt"?"User-agent: *":
        "Recruitment board. Notice board. UP Police Constable recruitment. Notice published on 10 December 2026. Select a notice to read.")]);
      done(Object.assign(stream,{statusCode:200,headers:{"content-type":"text/plain"}}));
      return stream;
    }) as never);
    vi.stubGlobal("fetch",vi.fn(async()=>Response.json({output:[{type:"web_search_call",action:{sources:[
      {url:board.listing.toLowerCase(),title:"UP Police recruitment notice board"}]}}]})));
    const result=await toolByName("research")!.prepare({db,scope,ip:"localhost",now:new Date()},
      {question:"When does online registration for UP Police Constable recruitment end?",queries:["UP Police schedule"]});
    expect(result).toMatchObject({model:{unavailable:true,manual:board.listing}});
  });
  it("retries exactly once with a first-result official title only for missing evidence", async () => {
    vi.stubEnv("AI_API_KEY","test").stubEnv("AI_MODEL","demo").stubEnv("AI_BASE_URL","http://127.0.0.1:20128/v1");
    const db = {select:()=>({from:()=>({where:async()=>[]})})} as unknown as ToolCtx["db"];
    const scope = makeScope({role:"teacher",id:"demo",name:"Test",branchIds:[]});
    vi.spyOn(https,"get").mockImplementation(((url:URL,_:unknown,done:(r:Readable)=>void)=>{
      const stream=Readable.from([Buffer.from(url.pathname==="/robots.txt"?"User-agent: *":
        url.pathname.startsWith("/result")?"General 71.23 OBC 63.40. Qualifying marks for the final stage.":"Engineering Services: results to follow.")]);
      done(Object.assign(stream,{statusCode:200,headers:{"content-type":"text/plain"}}));
      return stream;
    }) as never);
    const tool=toolByName("research")!;
    for(const [i,initial,follow,count] of [[1,"notice","result",2],[2,"result","notice",1],[3,"notice","missing",2]] as const) {
      const queries:string[]=[];
      vi.stubGlobal("fetch",vi.fn(async (_:string,o:RequestInit)=>{
        const path=queries.length?follow:initial;
        queries.push(JSON.parse(String(o.body)).input.split("\n").at(-1));
        return Response.json({output:[{type:"web_search_call",action:{sources:[
          {url:"https://board.gov.in/"+path+i,title:"Engineering Services – Minimum Qualifying Standards"},
        ]}}]});
      }));
      const args={question:"Engineering Services "+(2020+i)+" General cut-off",queries:["Engineering results"]};
      const run=()=>tool.prepare({db,scope,ip:"localhost",now:new Date()},args);
      const result=await run();
      expect(queries).toHaveLength(count);
      if(count===2) expect(queries[1]).toContain("site:board.gov.in engineering services minimum qualifying standards");
      if(i!==3) {
        expect(JSON.stringify(result)).toContain("71.23");
        expect(await run()).toMatchObject({model:{searched:0}});
        expect(queries).toHaveLength(count);
      }
    }
  });
  it("keeps page numbers through empty pages and puts integer scores ahead of a dated footnote",()=>{
    const page={title:"Test",url:"https://upsc.gov.in/marks.pdf",date:"",links:[],
      body:"Reserve list GENERAL EWS OBC dated 15.01.2018."+"\f".repeat(110)+"Gen. 16 16 188 487 658"};
    const fact=factsFrom([page],"General final cut-off marks")[0];
    expect(fact.passages[0]).toBe("[PDF p. 111] Gen. 16 16 188 487 658");
  });
  it("keeps a conducted date range together ahead of application dates and preserves category rows", () => {
    const page = {title:"Exam", date:"", links:[], url:"https://ssc.gov.in/notices.pdf", body:"SSC CGL exam date 2026. Application dates 01.01.2026 to 10.01.2026."};
    const held = {...page, url:"https://ssc.gov.in/result.pdf", body:"Tier-I of Combined Graduate Level Examination, 2026 was conducted\nby the Commission from 05.02.2026 to 14.02.2026 at different centres."};
    const [first] = factsFrom([page,held],"SSC CGL exam date 2026");
    expect(first.quote).toContain("conducted by the Commission from 05.02.2026 to 14.02.2026");
    const table = {...page, url:"https://ibps.in/scores.pdf", body:"IBPS PO cut-offs for the main examination\n"+"Scoring methodology. ".repeat(90)+"\nGeneral (Gen) 71.23\nEWS 65.00"};
    expect(factsFrom([table],"Last IBPS PO cut-off")[0].quote).toContain("General (Gen) 71.23");
    const longer={...page,body:"Graduate Examination, 2026\nLast date for receipt of online applications 01.02.2026 (23:00 hours)\fFee payable: ₹150/-."};
    expect(factsFrom([longer,held],"Last date to apply for the examination")[0].quote).toContain("01.02.2026");
    const fee=factsFrom([longer],"Application fee")[0];
    expect(fee.quote).toBe("Fee payable: ₹150/-.");
    expect(fee.passages[0]).toBe("[PDF p. 2] ssc.gov.in · Graduate Examination, 2026 · Fee payable: ₹150/-.");
    const pages=[{url:fee.url,text:fee.passages.join("\n")}];
    expect(checkPages("SSC 2026 की आवेदन फीस ₹150 थी।",pages).unknown).toEqual([]);
    expect(checkPages("SSC 2026 की आवेदन फीस ₹250 थी।",pages).unknown).toContain("250");
    const full={...table,body:"Overview of weighted scores. ".repeat(15)+"\nCategory Cut-offs on Total\nGeneral 78.00\n"+
      "Reserved category 62.50\n".repeat(10)+"Final category 51.75"};
    expect(factsFrom([full],"Category cut-offs")[0].quote).toContain("Final category 51.75");
  });
  it("keeps an early scanned PDF and reads it once the other searches finish", async () => {
    vi.stubEnv("AI_API_KEY","test").stubEnv("AI_MODEL","demo").stubEnv("AI_BASE_URL","http://127.0.0.1:20128/v1");
    let searching = 0, requests = 0;
    vi.stubGlobal("fetch",vi.fn(async () => {
      searching++;
      const first = ++requests === 1;
      if (!first) await new Promise(resolve => setTimeout(resolve, 100));
      searching--;
      return Response.json({output:[{type:"web_search_call",action:{sources:[{url:"https://uppbpb.gov.in/test-scan.pdf"}]}}]});
    }));
    const scan = vi.spyOn(vision,"readPictures").mockImplementation(async (_ctx,_data,parts) => {
      expect(searching).toBe(0);
      parts[0].text = "Police recruitment has 240 vacancies.";
    });
    const pdf = makePagedPdf([[" "]]);
    vi.spyOn(https,"get").mockImplementation(((url:URL,_:unknown,done:(r:Readable)=>void)=>{
      const rules = url.pathname === "/robots.txt";
      const stream = Readable.from([rules ? Buffer.from("User-agent: *") : pdf]);
      done(Object.assign(stream,{statusCode:200,headers:{"content-type":rules?"text/plain":"application/pdf"}}));
      return stream;
    }) as never);
    const db = {select:()=>({from:()=>({where:async()=>[]})})} as unknown as ToolCtx["db"];
    const scope = makeScope({role:"super_admin",id:"owner",name:"Owner",branchIds:[]});
    const tool = toolByName("research")!;
    const args = {question:"Police vacancies "+"notice ".repeat(40),queries:["Police notice","Police vacancies"]};
    const result = await tool.prepare({db,scope,ip:"localhost",now:new Date()},tool.schema.parse(args));
    expect(scan).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({model:{facts:[{vacancies:240}]}});
  });
  it("ranks requested quantities above repeated exam headings across a long notice", () => {
    const prefix = Array.from({length:2500},(_,i)=>"SSC CGL new notification page "+i+" application dates and instructions.").join("\n");
    const body = prefix+"\nTentative vacancies: There are approx.12,256 vacancies.\nApplication fee: Rs. 100\nAge limit: 18 to 27 years.";
    const page = {title:"SSC CGL 2026",date:"",url:"https://ssc.gov.in/notice.pdf",body,links:[]};
    expect(factsFrom([page],"How many posts in the new SSC CGL notification?")[0].vacancies).toBe(12256);
    expect(factsFrom([page],"SSC CGL fee")[0].quote).toContain("Rs. 100");
    expect(factsFrom([page],"SSC CGL age")[0].quote).toContain("27 years");
    const comparison={...page,body:"Dates for submission 21.05.2026 to 22.06.2026\fAll Other Posts: 8.4.1 Qualifications\fThere are approx.12,256 vacancies."};
    expect(factsFrom([comparison],"Compare SSC CGL dates, vacancies and fee")[0].vacancies).toBe(12256);
  });
  it("orders recent cut-offs by supported year even when the older notice was official", () => {
    const page = {title:"IBPS PO 2023",date:"",url:"https://ibps.in/notice.pdf",body:"IBPS PO cut-off 47 marks",links:[]};
    expect(factsFrom([page,{...page,title:"IBPS PO 2025",url:"https://example.org/po"}],"Last IBPS PO cut-off")[0].year).toBe(2025);
  });
  it("accepts missing rules and HTML, but never treats an access refusal or server error as permission", async () => {
    vi.spyOn(https, "get").mockImplementation(((url: URL, _: unknown, done: (r: Readable) => void) => {
      const statusCode = Number(url.hostname.split(".")[0]);
      const stream = Readable.from([Buffer.from("<!doctype html><html>Home</html>")]);
      done(Object.assign(stream, { statusCode, headers: { "content-type": "text/html" } }));
      return stream;
    }) as never);
    for (const status of [200, 400, 404, 410, 451])
      await expect(checkSite("https://" + status + ".example.org/", AbortSignal.timeout(2000))).resolves.toBeUndefined();
    for (const status of [401, 403, 429, 500, 503])
      await expect(checkSite("https://" + status + ".example.org/", AbortSignal.timeout(2000))).rejects.toThrow();
  });
  it("keeps calendar days independent of time zone", () => {
    for (const tz of ["UTC", "Asia/Kolkata"]) {
      vi.stubEnv("TZ", tz);
      for (const raw of ["28 Dec 2026", "December 28, 2026", "28/12/2026", "2026-12-28T00:00:00+05:30"])
        expect(day(raw)).toBe("2026-12-28");
      expect(day("31 Feb 2026")).toBeNull();
    }
  });
  it("keeps several ranked passages with rows and caps the total evidence", () => {
    const body = Array.from({length: 100}, (_, i) => "Maths " + i + " | Arithmetic | Ratio | 15 marks").join("\n");
    const pages = Array.from({length: 10}, (_, i) => ({ body, date: "", title: "Maths", links: [], url: "https://example.org/" + i }));
    const facts = factsFrom(pages, "Maths ratio");
    expect(facts[0].passages.length).toBeGreaterThanOrEqual(3);
    expect(facts[0].passages[0]).toContain("Maths 0 | Arithmetic | Ratio | 15 marks");
    expect(facts.flatMap(f => f.passages).join("").length).toBeLessThanOrEqual(9000);
  });
  it("honours agent-specific and most specific paths", () => {
    const rules = "User-agent: *\nDisallow: /\nUser-agent: GauravClassesResearch\nDisallow: /papers/*\nAllow: /papers/notice$\n";
    expect(allowed(rules, "/")).toBe(true);
    expect(allowed(rules, "/papers/notice")).toBe(true);
    expect(allowed(rules, "/papers/notice?download")).toBe(false);
    expect(allowed("User-agent: *\nDisallow: /", "/exam")).toBe(false);
  });
  it("covers both syllabus queries and never plans more than five", () => {
    const plan = searches("Compare UPSSSC PET and SSC CHSL syllabus", 5, new Date());
    expect(plan).toHaveLength(5);
    expect(plan[0]).toContain("UPSSSC PET");
    expect(plan[1]).toContain("SSC CHSL");
  });
  it("keeps a slow official read when three secondary pages finish first", async () => {
    vi.stubEnv("AI_API_KEY","test").stubEnv("AI_MODEL","demo").stubEnv("AI_BASE_URL","http://127.0.0.1:20128/v1");
    vi.stubGlobal("fetch", vi.fn(async (_: string, opts: RequestInit) => {
      const host = JSON.parse(String(opts.body)).input.split(" ").at(-1);
      return Response.json({output:[{type:"web_search_call",action:{sources:[{url:"https://"+host+"/news"}]}}]});
    }));
    vi.spyOn(https, "get").mockImplementation(((url: URL, _: unknown, done: (r: Readable) => void) => {
      const stream = Readable.from([Buffer.from(url.pathname==="/robots.txt" ? "User-agent: *" : "Budget 2026 details. ".repeat(30))]);
      const send = () => done(Object.assign(stream, {statusCode:200,headers:{"content-type":"text/plain"}}));
      if (url.hostname==="finance.gov.in") setTimeout(send,20);
      else send();
      return stream;
    }) as never);
    const db = { select: () => ({ from: () => ({ where: async () => [] }) }) } as unknown as ToolCtx["db"];
    const scope = makeScope({role:"teacher",id:"demo",name:"Test",branchIds:[]});
    const result = await toolByName("research")!.prepare({db,scope,ip:"localhost",now:new Date()}, {
      question:"Budget 2025-2026", queries:["a.example.org","b.example.org","c.example.org","finance.gov.in"].map(h=>"budget "+h),
    });
    expect(result).toMatchObject({model:{opened:4}});
    expect(JSON.stringify(result)).toContain("https://finance.gov.in/news");
    for (const value of ["98 2025-2026", "2025-2026 99", "98 2025 2026", "2025 2026 99"]) {
      const denied = await toolByName("research")!.prepare({db,scope,ip:"localhost",now:new Date()}, {
        question:"Budget "+value, queries:["budget finance.gov.in"],
      });
      expect(denied).toMatchObject({model:{unavailable:true}});
    }
    expect(fetch).toHaveBeenCalledTimes(4);
    await toolByName("research")!.prepare({db,scope,ip:"localhost",now:new Date()}, {
      question:"Last IBPS PO cut-off", queries:["IBPS PO cut off latest cycle 2025 2026 finance.gov.in"],
    });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(JSON.stringify(vi.mocked(fetch).mock.calls.at(-1))).toContain("2025 to 2026");
  });
  it("reports disagreement with the official date and no made-up publication date", () => {
    const p = { title: "Update", date: "", links: [] };
    expect(factsFrom([{ ...p, url: "https://example.org/post", body: "Published 10 April 2026. The Bank PO test covers ratios." }], "Bank PO ratios")[0].date).toBe("2026-04-10");
    const facts = factsFrom([
      { ...p, url: "https://example.org/a", body: "SSC CGL reports 410 vacancies." },
      { ...p, url: "https://ssc.gov.in/b", date: "2026-10-04T09:00:00", body: "SSC CGL has 405 vacancies." },
      { ...p, url: "https://ssc.gov.in/c", date: "2026-09-22", body: "SSC CGL has 380 vacancies." },
    ], "SSC CGL vacancies");
    expect(facts.map(f => f.vacancies)).toEqual([405,380,410]);
    expect(facts[0].date).toBe("2026-10-04");
    expect(facts[1].note).toContain("https://ssc.gov.in/b");
    expect(facts[2].date).toBeNull();
    expect(facts[2].note).toContain("disagree");
  });
  it("runs parallel searches, respects robots and redirects, follows a PDF once and caches reads", async () => {
    const clock = vi.spyOn(Date,"now").mockReturnValue(Date.parse("2026-12-28T08:35:00Z"));
    const pdf = makePagedPdf([["SSC CGL notice. There are 402 vacancies. This is a test source."]]);
    vi.stubEnv("AI_API_KEY","test").stubEnv("AI_MODEL","demo").stubEnv("AI_BASE_URL","http://127.0.0.1:20128/v1");
    const origin = "https://ssc.gov.in";
    const fetched: string[] = [];
    vi.spyOn(https, "get").mockImplementation(((url: URL, _: unknown, done: (r: Readable) => void) => {
      fetched.push(url.pathname);
      const robots = url.pathname === "/robots.txt", paper = url.pathname === "/notice.pdf", redirect = url.pathname === "/moved";
      const stream = Readable.from([robots ? Buffer.from("User-agent: *\nDisallow: /private") : paper ? Buffer.from(pdf) :
        Buffer.from('<meta name="date" content="2026-12-22"><main>SSC CGL has 402 vacancies. <a href="/notice.pdf">SSC CGL PDF</a><a href="https://example.org/wrong">SSC</a></main>')]);
      done(Object.assign(stream, { statusCode: redirect ? 302 : 200, headers: { location: redirect ? "/private/redirect" : undefined,
        "content-type": robots ? "text/plain" : paper ? "application/pdf" : "text/html" } }));
      return stream;
    }) as never);
    const fake = vi.fn(async () => Response.json({ output: [{ type: "web_search_call", action: {
      sources: ["/main", "/private", "/moved"].map(path => ({ url: origin + path })) } }] }));
    vi.stubGlobal("fetch", fake);
    const events: unknown[] = [];
    const db = { select: () => ({ from: () => ({ where: async () => [] }) }) } as unknown as ToolCtx["db"];
    const scope = makeScope({ role: "teacher", id: "demo", name: "Test", branchIds: [] });
    const ctx: ToolCtx = { db, scope, userText: "Research SSC CGL", results: new WorkResults(), ip: "localhost", now: new Date(), emit: e => events.push(e) };
    const tool = toolByName("research")!;
    const args = tool.schema.parse({ question: "SSC CGL vacancies", depth: "quick", currentAffairs:"auto", quizSize:0 }) as { question:string; depth:string };
    const news=vi.spyOn(daily,"dailyNews");
    const result = await tool.prepare(ctx, args);
    expect(news).not.toHaveBeenCalled();
    expect(fake).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ kind: "answer", card: { type: "sources" }, model: { ref: "R1", opened: 2 } });
    expect(ctx.results!.get("R1")?.rows).toHaveLength(2);
    expect(ctx.results!.get("R1")?.rows[0].vacancies).toBe(402);
    expect(ctx.results!.get("R1")?.rows[0].cycle).toBeNull();
    expect(fetched).not.toContain("/private");
    expect(fetched).not.toContain("/private/redirect");
    expect(fetched).toContain("/notice.pdf");
    expect(JSON.stringify(events)).toContain("Reading ssc.gov.in");
    await tool.prepare({ ...ctx }, args);
    expect(fetched.filter(p => p === "/main" || p === "/notice.pdf")).toHaveLength(2);
    const calls = fake.mock.calls.length;
    const links = await toolByName("web_search")!.prepare({ ...ctx }, { query: args.question });
    // The chosen tool owns the call even when the message includes "research".
    expect(links).toMatchObject({ model: { linksToRead: expect.any(Array) } });
    expect(fake.mock.calls.length - calls).toBe(1);
    await tool.prepare(ctx, { ...args, queries: ["specific marks by topic"] });
    expect(fake.mock.calls.length - calls).toBe(2);
    expect(JSON.stringify(fake.mock.calls.at(-1))).toContain("specific marks by topic");
    await tool.prepare(ctx, { ...args, queries: ["valid words", "9876543210"] });
    expect(fake.mock.calls.length - calls).toBe(2);
    // Each later turn has its own deadline, while sharing the same public cache.
    clock.mockReturnValue(Date.parse("2026-12-28T09:04:59Z"));
    expect(await tool.prepare({ ...ctx }, args)).toMatchObject({model:{searched:0},
      card:{items:expect.arrayContaining([expect.objectContaining({title:expect.stringContaining("checked at 14:05 IST")})])}});
    clock.mockReturnValue(Date.parse("2026-12-28T09:05:00Z"));
    const refreshed=await tool.prepare({...ctx},args);
    expect(refreshed).toMatchObject({model:{searched:2},card:{items:expect.arrayContaining([
      expect.objectContaining({title:expect.stringContaining("checked at 14:35 IST")}),
      expect.objectContaining({title:expect.stringContaining("checked at 14:05 IST")}),
    ])}});
    expect(fetched.filter(p=>p==="/main")).toHaveLength(2);
    expect(fetched.filter(p=>p==="/notice.pdf")).toHaveLength(1);
    clock.mockReturnValue(Date.parse("2026-12-29T08:35:00Z"));
    await tool.prepare({...ctx},args);
    expect(fetched.filter(p=>p==="/notice.pdf")).toHaveLength(2);
  });
});
