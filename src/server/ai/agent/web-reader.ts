import { createHash } from "node:crypto";
import { parse } from "next/dist/compiled/node-html-parser";
import { extractPdfText } from "../testgen/extract";
import { bounded, fetchPage, publicUrl } from "./web-fetch";
import { checkSite } from "./web-robots";
import { day } from "./web-dates";

export function official(host: string) {
  if(host.toLowerCase()==="upidadv.up.gov.in")return true;
  return /(^|\.)(ssc\.gov\.in|ibps\.in|sbi\.bank\.in|ctet\.nic\.in|cdnbbsr\.s3waas\.gov\.in|uppbpb\.gov\.in|rrb[a-z0-9-]*\.gov\.in|upsssc\.gov\.in|upessc\.up\.gov\.in|joinindianarmy\.nic\.in|afcat\.cdac\.in|afcat\.edcil\.co\.in|careerairforce\.gov\.in|upsc\.gov\.in|nda\.nic\.in)$/i.test(host.replace(/\.$/, ""));
}

// Avoid section numbers such as "3.3 Vacancies" in the notice.
export const vacancyCount = /(?<![\d.,])(\d[\d,]*)\s+(?:tentative\s+)?(?:vacancies|posts|openings)\b|(?:vacancies|posts|openings)\s*[:–-]\s*(\d[\d,]*)(?![\d,]|\.\d)/i;

