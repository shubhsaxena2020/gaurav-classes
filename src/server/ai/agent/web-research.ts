import { z } from "zod";
import { UserError } from "@/lib/errors";
import { defineTool, registerTool, type ToolCtx } from "./tools";
import { guard, sourceGroup } from "./web";
import { bounded, publicUrl } from "./web-fetch";
import { official, researchPage } from "./web-reader";
import { search } from "./web-search";

type Page = Awaited<ReturnType<typeof researchPage>>;
const input = z.strictObject({ question: z.string().trim().min(3).max(250),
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
const datePattern = /\b(?:20\d\d[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]20\d\d|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*,?\s+20\d\d|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+20\d\d)\b/i;
export function day(text: string) {
  const raw = text.replace(/T\d\d:.*/, "").match(datePattern)?.[0];
  if (!raw) return null;
  const month = raw.match(/[a-z]{3}/i)?.[0].toLowerCase();
  const numbers = raw.match(/\d+/g)!.map(Number);
  const [y,m,d] = month ? [numbers[1], "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(month) + 1, numbers[0]]
    : numbers[0] > 31 ? numbers : numbers.reverse();
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCDate() === d && date.getUTCMonth() === m - 1 ? date.toISOString().slice(0,10) : null;
}
const tokens = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [])
  .filter(t => !/^(the|and|for|are|make|report|this|from|what|compare|find|with|latest|official|please|research|about|that|give|page)$/.test(t)));
const overlap = (s: string, terms: Set<string>) => [...tokens(s)].filter(t => terms.has(t)).length;

// Prefer whole lines (including table rows) and keep short headings with what follows.
function excerpts(body: string, terms: Set<string>, budget: number) {
  const parts: string[] = [];
  let current = "";
  for (const line of body.split("\n")) {
    for (const piece of line.match(/.{1,260}(?:\s|$)|.{1,260}/gu) ?? []) {
      if (current.length > 60 && current.length + piece.length > 260) {
        parts.push(current);
        current = "";
      }
      current += (current ? "\n" : "") + piece.trim();
    }
  }
  if (current) parts.push(current);
  const ranked = [...new Set(parts)].map((part,i) => ({ part, i, score: overlap(part, terms) }))
    .sort((a,b) => b.score - a.score);
  if (!ranked[0]?.score) return;
  const chosen = [];
  for (const item of ranked) {
    if (chosen.length === 6 || budget <= 0) break;
    const text = item.part.slice(0, budget);
    chosen.push({ i: item.i, text });
    budget -= text.length;
  }
  return { quote: chosen[0].text.slice(0,175), passages: chosen.sort((a,b) => a.i - b.i).map(p => p.text) };
}

export function factsFrom(pages: Page[], question: string, total = 9000) {
  const terms = tokens(question);
  const facts = pages.flatMap(page => {
    const sought = question.match(/\b(?:SSC\s+(?:CGL|CHSL)|UPSSSC\s+PET|IBPS\s+PO|Bank\s+PO|UPSC|RRB\s+NTPC)\b/gi);
    if (sought && !sought.some(exam => (page.title + " " + page.body + " " + page.url).toLowerCase().includes(exam.toLowerCase())) &&
        !official(publicUrl(page.url).hostname)) return [];
    const evidence = excerpts(page.body, terms, Math.min(1200, Math.floor(total / pages.length)));
    if (!evidence) return [];
    const { quote, passages } = evidence;
    const date = day(page.date) ?? day(page.body.match(/(?:issued|published|updated|dated|posted|notice date)\s*(?:on)?\s*[:.-]?\s*.{0,25}/i)?.[0] ?? "");
    const metric = /(\d[\d,]*)\s+(?:vacancies|posts|openings)\b|(?:vacancies|posts|openings)\s*[:–-]?\s*(\d[\d,]*)/i.exec(quote);
    const amount = metric ? Number((metric[1] ?? metric[2]).replaceAll(",", "")) : null;
    const eventDate = day(quote);
    const subject = (quote.match(/\b(?:SSC\s+(?:CGL|CHSL)|UPSSSC\s+PET|IBPS\s+PO|Bank\s+PO|UPSC|RRB\s+NTPC)\b/i)?.[0] ?? "").toUpperCase();
    return [{ title: page.title, url: page.url, official: rank(page.url) === 2, date, quote, passages, eventDate, vacancies: amount, subject }];
  }).sort((a,b) => Number(b.official) - Number(a.official) || (b.date ?? "").localeCompare(a.date ?? ""));
  return facts.map((f, i) => {
    const conflict = facts.slice(0, i).find(g => f.subject && g.subject === f.subject &&
      (f.vacancies !== null && g.vacancies !== null && f.vacancies !== g.vacancies ||
       f.eventDate && g.eventDate && f.eventDate !== g.eventDate && /deadline|last date/i.test(f.quote) && /deadline|last date/i.test(g.quote)));
    return { ...f, note: conflict ? "Sources disagree. Check the official or newer notice first at " + conflict.url : "" };
  });
}

async function track<T>(ctx: ToolCtx, label: string, run: () => Promise<T>) {
  const id = crypto.randomUUID();
  const step = (status: "running" | "done" | "failed") => ctx.emit?.({ type: "step", step: { id, label, status } });
  step("running");
  try { const result = await run(); step("done"); return result; }
  catch (e) { step("failed"); throw e; }
}

async function investigate(ctx: ToolCtx, args: z.infer<typeof input>, signal: AbortSignal) {
  const { question, depth = "standard" } = args;
  const [queries, limit] = depth === "deep" ? [5,10] : depth === "quick" ? [2,4] : [3,7];
  const plan = args.queries?.length ? [...new Set(args.queries)] : searches(question, queries, ctx.now);
  const clean = await guard(ctx, question);
  clean(question);
  plan.forEach(clean);
  const check = await guard(ctx, question, true);
  const hits = [];
  for (let i = 0; i < plan.length; i += 3)
    hits.push(...await Promise.all(plan.slice(i,i+3).map((q, j) => track(ctx, "Searching " + (i+j+1) + " of " + plan.length + " · " + q,
      () => search(q, signal)))));
  if (hits.every(h => h === null)) throw new UserError("Web search is unavailable. I couldn’t verify this. Please send a public notice or PDF.");
  const terms = tokens(question);
  const leads = [...new Map(hits.flatMap(h => h ?? []).map(h => [h.url, h])).values()]
    .sort((a,b) => rank(b.url) - rank(a.url) || overlap(b.title, terms) - overlap(a.title, terms));
  const pages = new Map<string,Page>();
  const tried = new Set<string>();
  async function read(url: string, host?: string) {
    if (tried.has(url) || tried.size >= limit) return;
    tried.add(url);
    const page = await track(ctx, "Reading " + publicUrl(url).hostname + " …", () => researchPage(url, check, signal, host));
    pages.set(page.url, page);
  }
  const main = leads.slice(0, limit - 1);
  for (let i = 0; i < main.length; i += 3)
    await Promise.allSettled(main.slice(i,i+3).map(hit => read(hit.url)));
  // Only the first set of pages can supply a link. Never recurse from a follow-up.
  const linked = [...pages.values()].flatMap(p => p.links.map(l => ({ ...l, host: publicUrl(p.url).hostname,
    score: overlap(l.text + " " + l.url, terms) + Number(/\.pdf\b/i.test(l.url)) })))
    .filter(l => l.score && !tried.has(l.url)).sort((a,b) => rank(b.url) - rank(a.url) || b.score - a.score);
  const rest = [...linked, ...leads.slice(main.length).map(l => ({ ...l, host: undefined }))];
  for (let i = 0; i < rest.length && tried.size < limit && !signal.aborted; i += 3)
    await Promise.allSettled(rest.slice(i,i+3).map(l => read(l.url, l.host)));
  signal.throwIfAborted();
  return { facts: factsFrom([...pages.values()], question, depth === "quick" ? 3000 : depth === "deep" ? 9000 : 7000), opened: pages.size, searched: plan.length };
}

registerTool(defineTool({
  name: "research", kind: "read", perm: "assistant.use", untrustedText: true, schema: input,
  description: "Use first for research, exam calendars, notifications, comparisons, current affairs or previous-year topics. Give a question (3–250 characters) and optionally up to 5 targeted queries (2–300 characters each). Cite URLs and dates. Prefer official then newer evidence. Use the reference for reports, slides and charts.",
  async prepare(ctx, args) {
    const timeout = AbortSignal.timeout(60000);
    const signal = ctx.signal ? AbortSignal.any([timeout, ctx.signal]) : timeout;
    try {
      const { facts, opened, searched } = await bounded(investigate(ctx, args, signal), signal);
      if (!facts.length) throw new UserError("I couldn’t verify this from the available public pages. Please share a source.");
      const result = ctx.results?.add({ title: args.question, basis: "Public sources · official and newer evidence first", asOf: ctx.now.toISOString(),
        source: { tool: "research", args }, columns: [
          { key: "title", label: "Source", type: "text" }, { key: "date", label: "Published", type: "date" },
          { key: "subject", label: "Exam", type: "text" }, { key: "vacancies", label: "Vacancies", type: "number" },
          { key: "eventDate", label: "Date in quote", type: "date" }, { key: "quote", label: "Evidence", type: "text" },
          { key: "url", label: "Link", type: "text" }, { key: "note", label: "Check", type: "text" }],
        rows: facts.map(({ passages: _passages, ...f }) => ({ ...f, official: f.official ? "Yes" : "No" })) });
      const group = sourceGroup(ctx);
      for (const { title, url, quote } of facts)
        if (!group.card.items.some(i => i.url === url)) group.card.items.push({ title, url, quote });
      const card = group.sent ? undefined : group.card;
      group.sent = true;
      return { kind: "answer", card, model: { ref: result?.ref, searched, opened, facts,
        instruction: "Use only the passages. Link every fact to its page. Compare figures, periods and dates yourself across sources even when note is empty. Prefer current official evidence. State disagreements and missing facts. Never infer currency or completeness." } };
    } catch (e) {
      ctx.signal?.throwIfAborted();
      const summary = e instanceof UserError ? e.message : "The search did not finish. I could not verify these facts.";
      return { kind: "answer", summary, model: { unavailable: true, message: summary } };
    }
  },
}));
