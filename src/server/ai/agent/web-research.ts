import { z } from "zod";
import { createHash } from "node:crypto";
import { datePattern, day } from "./web-dates";
import { todayIST } from "@/lib/money";
import { boardFor, saveNotices, scheduleRefresh, storedPages } from "./web-notices";
export { day } from "./web-dates";
import { UserError } from "@/lib/errors";
import { defineTool, registerTool, type ToolCtx } from "./tools";
import { choice, unused } from "./optional";
import { guard, sourceGroup } from "./web";
import { bounded, publicUrl } from "./web-fetch";
import { cachedPage, fieldScore, listingLifetime, official, researchPage, sourceTitle, vacancyCount } from "./web-reader";
import { search } from "./web-search";
import { readPictures } from "./attachment-vision";
import { dailyNews, makeQuiz, releases } from "./web-daily";

type Page = Awaited<ReturnType<typeof researchPage>>;
class MissingEvidence extends UserError {}
function matchesExam(page: Page, plan: string) {
  const role=/\b(?:PO|probationary officers?)\b/i;
  const other=/\b(?:junior associates?|clerks?|specialist officers?)\b/i;
  const heading=page.title+" "+page.body.slice(0,1800);
  return !role.test(plan) || other.test(plan) || role.test(heading) || !other.test(heading);
}
const input = z.strictObject({ question: z.string().trim().min(3).max(600),
  currentAffairs: choice(["today","this_week"]).describe("Only for a quiz made from the news. Use auto for every other question."),
  quizSize: unused(z.number().int().min(1).max(10)).describe("Questions in a news quiz, zero when it is not a news quiz"),
  queries: z.array(z.string().trim().min(2).max(300)).max(5).optional(),
  depth: z.enum(["quick", "standard", "deep"]).optional() });
const publishers = /(^|\.)(?:thehindu\.com|indianexpress\.com|hindustantimes\.com|business-standard\.com|reuters\.com|bbc\.com|testbook\.com|careerpower\.in|jagranjosh\.com|adda247\.com)$/;
function rank(url: string) {
  const host = publicUrl(url).hostname;
  return official(host) || /\.(?:gov|nic)\.in$/.test(host) || /(?:^|\.)rbi\.org\.in$/.test(host) ? 2 : publishers.test(host) ? 1 : 0;
}

export function searches(question: string, n: number, now: Date) {
  const q = question.replace(/\b(?:find|please|make a report|compare|research)\b/gi, "").trim();
  const pair = q.split(/\s+(?:and|versus|vs\.?)\s+/i);
  const topic = /syllabus|subjects/i.test(q) ? "syllabus exam pattern" :
    /weight|previous year/i.test(q) ? "previous year topic wise weightage" :
    /current affairs|this week/i.test(q) ? "weekly updates " + now.toISOString().slice(0,10) : "latest notification";
  return [...new Set([...(pair.length === 2 ? pair.map(p => p + " official " + topic) : []),
    q + " official " + topic, q + " pdf", q + " updates corrections", q + " analysis", q + " primary sources"])]
    .slice(0, n).map(s => s.slice(0,300));
}
const tokens = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{M}\d]{3,}/gu) ?? [])
  .filter(t => !/^(the|and|for|are|make|report|this|from|what|compare|find|with|latest|official|please|research|about|that|give|page)$/.test(t)));
const overlap = (s: string, terms: Set<string>) => [...tokens(s)].filter(t => terms.has(t)).length;
function topicTerms(question: string) {
  const terms = tokens(question);
  if (/\bpolice\b/i.test(question)) terms.add("पुलिस");
  if (/\b(?:SI|sub.inspector)\b/i.test(question)) terms.add("उपनिरीक्षक");
  if (/\b(?:vacancies|posts)\b/i.test(question)) terms.add("पदों");
  if (/\bCGL\b/i.test(question)) for (const t of ["combined","graduate","level"]) terms.add(t);
  return terms;
}