// A notice repeats its title on many pages. Prefer a measured value over title matches.
export function fieldScore(part: string, focus: string) {
  if (/main/i.test(focus) && /main examination/i.test(part) && /(?:January|February|March|April|May|June|July|August|September|October|November|December)[, ]+20\d\d/i.test(part)) {
    if (/result/i.test(focus) && /result of (?:the )?(?:online examination [–-] )?main/i.test(part))return 54;
    if (!/result|letter|admit|marks|pattern|cut.?off|fee/i.test(focus) && /main examination[: ]/i.test(part))return 49;
  }
  if (/syllabus|curriculum|subjects|exam pattern/i.test(focus)) {
    const stage = (text: string) => /\btier[ –-]*(II|I|2|1)\b/i.exec(text)?.[1].toUpperCase().replace("II","2").replace("I","1");
    const target = stage(focus), found = stage(part);
    if (target && found && target !== found) return 0;
    const headings = /(?:indicative )?syllabus|scheme of (?:the )?(?:tier|examination)|subjects? (?:of|for) (?:the )?(?:exam|test)/i;
    const subjects = part.match(/general intelligence|quantitative aptitude|english (?:language|comprehension)|general awareness|numerical ability|reasoning ability|mathematical abilities|computer knowledge/gi);
    if (headings.test(part) || (subjects?.length ?? 0) >= 2 || subjects && /\b(?:marks|questions|25)\b/i.test(part))
      return (target && target === found ? 50 : 30) + Math.min(subjects?.length ?? 0, 5);
  }
  if (/fee|charge/i.test(focus) && /inclusive of gst/i.test(part) && /(?:₹|rs\.?)\s*\d/i.test(part))return 58;
  if (/forthcoming|planned|month|schedule|when/i.test(focus) && /main|prelim|phase|result/i.test(focus) &&
    /(?:phase|prelim|main|result).{0,60}(?:january|february|march|april|may|june|july|august|september|october|november|december).{0,24}20\d\d/i.test(part))return 40;
  if (/negative marking|wrong answer|penalty/i.test(focus) && /negative marking of [\d.]+ marks?/i.test(part)) return 55;
  if (/call letter|admit card/i.test(focus) && /(?:call letter|admit card).{0,100}\b20\d\d/i.test(part))return 60;
  if (/birth|age limit/i.test(focus) && /born not earlier than .{1,36}and not later than .{1,28}20\d\d/i.test(part)) return 65;
  if (/admit card|e-admit|call letter/i.test(focus) && /admit card|call letter/i.test(part) &&
      /issued|available|download/i.test(part)) return 50;
  if (/birth|age limit/i.test(focus) && /born (?:not|between)/i.test(part)) return 50;
  if (/\b(?:marks|weight|how many questions|duration|minutes|how long|MCQs|pattern)\b/i.test(focus) &&
      /\b(?:marks|MCQs|minutes|duration|hours|[a-z]+ 25 50)\b/i.test(part) && /\d/.test(part)){
    const terms=focus.match(/mathematics|quantitative aptitude|general ability test|MCQs|total|reasoning|preliminary/gi)??[];
    if(terms.some(term=>part.toLowerCase().includes(term.toLowerCase())))return 48;
    if(/total\s+\d+|duration of examination/i.test(part))return 28;
  }
  if (/\b(?:fees?|charges?)\b/i.test(focus) && /(?:₹|rs\.?)\s*\d+/i.test(part) &&
    /(?:fee of|GST|SC\/ST|OBC|[Pp]aper.I & II)/i.test(part))return 39;
  if (/\b(?:vacanc(?:y|ies)|posts)\b/i.test(focus) && /vacancies/i.test(part) && /\btotal\s+\d+(?:\s+\d+)+/i.test(part))return 32;
  if (/\b(?:apply\w*|application|registration|submission)\b/i.test(focus) &&
      !/fees?|charges?/i.test(focus) && /(?:submission|receipt) of (?:online )?applications/i.test(part) && day(part))return 55;
  if (/registration|apply|application/i.test(focus) && !/fees?|charges?/i.test(focus) &&
      /online registration|filling up of application/i.test(part) && day(part))return 38;
  if (/date|when|schedule/i.test(focus) && /date of (?:the )?examination/i.test(part) && day(part))return 32;
  if (/result/i.test(focus) && /(?:result|declaration).{0,50}(?:main|prelim).{0,25}20\d\d/i.test(part))return 32;
  if (/\bfees?\b/i.test(focus) && !/\b(?:date|deadline|when)\b/i.test(focus) &&
      /fee payable\s*:?\s*(?:₹|rs\.?|inr)\s*\d/i.test(part)) return 45;
  if (/\b(?:window|dates?|comparison|compare|changes?)\b/i.test(focus) &&
    !/\b(?:vacancies|posts|openings)\b/i.test(part) &&
    /(?:submission|correction|receipt|last date|online fee payment)/i.test(part) && day(part)) return 23;
  if (/\b(?:schedule|dates?|when|held|conducted)\b/i.test(focus) && !/\b(?:posts|vacancies|cut[ -]?offs?|fees?)\b/i.test(focus) &&
      /\b(?:conducted|held|scheduled|rescheduled)\b/i.test(part) && /\b\d{1,2}[./-]\d{1,2}[./-]20\d\d\b/.test(part))
    return /\b(?:was|were)\s+(?:conducted|held)\b/i.test(part) ? 40 : 25;
  if (/\b(?:schedule|dates?|when)\b/i.test(focus) && /commencement|time[- ]table|held|conducted|scheduled/i.test(part) && day(part)) return 24;
  if (/cut[ -]?offs?/i.test(focus) && /\b(?:gen|general|ews|obc|unreserved|ur|sc|st)\b/i.test(part) &&
      /(?:\b(?:gen\.?|general|ews|obc|unreserved|ur|sc|st)\s*[|:(]?\s*(?:gen\)?\s*)?\d{1,3}(?:\.\d+)?(?![.\d])|final\)?\s+\d+)/i.test(part))
    return /\b(?:gen|general)\b/i.test(part) && /\bgeneral\b/i.test(focus) ? 40 : 35;
  if (/\b(?:vacanc(?:y|ies)|posts|openings)\b/i.test(focus) &&
      /vacanc(?:y|ies)|posts|openings|पदों/i.test(part)) {
    if (vacancyCount.test(part.replace(/approx\.(?=\d)/gi, "approx. "))) return 30;
    return /vacanc(?:y|ies)|पदों/i.test(part) ? 6 : 1;
  }
  if (/\bfees?\b/i.test(focus) && /fees?/i.test(part) && /(?:₹|rs\.?|inr)\s*\d/i.test(part)) return /fee payable|fee of/i.test(part) ? 46 : 20;
  if (/\bage\b/i.test(focus) && /age/i.test(part) && /\d+\s*years/i.test(part)) return 20;
  if (/cut[ -]?off/i.test(focus) && /cut[ -]?off/i.test(part) && /\d/.test(part))
    return /cut[ -]?offs?(?: marks)?\s*[:=-]?\s*\d{1,3}\b/i.test(part) ? 20 : 8;
  return 0;
}

// Every quote is a contiguous slice of the page's extracted text. Rank nearby sentences together.
export function passages(text: string, focus: string) {
  const tokens = (s: string) => s.toLowerCase().match(/[\p{L}\p{M}\d]{3,}/gu) ?? [];
  const words = new Set(tokens(focus).filter(w => !/^(the|and|for|what|from|this|page|read|with|show|https)$/.test(w)));
  const parts = text.match(/.{1,220}(?:[.!?](?:\s|$)|$)|.{1,220}(?:\s|$)|.{1,220}/gu) ?? [];
  const ranked = parts.map((part, i) => ({
    i, score: fieldScore(part, focus) + new Set(tokens(part).filter(w => words.has(w))).size,
  })).sort((a, b) => b.score - a.score);
  if (!ranked.length) throw Error("No readable text");
  const quote = parts[ranked[0].i].trim();
  const keep = new Set<number>();
  for (const { i } of ranked) {
    for (const j of [i, i - 1, i + 1]) if (parts[j] && keep.size < 24) keep.add(j);
    if (keep.size >= 24) break;
  }
  const excerpts = [...keep].sort((a, b) => a - b).map(i => (i && !keep.has(i - 1) ? " … " : "") + parts[i]).join("");
  return { quote, excerpts };
}

