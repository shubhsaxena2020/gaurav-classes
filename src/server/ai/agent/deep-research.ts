import { z } from "zod";
import { UserError } from "@/lib/errors";
import { formatDate, isRealDate, todayIST } from "@/lib/money";
import { callModel, type AgentCtx } from "./call";
import { choice } from "./optional";
import { defineTool, registerTool, type ToolCtx } from "./tools";
import { guard, sourceGroup } from "./web";
import { publicUrl } from "./web-fetch";
import { researchPage } from "./web-reader";
import { webCopy, webSearch } from "./research/web";
import { day } from "./web-dates";
import { research, type Deps, type Doc, type Report } from "./research/engine";
import { authorities, officialSite } from "./research/sources";
import { examById, examFacts, heldIndex } from "./exam-library";
import { splitColumns } from "./research/match";
import { reopenPdf } from "./self-check";
import { createFile } from "./documents/store";
import type { DocumentSpec } from "./documents/spec";
import type { FileCard, ReportCard } from "./events";

const BUDGET = 105_000;

/** Two PDF parses at once is the limit of the shared reader; a third waits here instead of failing. */
let parsing = 0;
const queue: (() => void)[] = [];
async function pdfTurn<T>(work: () => Promise<T>) {
  if (parsing >= 2) await new Promise<void>(resolve => queue.push(resolve));
  else parsing++;
  try { return await work(); }
  finally {
    const next = queue.shift();
    if (next) next();
    else parsing--;
  }
}