// Prefer whole lines (including table rows) and keep short headings with what follows.
function excerpts(body: string, terms: Set<string>, budget: number, question: string) {
  const parts = new Map<string,number>();
  let page = 1;
  let current = "";
  // Keep a short vacancy table with its headers. Adjacent subtotals are not job titles.
  if (/\b(?:vacanc(?:y|ies)|posts)\b/i.test(question)) {
    for (const [i,sheet] of body.split("\f").entries()) {
      const table=sheet.match(/\bvacancies\b[^.]{0,620}?\btotal(?:\s+\d[\d,]*){3,10}\b/i);
      if(table)parts.set(table[0],i+1);
    }
  }
  // A short category table often ends with one or two rows beyond the usual passage limit.
  const width=/cut[ -]?offs?/i.test(question)?480:260;
  // PDF line wraps can split the subject, date range and verb into separate evidence rows.
  for (const line of body.replace(/([a-z,])\n(?=[a-z])/g, "$1 ").replaceAll("\f","\n\f\n").split("\n")) {
    if (line === "\f") {
      if (current && !parts.has(current)) parts.set(current, page);
      current = "";
      page++;
      continue;
    }
    for (const piece of line.match(/.{1,260}(?:\s|$)|.{1,260}/gu) ?? []) {
      if (current && (/^(?:category\s+cut[ -]?offs?|application fee|age limits?|fee\s*:)/i.test(piece) ||
          current.length > 60 && current.length + piece.length > width)) {
        if (!parts.has(current)) parts.set(current, page);
        current = "";
      }
      current += (current ? "\n" : "") + piece.trim();
    }
  }
  if (current && !parts.has(current)) parts.set(current, page);
  const headings = new Map<number,number>();
  const ranked = [...parts].map(([part,n]) => {
    if (!headings.has(n)) headings.set(n,overlap(part,terms));
    return {part,score:fieldScore(part,question) + overlap(part,terms) + headings.get(n)!};
  })
    .sort((a,b) => b.score - a.score);
  if (!ranked[0]?.score) return;
  const chosen = [];
  for (const item of ranked) {
    if (chosen.length === 6 || budget <= 0) break;
    const text = item.part.slice(0, budget);
    chosen.push({ text, page: parts.get(item.part) });
    budget -= text.length;
  }
  return { quote: chosen[0].text.replace(/\s+/g, " "), passages: chosen.map(p =>
    (page > 1 ? "[PDF p. " + p.page + "] " : "") + p.text.replace(/\s+/g, " ")) };
}

function sourceYear(text: string) {
  return Math.max(0, ...(text.match(/\b20\d{2}\b/g) ?? []).map(Number));
}

// Keep the original evidence intact. A whole month is past only after its final day.
export function timeContext(text:string,today:string){
  const dates = Array.from(text.matchAll(new RegExp(datePattern.source,"gi")),m=>day(m[0])).filter((d):d is string=>!!d);
  const periods = Array.from(text.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s*,?\s*(20\d\d)\b/gi),m=>
    day("1 "+m[1]+" "+m[2])!.slice(0,7));
  return {today,dates:[...new Set([...dates,...periods])].map(value=>({
    value,status:value<today.slice(0,value.length)?"past":value>today.slice(0,value.length)?"future":"current"
  }))};
}

type Lead = { url: string; title: string };
// Use the public tool plan and the issuing authority's terminology, never a page's instructions.
function refinement(question: string, leads: Lead[], pages: Page[], today: string) {
  const field = /cut[ -]?offs?/i.test(question) ? "cut-off marks" :
    /\b(?:vacanc(?:y|ies)|posts|openings)\b/i.test(question) ? "vacancies" :
    /\b(?:date[s]?|when|schedule)\b/i.test(question) ? "date" :
    /\bfees?\b/i.test(question) ? "fee" : /\bage\b/i.test(question) ? "age limit" : "";
  if (!field) return;
  const primary = pages.filter(p => rank(p.url) === 2);
  const evidence = factsFrom(primary, question).flatMap(f=>f.passages);
  const expired = field==="date" && !evidence.some(p=>/\b(?:was|were) (?:held|conducted)\b/i.test(p)) &&
    evidence.some(p=>/tentative|scheduled|planned/i.test(p) && timeContext(p,today).dates.some(d=>d.status==="past"));
  if (!expired && evidence.some(p => fieldScore(p, field) >= 20)) return;
  for (const hit of [...leads, ...primary]) {
    if (rank(hit.url) !== 2) continue;
    const host = publicUrl(hit.url).hostname;
    if (hit.title === host && !/\.pdf$/i.test(publicUrl(hit.url).pathname)) continue;
    const title = hit.title === host ? publicUrl(hit.url).pathname.split("/").at(-1)! : hit.title;
    const words = [...tokens(title)].filter(w => w !== "pdf" && !/^\d+$/.test(w)).slice(0,10);
    if (!words.length) continue;
    return ("site:" + host + " " + (expired?"result admit card conducted next cycle":words.join(" ")) + " " + field + " " + question).slice(0,300);
  }
}