export type Page = { title: string; url: string; body: string; date: string; links: { url: string; text: string }[]; checkedAt?: number; storable?: boolean };
type Scan = (bytes: Buffer, signal: AbortSignal) => Promise<string>;
export const listingLifetime = 30 * 60 * 1000;
const indiaTime = new Intl.DateTimeFormat("en-GB",{ timeZone:"Asia/Kolkata",hour:"2-digit",minute:"2-digit" });
export function sourceTitle(title:string, checkedAt = Date.now(), line?:string) {
  const date = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata"}).format(checkedAt);
  const label=title + " · checked at " + indiaTime.format(checkedAt) + " IST · " + date;
  // Only the label and URL are rendered. Keep tool delimiters out of the link text.
  return line && !/[<>]|TOOL_DATA/i.test(line) ? label+" · "+line : label;
}
const cache = new Map<string, { page: Page; until: number; path: string[] }>();
export function cachedPage(raw: string, check: (address: string) => void, host?: string) {
  const saved = cache.get(publicUrl(raw).href);
  if (!saved || saved.until <= Date.now()) return;
  for (const address of saved.path) {
    check(address);
    if (host && publicUrl(address).hostname !== host) throw Error("Link left the site");
  }
  return saved.page;
}

export async function researchPage(raw: string, check: (address: string) => void, parent: AbortSignal, host?: string, scan?: Scan, fresh = false): Promise<Page> {
  const key = publicUrl(raw).href;
  parent.throwIfAborted();
  const saved = !fresh && cachedPage(raw, check, host);
  if (saved) return saved;
  const path: string[] = [];
  // Long official notices can take longer to extract than the short listing deadline.
  const notice = official(publicUrl(raw).hostname) && /\.pdf$/i.test(publicUrl(raw).pathname);
  const signal = AbortSignal.any([parent, AbortSignal.timeout(notice ? 35_000 : fresh ? 22_000 : 12_000)]);
  async function verify(address: string) {
    check(address);
    if (host && publicUrl(address).hostname !== host) throw Error("Link left the site");
    await checkSite(address, signal);
    path.push(address);
  }
  const page = await extract(raw, verify, signal, true, scan);
  if (!page.body.trim()) throw Error("No readable text");
  if (!page.cacheable || page.body.length < 25 || path.some(a => publicUrl(a).search)) return page;
  const result = { ...page, storable:path.every(a=>official(publicUrl(a).hostname)) };
  if (fresh) return result;
  if (cache.size >= 40) cache.delete(cache.keys().next().value!);
  // Even a dated HTML page can be a changing notice board.
  const lifetime = page.pdf ? 24 * 60 * 60 * 1000 : listingLifetime;
  cache.set(key, { page:result, until: page.checkedAt + lifetime, path });
  return result;
}

// Keep URL checks and cancellation per caller. Only concurrent parsing of identical official bytes is shared.
const parsing = new Map<string, ReturnType<typeof extractPdfText>>();
function parsePdf(bytes: Buffer, notice: boolean) {
  const limits = { hardMaxPages: 600, maxPages: bytes.length > 10_000_000 ? 20 : 600,
    maxChars: 1_500_000, timeoutMs: notice ? 25_000 : 10_000, allowPartialOnTimeout: notice };
  if (!notice) return extractPdfText(bytes, limits);
  const key = createHash("sha256").update(bytes).digest("hex");
  const pending = parsing.get(key);
  if (pending) return pending;
  const job = extractPdfText(bytes, limits).finally(() => parsing.delete(key));
  parsing.set(key, job);
  return job;
}