export function toDoc(page: Awaited<ReturnType<typeof researchPage>>): Doc {
  const pdf = page.body.includes("\f") || /\.pdf$/i.test(publicUrl(page.url).pathname);
  const pages = pdf ? page.body.split("\f") : page.body.match(/[\s\S]{1,3500}(?:\n|$)|[\s\S]{1,3500}/g) ?? [page.body];
  // Notices print the address of the next document; these are followed like any link.
  const printed = pdf ? [...page.body.matchAll(/https?:\/\/[^\s"<>()|,]+/g)].map(m => m[0].replace(/[.;:]+$/, "")).slice(0, 20) : [];
  return { url: page.url, title: page.title, date: page.date ? day(page.date) ?? undefined : undefined, pages: pages.map(splitColumns), official: officialSite(page.url),
    links: [...page.links.map(l => ({ url: l.url, title: l.text || l.url })), ...printed.map(url => ({ url, title: url }))]
      .filter(l => URL.canParse(l.url)) };
}

/** The exam library as the research procedure sees it. A replaced figure is left out: the later one applies. */
export const storedFacts: NonNullable<Deps["library"]> = {
  index: heldIndex(),
  facts: (exam, field, year) => examFacts(exam, { fields: [field], year }).filter(f => !f.replacedBy).map(f => ({
    name: examById(exam)!.name + " " + f.year + ": " + f.label, value: f.value, quote: f.quote, page: f.page, url: f.url, title: f.title,
    date: f.date || undefined, official: true, stored: f.read })),
};

/** The whole procedure for one question. A project step can call this with its own signal and time. */
export async function deepResearch(ctx: ToolCtx, question: string, options: { signal?: AbortSignal; budget?: number } = {}): Promise<Report> {
  const budget = options.budget ?? BUDGET;
  const signal = AbortSignal.any([AbortSignal.timeout(budget + 10_000), ...[options.signal ?? ctx.signal].filter(s => !!s)]);
  const deadline = Date.now() + budget;
  const text = await guard(ctx, question);
  if (ctx.tainted && sourceGroup(ctx).card.items.length)
    throw new UserError("Start a fresh request to search beyond the pages already read.");
  // Two exam years side by side look like the digits of a phone number.
  const years = (s: string) => s.replace(/(?<!\d[\s().+-]*)\b(20\d\d)[ -](20\d\d)\b(?![\s().+-]*\d)/g, "$1 to $2");
  text(years(question));
  const address = await guard(ctx, question, true);
  const allow = (value: string) => {
    if (/^https?:/i.test(value)) address(publicUrl(value).href);
    else text(years(value));
  };
  let failure: unknown;
  const deps: Deps = {
    today: todayIST(ctx.now), signal, deadline, allow, official: officialSite, library: storedFacts,
    authorities: authorities.map(({ id, about }) => ({ id, about })),
    ask: async (system, prompt, limit = 45_000, stop) => {
      try {
        const out = await callModel({ ...ctx, signal: stop ? AbortSignal.any([signal, stop]) : signal } as AgentCtx, "assistant",
          [{ role: "system", content: system }, { role: "user", content: prompt }],
          { maxTokens: 8000, timeoutMs: Math.max(10_000, Math.min(limit, deadline - Date.now() + 10_000)) });
        return out.content ?? "";
      } catch (error) { if (!stop?.aborted) failure = error; throw error; }
    },
    async catalog(id, signal) {
      const authority = authorities.find(a => a.id === id)!;
      const listed = authority.list ? await authority.list(signal) : [];
      const pages = await Promise.allSettled(authority.pages.map(url => deps.read(url, signal)));
      return [...listed, ...pages.flatMap((page, i) => page.status === "fulfilled"
        ? [{ url: page.value.url, title: authority.id.toUpperCase() + " · " + page.value.title }, ...page.value.links]
        : [{ url: authority.pages[i], title: authority.id.toUpperCase() + " official page" }])];
    },
    async read(url, signal) {
      const get = () => researchPage(url, allow, signal);
      // One retry: some official servers break the first connection.
      const again = () => get().catch(error => { signal.throwIfAborted(); if (/EPROTO|ECONNRESET|socket hang up/i.test(String(error?.code ?? error?.message))) return get(); throw error; });
      return toDoc(await (/\.pdf$/i.test(publicUrl(url).pathname) ? pdfTurn(() => { signal.throwIfAborted(); return again(); }) : again()));
    },
    // Only public topic words and public addresses leave: each is checked against the centre's records first.
    search: async (query, signal) => {
      allow(query);
      const hits = await webSearch(years(query), signal);
      return hits && hits.filter(h => { try { publicUrl(h.url); return true; } catch { return false; } });
    },
    copy: async (url, signal) => { allow(url); return webCopy(url, signal); },
    step: (id, label, status, detail) => ctx.emit?.({ type: "step", step: { id: "deep:" + id, label: label.slice(0, 160), status, detail: detail?.slice(0, 300) } }),
  };
  try {
    return await research(question, deps);
  } catch (error) {
    ctx.signal?.throwIfAborted();
    throw failure ?? error;
  }
}

const shown = (date?: string) => {
  const iso = date && (isRealDate(date) ? date : day(date));
  return iso && isRealDate(iso) ? formatDate(iso) : date || "not printed";
};

/** A passage as a person reads it: a search copy carries table and bold marks. */
const plainQuote = (quote: string) => quote.replace(/\*\*|(?:\s*\|)+/g, m => m === "**" ? "" : " |").replace(/\s+/g, " ").replace(/^[\s|]+|[\s|]+$/g, "");
const papers = /(?:^|\.)(?:thehindu\.com|indianexpress\.com|hindustantimes\.com|livehindustan\.com|timesofindia\.(?:com|indiatimes\.com)|educationtimes\.com|indiatimes\.com|amarujala\.com|jagran\.com|ndtv\.com|business-standard\.com)$/;
/** What sort of place a figure came from, said beside every figure. */
export const sourceKind = (claim: { url: string; official: boolean; copy?: boolean }) =>
  (claim.official ? "official" : papers.test(new URL(claim.url).hostname) ? "newspaper" : "coaching or other website") +
  (claim.copy ? ", search copy" : "");

export function reportParts(report: Report, today: string) {
  const urls = [...new Set(report.claims.map(c => c.url))];
  const source = (url: string) => "S" + (urls.indexOf(url) + 1);
  const rows = report.claims.map(c => [c.name, c.value, source(c.url) + (c.page && /\.pdf$/i.test(new URL(c.url).pathname) ? ", p. " + c.page : ""), shown(c.date), sourceKind(c)]);
  const columns = ["Fact", "Value", "Source", "Dated", "Kind of source"];
  const sources = urls.map(url => {
    const claim = report.claims.find(c => c.url === url)!;
    return { id: source(url), url, title: claim.title, date: shown(claim.date), official: claim.official, kind: sourceKind(claim) };
  });
  const c = report.checked;
  const checked = report.stored?.facts && !c.claims ? "The stored figures were each found again on the named page of the official document when the library was built."
    : !report.claims.length && !c.claims ? "No figure was found, so there was nothing to check."
    : "Checked: " + c.passage + " of " + c.claims + " figures matched their passage in the " + (report.claims.some(x => x.copy) ? "page or its search copy" : "document") + " word for word" +
      (c.skipped ? ". The second reading did not run" : "; a second reading of " + c.recheck + " corrected " + c.corrected) +
      "; " + c.removed + " unsupported " + (c.removed === 1 ? "figure was" : "figures were") + " removed" +
      (c.sentences ? " and " + c.sentences + " unsupported " + (c.sentences === 1 ? "sentence" : "sentences") : "") + ".";
  const held = report.stored?.facts ? report.stored.facts + " of these figures come from the stored exam library, copied from official documents as read on " + shown(report.stored.read) +
    "; a later notice may have changed dates, posts or cut-offs, so confirm them on the official list." : "";
  const limit = [held, report.searched || (report.stored?.facts && !report.rounds) ? "" : "The web search was not available just now, so only official lists, notices and links inside them were followed.",
    report.claims.some(c => c.copy) ? "Figures marked search copy were read from the web search's copy because the file did not open or was not needed; please confirm them at the link." : ""].filter(Boolean).join(" ");
  // The chat shows a few facts of every part, the table all of them.
  const first = report.parts.flatMap(p => report.claims.filter(c => c.part === p.id).slice(0, Math.max(2, Math.floor(14 / report.parts.length))));
  const scanned = report.scanned.slice(0, 4);
  const pictures = scanned.length ? "These official documents are scanned pictures that I could not read; please open them:\n" + scanned.map(x => "- [" + x.title.replace(/[\[\]]/g, "").slice(0, 120) + "](" + x.url + ")").join("\n") : "";
  const silent = report.silent.length ? "No page could be fetched from " + report.silent.slice(0, 4).join(", ") + " just now, so " + (report.silent.length === 1 ? "it was" : "they were") + " not read." : "";
  const headline = report.headline || (report.claims.length ? "These are the facts found in the documents." :
    "I could not find this in any document I could read.");
  const answer = [headline,
    first.map(x => "- " + x.name + ": " + x.value + " ([" + source(x.url) + "](" + x.url + "), " + sourceKind(x) + ", " + shown(x.date) + ")").join("\n"),
    report.claims.length > first.length ? "The full table has " + report.claims.length + " facts." : "",
    report.conflicts.length ? "Where documents differ:\n" + report.conflicts.map(x => "- " + x).join("\n") : "",
    report.open.length ? "Still open after " + report.rounds + (report.rounds === 1 ? " round:" : " rounds:") + "\n" + report.open.map(x => "- " + x).join("\n") : "",
    pictures, silent, limit, checked].filter(Boolean).join("\n\n");
  const title = (report.title || report.question).slice(0, 110);
  const text = (key: string) => ({ key, label: key, type: "text" as const });
  const list = (items: string[]) => ({ type: "list" as const, items: items.map(s => s.slice(0, 800)) });
  const blocks: DocumentSpec["blocks"] = [
    { type: "paragraph", text: headline },
    ...(rows.length ? [{ type: "table" as const, title: "Answers", basis: "Each value is copied from the source named beside it.", columns: columns.map(text), rows }] : []),
    ...(report.explanation ? [{ type: "heading" as const, text: "What the documents say" }, { type: "paragraph" as const, text: report.explanation }] : []),
    ...(report.conflicts.length ? [{ type: "heading" as const, text: "Where documents differ" }, list(report.conflicts)] : []),
    ...(report.open.length ? [{ type: "heading" as const, text: "Still open" }, list(report.open)] : []),
    ...(scanned.length ? [{ type: "heading" as const, text: "Scanned documents to open" }, list(scanned.map(x => x.title + " " + x.url))] : []),
    { type: "heading", text: "How this was checked" },
    { type: "paragraph", text: [checked, report.documents.length + " pages and documents were read in " + report.rounds + (report.rounds === 1 ? " round." : " rounds."), silent, limit].filter(Boolean).join(" ") },
    ...(sources.length ? [{ type: "heading" as const, text: "Sources and passages" },
      ...sources.flatMap(s => [
        { type: "paragraph" as const, text: s.id + ". " + s.title + "\n" + "Source: " + s.kind + ", dated " + s.date + "\n" + s.url },
        list(report.claims.filter(c => c.url === s.url).map(c => (c.page && /\.pdf$/i.test(new URL(c.url).pathname) ? "Page " + c.page + ": " : "") + "“" + plainQuote(c.quote) + "”")),
      ])] : []),
  ];
  const document: DocumentSpec = { title, subtitle: "Read on " + formatDate(today), date: today, blocks };
  return { answer, checked, sources, columns, rows, document, title };
}

const input = z.strictObject({
  question: z.string().trim().min(3).max(600).describe("The full question with exam, years and everything asked"),
  file: choice(["pdf", "docx"]).describe("Only when the person asks for the research report itself as a PDF or Word file"),
});

registerTool(defineTool({
  name: "deep_research", kind: "read", perm: "assistant.use", untrustedText: true, schema: input,
  description: "Deep research on public information: reads the stored exam library first, then searches the web and official sites for what it lacks. For a single fact about an exam that exam_facts lists use exam_facts instead. Use it instead of research whenever the person says research, asks for official pages or sources, or asks to find out everything, and when the person asks to research something deeply or thoroughly, asks several things about an exam, scheme or topic at once (notification, dates, vacancies, pattern, cut-offs of several years), compares things, or wants a researched report with sources. Takes about a minute and a half, reads official notices and result PDFs, checks every figure and delivers the finished answer, table and file. Call it once; do not call research or make_file for the same content. For a handout, notes, worksheet or slides built on the research, call it without file and then make_file once.",
  async prepare(ctx, { question, file }) {
    const report = await deepResearch(ctx, question);
    const today = todayIST(ctx.now);
    const out = reportParts(report, today);
    const group = sourceGroup(ctx);
    for (const s of out.sources) {
      if (!group.card.items.some(i => i.url === s.url))
        group.card.items.push({ url: s.url, title: s.id + " · " + s.title.slice(0, 150) + " · " + s.kind + " · " + s.date,
          quote: plainQuote(report.claims.find(c => c.url === s.url)!.quote).slice(0, 400) });
    }
    if (out.rows.length) {
      const card: ReportCard = { type: "report", title: out.title, asOf: ctx.now.toISOString(),
        stats: [{ label: "Facts", value: String(out.rows.length) }, { label: "Official sources", value: String(out.sources.filter(s => s.official).length) },
          { label: "Open points", value: String(report.open.length) }],
        sections: [{ heading: "Answers", columns: out.columns, rows: out.rows }] };
      ctx.emit?.({ type: "card", card });
    }
    let made: FileCard | undefined, problem = "", reopened = "";
    if (file) {
      try {
        made = await createFile(ctx, out.document, file);
        ctx.emit?.({ type: "card", card: made });
        if (file === "pdf" && out.rows.length) reopened = await reopenPdf(ctx, made.href, out.rows.map(r => r[1]));
      } catch (error) {
        ctx.signal?.throwIfAborted();
        problem = "\n\nThe " + file.toUpperCase() + " file could not be made: " + (error instanceof UserError ? error.message : "the file service failed") + ".";
      }
    }
    const card = !group.sent && group.card.items.length ? group.card : undefined;
    group.sent ||= !!card;
    return { kind: "answer", card, summary: out.answer + (reopened ? " " + reopened : "") + problem, model: {
      checked: out.checked, file: made?.name ?? "none",
      facts: out.sources.map(s => ({ url: s.url, title: s.title, passages: report.claims.filter(c => c.url === s.url).map(c => c.name + ": " + c.value + ". " + c.quote) })),
      open: report.open, instruction: "The report is already shown. Add nothing that is not in these passages.",
    } };
  },
}));