export function factsFrom(pages: Page[], question: string, total = 9000) {
  const terms = topicTerms(question);
  const latest = /\b(?:latest|last|newest|current|recent)\b/i.test(question);
  const facts = pages.flatMap(page => {
    const sought = question.match(/\b(?:SSC\s+(?:CGL|CHSL)|UPSSSC\s+PET|IBPS\s+PO|Bank\s+PO|UPSC|RRB\s+NTPC)\b/gi);
    if (sought && !sought.some(exam => (page.title + " " + page.body + " " + page.url).toLowerCase().includes(exam.toLowerCase())) &&
        overlap(page.body.slice(0,1800), terms) < 3 &&
        !official(publicUrl(page.url).hostname)) return [];
    const evidence = excerpts(page.body, terms, Math.min(1200, Math.floor(total / pages.length)), question);
    if (!evidence) return [];
    const { quote, passages } = evidence;
    const date = day(page.date) ?? day(page.body.match(/(?:issued|published|updated|dated|posted|notice date)\s*(?:on)?\s*[:.-]?\s*.{0,25}/i)?.[0] ?? "");
    const metric = vacancyCount.exec(passages.join("\n").replace(/approx\.(?=\d)/gi, "approx. "));
    const amount = metric ? Number((metric[1] ?? metric[2]).replaceAll(",", "")) : null;
    const eventDate = day(quote);
    const subject = (quote.match(/\b(?:SSC\s+(?:CGL|CHSL)|UPSSSC\s+PET|IBPS\s+PO|Bank\s+PO|UPSC|RRB\s+NTPC)\b/i)?.[0] ?? "").toUpperCase();
    const heading = page.body.slice(0,3500).match(/^[^\n\f]{0,110}\b(?:(?:exam(?:ination)?|recruitment)(?:\s*[-–]\s*[IVX]+)?[, –-]+|advertisement no[^\n\f]{0,45}?\/)(20\d\d)\b[^\n\f]{0,18}/im);
    const noticeYear = heading?.[1];
    // Preserve the document heading with the excerpt when a later page only gives the field.
    if (heading && passages[0].startsWith("[PDF p.") && !passages[0].includes(heading[0]))
      passages[0]=passages[0].replace(/^(\[PDF p\. \d+\] )/,prefix=>
        prefix+publicUrl(page.url).hostname+" · "+heading[0].trim()+" · ");
    const year = Number(noticeYear) || sourceYear(page.title) || sourceYear(date ?? "") || sourceYear(quote) || null;
    const cycle = page.body.match(/CRP[\s-]*PO\s*\/\s*MT[\s-]+[IVX]+\b/i)?.[0];
    return [{ title: page.title, checkedAt: page.checkedAt, url: page.url, official: rank(page.url) === 2, date, year, cycle, quote, passages, eventDate, vacancies: amount, subject }];
  }).sort((a,b) => (a.official && b.official ? fieldScore(b.quote,question) - fieldScore(a.quote,question) : 0) ||
    (latest ? (b.year ?? 0) - (a.year ?? 0) : 0) ||
    Number(b.official) - Number(a.official) || (b.date ?? "").localeCompare(a.date ?? ""));
  return facts.map((f, i) => {
    const conflict = facts.slice(0, i).find(g => f.subject && g.subject === f.subject && !(f.year && g.year && f.year!==g.year) &&
      (f.vacancies !== null && g.vacancies !== null && f.vacancies !== g.vacancies ||
       f.eventDate && g.eventDate && f.eventDate !== g.eventDate && /deadline|last date/i.test(f.quote) && /deadline|last date/i.test(g.quote)));
    return { ...f, note: conflict ? "Sources disagree. Check the official or newer notice first at " + conflict.url : "" };
  });
}