async function extract(raw: string, check: (address: string) => void | Promise<void>, signal: AbortSignal, research: boolean, scan?: Scan) {
  const { bytes, type, url, cacheable } = await fetchPage(raw, signal, check);
  let title = url.hostname;
  let date = "";
  const links: Page["links"] = [];
  let text: string;
  let partial = false;
  if (type === "application/pdf") {
    const pdf = await bounded(parsePdf(bytes, research && official(url.hostname)), signal);
    text = pdf.pages.join("\f");
    partial = pdf.truncated;
    if (partial) title += " · partial, read through PDF page " + pdf.pages.length;
    if (!text.trim() && scan && official(url.hostname)) {
      text = await scan(bytes, signal);
      title += " · scanned notice, first two pages at most";
    }
    if (!text.trim()) throw Error("No readable text");
  } else if (type === "text/plain") text = bytes.toString("utf8");
  else {
    // ASP.NET notice boards embed megabytes of view state in invisible form inputs.
    // Do not feed those attributes to the synchronous DOM parser.
    const html = bytes.toString("utf8").replace(/<input\b[^<>]*>/gi, "")
      .replace(/<([a-z][\w:-]*)\s[^<>]*>/gi, (tag, name) => {
        const end = tag.endsWith("/>") ? " />" : ">";
        if (/\s(?:hidden(?=[\s=>])|aria-hidden\s*=\s*["']?true|style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])))/i.test(tag))
          return "<" + name + " hidden" + end;
        return /^(a|time|meta)$/i.test(name) ? tag : "<" + name + end;
      });
    // Reparenting thousands of unclosed elements can block the event loop past the deadline.
    const root = parse(html, { parseNoneClosedTags: true });
    const main = root.querySelector("main") ?? root.querySelector("body") ?? root;
    title = root.querySelector("title")?.text.trim().slice(0, 160) || title;
    for (const meta of root.querySelectorAll("meta")) {
      const key = meta.getAttribute("property") || meta.getAttribute("name");
      const value = meta.getAttribute("content") || "";
      if (/^(?:robots|gauravclassesresearch)$/i.test(key ?? "") && /\b(?:none|noai|nosnippet|noarchive)\b/i.test(value))
        throw Error("Publisher does not permit excerpts");
      if (/^(?:article:published_time|date|datePublished)$/i.test(key ?? "")) date = value.slice(0, 40);
    }
    for (const el of main.querySelectorAll("[hidden], script, style, noscript, svg, template, head, textarea")) el.remove();
    if (research) {
      date ||= root.querySelector("time")?.getAttribute("datetime") ?? "";
      for (const a of main.querySelectorAll("a").slice(0, 400)) {
        const href = a.getAttribute("href");
        if (!href || href.startsWith("#") || href.length > 1024) continue;
        try {
          const to = publicUrl(new URL(href, url).href);
          if (to.hostname === url.hostname && to.href !== url.href) links.push({ url: to.href, text: a.text.trim().slice(0, 160) });
        } catch { /* Skip non-public links. */ }
      }
    }
    if (research) {
      for (const el of main.querySelectorAll("nav, footer, aside")) el.remove();
      for (const row of main.querySelectorAll("tr")) {
        const cells = row.querySelectorAll("th, td").map(cell => cell.text.replace(/\s+/g, " ").trim());
        if (cells.length) row.set_content("\n" + cells.join(" | ").replaceAll("<", "&lt;") + "\n");
      }
    }
    text = main.structuredText;
  }
  const body = (research ? text.replace(/[^\S\n\f]+/g, " ").replace(/ *\n[ \n]*/g, "\n").replace(/^[ \n]+|[ \n]+$/g,"") : text.replace(/\s+/g, " ").trim()).slice(0, type === "application/pdf" ? 1_500_000 : 250_000);
  if (/\b(?:access denied|verify you are human|enable cookies to continue|sign in to continue|automated access is prohibited)\b/i.test(body))
    throw Error("Restricted page");
  signal.throwIfAborted();
  return { title, url: url.href, body, date, links, cacheable: cacheable && !partial, pdf:type==="application/pdf", checkedAt:Date.now() };
}

export async function readPage(raw: string, focus: string, check: (address: string) => void, parent?: AbortSignal) {
  const timeout = AbortSignal.timeout(12_000);
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  const page = cachedPage(raw,check) ?? await extract(raw, check, signal, false);
  const { title, body } = page;
  const url = publicUrl(page.url);
  const thin = body.length < 25;
  const { quote, excerpts } = passages(body || (title !== url.hostname ? title : ""), focus);
  signal.throwIfAborted();
  // A script-rendered homepage may expose only a loading indicator and its document title.
  const lead=/\bPosted On:\s*\d{1,2}\s+\w+\s+20\d\d[^.]{0,45}?\bby PIB \w+\s+(.{40,440}?(?:\.\s|$))/i.exec(body)?.[1];
  const release=/^(?:www\.)?pib\.gov\.in$/i.test(url.hostname) && lead?.trim();
  return { title, url: url.href, official: official(url.hostname)||!!release,
    quote:release || (thin && title !== url.hostname ? title : quote),
    excerpts:release?release+"\n"+excerpts:excerpts, thin };
}