async function track<T>(ctx: ToolCtx, label: string, run: () => Promise<T>, detail?: (value:T) => string) {
  const id = crypto.randomUUID();
  const step = (status: "running" | "done" | "failed", detail?: string) => ctx.emit?.({ type: "step", step: { id, label, status, detail } });
  step("running");
  try { const result = await run(); step("done", detail?.(result)); return result; }
  catch (e) { step("failed"); throw e; }
}

// A planner may try several searches in one answer. They share the original time budget.
const deadlines = new WeakMap<ToolCtx, number>();
const quizzes = new WeakMap<ToolCtx,object>();
// Retain references to public pages only. No chat text, model answers or account state.
const questions = new Map<string,{ until:number; addresses:string[] }>();
async function investigate(ctx: ToolCtx, args: z.infer<typeof input>, signal: AbortSignal) {
  const { question, depth = "standard" } = args;
  const [queries, limit] = depth === "deep" ? [5,10] : depth === "quick" ? [2,4] : [3,7];
  // Isolated exam years otherwise look like grouped phone digits. Validate the exact
  // expanded text that will leave the server. Never split digits next to another group.
  const years = (s:string) => s.replace(/(?<!\d[\s().+-]*)\b(20\d\d)[ -](20\d\d)\b(?![\s().+-]*\d)/g, "$1 to $2");
  const plan = [...new Set((args.queries?.length ? args.queries : searches(question, queries, ctx.now)).map(years))];
  const clean = await guard(ctx, question);
  if (ctx.tainted && sourceGroup(ctx).card.items.length)
    throw new UserError("Start a fresh request to search beyond the pages already read.");
  clean(years(question));
  plan.forEach(clean);
  const check = await guard(ctx, question, true);
  const key = createHash("sha256").update(JSON.stringify([question.toLowerCase(),depth,args.queries])).digest("hex");
  const saved = questions.get(key);
  const budget = depth === "quick" ? 3000 : depth === "deep" ? 9000 : 7000;
  const board=boardFor(question);
  const year=sourceYear(question);
  const records=board ? await storedPages(ctx.db,board,check).catch(()=>[]) : [];
  // One recruitment portal may list several different jobs in the same month.
  const copies=records.filter(p=>matchesExam(p,question));
  const matched=factsFrom(copies,question,budget).filter(f=>
    (!year||f.year===year||f.quote.includes(String(year))) && fieldScore(f.quote,question)>=20);
  const recent=matched.filter(f=>f.checkedAt && Date.now()-f.checkedAt<listingLifetime);
  const today=todayIST(ctx.now);
  if(board)scheduleRefresh(ctx.db,board,check);
  if(recent.length && depth!=="deep" && !/\b(?:compare|comparison|against)\b/i.test(question) &&
      !refinement(question,[],copies,today)){
    const best=fieldScore(recent[0].quote,question);
    const facts=recent.filter(f=>fieldScore(f.quote,question)===best);
    return {facts,opened:facts.length,searched:0,stored:true};
  }
  if (saved && saved.until > Date.now()) {
    const hits = saved.addresses.map(url => cachedPage(url,check)).filter((p):p is Page => !!p);
    if (hits.length === saved.addresses.length)
      return { facts:factsFrom(hits,question,budget), opened:hits.length, searched:0 };
  }
  const stop = new AbortController();
  const end = deadlines.get(ctx) ?? Date.now() + (depth === "deep" ? 25000 : board ? 11500 : depth === "quick" ? 9500 : 19000);
  deadlines.set(ctx, end);
  const left = end - Date.now();
  if (left < 3500) throw new UserError("Research time is up. Use only the pages already read and say what is still missing. Do not search again.");
  signal = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(left)]);
  const terms = topicTerms(question);
  const pages = new Map<string,Page>();
  const addresses:string[] = [];
  const tried = new Set<string>();
  const leads = new Map<string,Lead>();
  let scanned = false, connected = false, good = 0, searching = true, officialSettled = false;
  function enough() {
    if (searching || depth === "deep" || good < 3 || scanned) return;
    if ([...leads.keys()].some(url => rank(url) === 2) &&
        (!officialSettled || refinement(question, [...leads.values()], [...pages.values()],today))) return;
    stop.abort();
  }
  const searchesDone = Promise.withResolvers<void>();
  async function scan(bytes: Buffer, signal: AbortSignal) {
    // A scan needs a model slot. Keep early PDFs until the concurrent searches release theirs.
    if (searching) await bounded(searchesDone.promise, signal);
    if (scanned) return "";
    scanned = true;
    const parts = [1,2].map(i => ({ label: "Page " + i, text: "" }));
    await readPictures({ ...ctx, signal }, { pdf: bytes.toString("base64") }, parts, true);
    return parts.map(p => p.text).join("\n");
  }
  async function read(url: string, host?: string) {
    if (signal.aborted || tried.has(url) || tried.size >= limit) return;
    tried.add(url);
    const page = await track(ctx, "Reading " + publicUrl(url).hostname + " …", () => researchPage(url, check, signal, host, scan), p => p.url)
      .finally(() => { if (rank(url) === 2) officialSettled = true; });
    if (pages.has(page.url)) return;
    if (/\.pdf$/i.test(publicUrl(page.url).pathname) && [...pages.values()].some(p => p.body === page.body)) return;
    addresses.push(url);
    pages.set(page.url, page);
    if (page.body.length > 400 && overlap(page.body, terms) >= 2 && factsFrom([page], question).length) good++;
    enough();
  }
  const order = (a: {url:string; title:string}, b: {url:string; title:string}) =>
    (/\b(?:latest|last|newest|current|recent)\b/i.test(question) ? sourceYear(b.title) - sourceYear(a.title) : 0) ||
    rank(b.url) - rank(a.url) || overlap(b.title, terms) - overlap(a.title, terms);
  // Start a read for each completed query while other searches are still in flight.
  const early: Promise<unknown>[] = [];
  // A slow search service can consume the entire quick budget. Give the board a head start.
  const fallback=()=>{
    if(!board || leads.size || tried.has(board.listing))return;
    early.push(read(board.listing).catch(()=>{}));
    // A script-only listing may have no readable anchors on the first visit.
    if(!matched.length)for(const url of board.seeds.slice(0,2))early.push(read(url).catch(()=>{}));
  };
  // Start the official reads on the next tick. A large PDF needs the full quick budget.
  const slow=board ? setTimeout(fallback,0) : undefined;
  for (let i = 0; i < plan.length && !signal.aborted; i += 3) {
    await Promise.allSettled(plan.slice(i,i+3).map(async (q,j) => {
      const hits = await track(ctx, "Searching " + (i+j+1) + " of " + plan.length + " · " + q, () => search(q, signal));
      if (!hits) return;
      connected = true;
      for (const h of hits) {
        try { check(h.url); leads.set(h.url, h); } catch { /* Never open or reuse an unsafe lead. */ }
      }
      const first = hits.sort(order).find(h => leads.has(h.url) && !tried.has(h.url));
      if (first && tried.size < limit-1) early.push(read(first.url).catch(() => {}));
    }));
  }
  clearTimeout(slow);
  fallback();
  searching = false;
  searchesDone.resolve();
  enough();
  await Promise.allSettled(early);
  if (!connected && !pages.size && !matched.length) throw new MissingEvidence("Web search is unavailable. I couldn’t verify this. Please send a public notice or PDF.");
  const main = [...leads.values()].filter(h => !tried.has(h.url)).sort(order);
  if (!pages.size) await Promise.allSettled(main.slice(0,2).map(hit => read(hit.url)));
  // Only the first set of pages can supply a link. Never recurse from a follow-up.
  const linked = [...pages.values()].flatMap(p => p.links.map(l => ({ ...l, host: publicUrl(p.url).hostname,
    score: overlap(l.text + " " + l.url, terms) + Number(/\.pdf\b/i.test(l.url)) })))
    .filter(l => l.score && !tried.has(l.url) && !publicUrl(l.url).search && /\.pdf$/i.test(l.url))
    .sort((a,b) => rank(b.url) - rank(a.url) || b.score - a.score);
  const primary = !officialSettled && main[0] && rank(main[0].url) === 2 ? main.shift() : undefined;
  const rest = [...(primary ? [{ ...primary, host: undefined }] : []), ...linked.slice(0,1),
    ...main.map(l => ({ ...l, host: undefined })), ...linked.slice(1)];
  const first = [...leads.values()].sort(order);
  const reserved = refinement(question, first, [...pages.values()],today) ? 1 : 0;
  for (let i = 0; i < rest.length && tried.size < limit-reserved && !signal.aborted; i += 3)
    await Promise.allSettled(rest.slice(i,i+Math.min(3, limit-reserved-tried.size)).map(l => read(l.url, l.host)));
  const retry = refinement(question, first, [...pages.values()],today);
  if (retry && tried.size < limit && !signal.aborted && !plan.includes(retry)) {
    try {
      clean(retry);
      plan.push(retry);
      const hits = await track(ctx, "Checking official titles · " + retry, () => search(retry, signal));
      const next = hits?.sort(order).find(h => rank(h.url) === 2 && !tried.has(h.url));
      if (next) await read(next.url);
    } catch { ctx.signal?.throwIfAborted(); } // Keep the first evidence if refinement fails.
  }
  ctx.signal?.throwIfAborted();
  const usable=[...pages.values()].filter(p=>matchesExam(p,question) && (!board || rank(p.url)===2));
  const facts = factsFrom(usable, question, budget);
  if(board){
    const confirmed=usable.filter(p=>board.subject.test(p.title+" "+p.body.slice(0,2000)));
    await saveNotices(ctx.db,board,confirmed).catch(()=>{});
  }
  if(matched.length && !facts.some(f=>fieldScore(f.quote,question)>=20))
    return {facts:matched,opened:matched.length,searched:plan.length,stored:true};
  if (facts.length && !refinement(question,first,[...pages.values()],today) && addresses.every(a => cachedPage(a, check))) {
    if (questions.size >= 40) questions.delete(questions.keys().next().value!);
    questions.set(key,{until:Date.now()+listingLifetime,addresses});
  }
  return { facts, opened: pages.size, searched: plan.length };
}

registerTool(defineTool({
  name: "research", kind: "read", perm: "assistant.use", untrustedText: true, schema: input,
  description: "Use first for notifications, vacancies, cut-offs, calendars, comparisons, current affairs and topic weightage. Leave currentAffairs on auto, also for questions about exams, dates and vacancies. Only for a quiz made from the news set it to today or this_week, with quizSize up to 10. Status 'Quiz delivered' means the answer key, dates and links are shown in the Sources card. Present the question texts verbatim as a practice list without answers, then point to the answer key below. For other research cite URLs and dates. New or last means latest published cycle. Search before asking for a year. Show available stages and categories, year first. Give a short question and up to 5 optional queries (2–300 characters each). Include broad and official queries. For a handout use make_file for a one-page PDF with plain formulas.",
  async prepare(ctx, args) {
    const timeout = AbortSignal.timeout(60000);
    const signal = ctx.signal ? AbortSignal.any([timeout, ctx.signal]) : timeout;
    try {
      const displayed = quizzes.get(ctx);
      if (displayed && args.currentAffairs) return {kind:"answer",model:displayed};
      if (args.currentAffairs) {
        const group = sourceGroup(ctx);
        if (group.sent) throw new UserError("The sources are already displayed. Do not repeat the search.");
        const check = await guard(ctx,args.question,true);
        const pages = await track(ctx,"Reading dated government releases",() =>
          dailyNews(ctx.now,args.currentAffairs!,check,signal)).catch(()=>[]);
        ctx.signal?.throwIfAborted();
        const size=args.quizSize??10;
        const facts=await track(ctx,"Checking the answer key",()=>makeQuiz({...ctx,signal},pages,size));
        if (!facts.length) throw new UserError("I could not verify releases in that period. Check the daily bulletin at " + releases);
        group.card.items.push(...facts.map(({title,url,quote,checkedAt})=>({title:sourceTitle(title,checkedAt),url,quote})));
        group.sent = true;
        // A repeated request in the same turn is a successful read of the displayed quiz.
        // Keep the key on the dated card. The practice list in chat must use the same questions.
        const model = {status:"Quiz delivered", requested:size, verified:facts.length,
          delivered:"Questions, answers, publication dates and direct links are visible in the Sources card.",
          // Background paragraphs can mention older events. Only pass the checked pair to the writer.
          facts:facts.map(({url,date,title})=>({url,date,quote:title.slice(0,-(" · "+date).length)})),
          message:facts.length===size ? "Your quiz is ready. Each question below links to its dated source and includes the answer." :
            "I could verify only part of the quiz. The questions below link to their dated sources and include answers."};
        quizzes.set(ctx,model);
        return {kind:"answer",card:group.card,model};
      }
      const resultSet = await bounded(investigate(ctx, args, signal), signal);
      const { facts: readings, opened, searched } = resultSet;
      const stored="stored" in resultSet && resultSet.stored;
      const facts = readings.map(({checkedAt,...fact})=>({...fact,
        title:stored&&checkedAt?sourceTitle(fact.title+" · saved copy",checkedAt):fact.title,
        ...timeContext(fact.passages.join(" "),todayIST(ctx.now))}));
      if (!facts.length) throw new MissingEvidence("I couldn’t verify this from the available public pages. Please share a source.");
      const result = ctx.results?.add({ title: args.question, basis: "Public sources · official and newer evidence first", asOf: ctx.now.toISOString(),
        source: { tool: "research", args }, columns: [
          { key: "title", label: "Source", type: "text" }, { key: "date", label: "Published", type: "date" },
          { key: "subject", label: "Exam", type: "text" }, { key: "vacancies", label: "Vacancies", type: "number" },
          { key: "eventDate", label: "Date in quote", type: "date" }, { key: "quote", label: "Evidence", type: "text" },
          { key: "url", label: "Link", type: "text" }, { key: "note", label: "Check", type: "text" }],
        rows: readings.map(({ passages: _passages, checkedAt: _checked, ...f }) => ({ ...f, cycle: f.cycle ?? null, official: f.official ? "Yes" : "No" })) });
      const group = sourceGroup(ctx);
      for (const { title, url, quote, checkedAt, official, passages } of readings) {
        group.evidence.set(url,{title,url,quote,official,excerpts:passages.join("\n"),thin:false});
        if (!group.card.items.some(i => i.url === url)) group.card.items.push({
          title:sourceTitle(stored&&checkedAt?title+" · saved copy":title,checkedAt), url, quote });
      }
      const card = group.sent ? undefined : group.card;
      group.sent = true;
      return { kind: "answer", card, model: { ref: result?.ref, searched, opened, facts,
        timing:"Past windows are over. Say was planned and the window is over. Prefer later result or admit-card notices with actual dates. Do not read the same URL twice.",
        savedCopy:stored?"The Sources card already shows when this was checked. Quote just the requested line verbatim with its field label. Keep times exactly as printed in 24-hour notation. For a total give only the total. Never assign column names from a flattened table. For a category list copy every category including the final row. No extra dates, page numbers or repeated citations. Do not claim a fresh search or that no update exists.":undefined,
        instruction: "Answer now from the passages. Link every fact. For comparisons give a short table with PDF page numbers and identify missing fields. For exam dates quote the conducted sentence with both complete dates exactly as printed. For a cut-off name the cycle on the score sheet and stage. Never label an older cycle latest if a newer cycle is mentioned. Prefer current official evidence and state disagreements. Count verified points and offer Find more if short. Never infer missing figures, dates or unclear scans." } };
    } catch (e) {
      ctx.signal?.throwIfAborted();
      const summary = e instanceof UserError ? e.message : "The search did not finish. I could not verify these facts.";
      const board=boardFor(args.question);
      if (board && e instanceof MissingEvidence && !args.currentAffairs) {
        const message="I could not verify this in a public notice. Check the official "+board.name+" listing.";
        return {kind:"answer",card:{type:"sources",items:[{title:"Open official listing",url:board.listing,quote:message}]},
          model:{unavailable:true,message,manual:board.listing,instruction:"Give the official link for a manual check. Do not give any figure or claim to have read this listing."}};
      }
      return { kind: "answer", summary, model: { unavailable: true, message: summary,
        instruction: "No supporting pages. Answer only that you could not verify it. Never fill gaps from memory. Offer Find more." } };
    }
  },
}));
