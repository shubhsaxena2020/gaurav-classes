import { datePattern, day } from "./web-dates";
import { official } from "./web-reader";
import type { WorkResult } from "./work";

export function numericColumns(results: WorkResult[]) {
  const figures: number[] = [];
  for (const { columns, rows } of results) {
    const totals: number[] = [];
    for (const c of columns) {
      if (c.type !== "number" && c.type !== "rupees") continue;
      const numbers = rows.map(row => row[c.key]).filter((n): n is number => typeof n === "number");
      if (numbers.length < 2) continue;
      const total = numbers.reduce((sum, n) => sum + n, 0);
      figures.push(total, total / numbers.length);
      totals.push(total);
    }
    for (const [i, a] of totals.entries()) for (const b of totals.slice(i + 1))
      figures.push(a + b, a - b, b - a);
  }
  return figures;
}

/** Inspect the proposed assertion, never classify the person's question. */
export function recordClaim(reply: string) {
  const text = reply.replace(/https?:\/\/\S+|[*_]/gi, "").trim();
  if (!/\d/.test(text)) return false;
  return /\b(?:attendance|enrolled|overdue|fees?|instalments?|balance|headcount|collected|receipts?|absences?|due date|total paid)\b|\d\s+(?:active |new )?(?:students?|batches|teachers?|learners?|children|payments?|classes)\b/i.test(text)
    || /^(?:on\s+)?(?:₹|rs\.?|inr)?\s*[\d,.\s%/-]+[.!]?$/i.test(text)
    || (datePattern.test(text) && /\b(?:due|payable|scheduled|paid)\b/i.test(text));
}

// The front page of a known exam body is no invented address. Pages inside it must have been read.
function home(address: string) {
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === "https:" && url.href === url.origin + "/" && official(url.hostname);
}

export function cleanLinks(text: string, links: string[], supplied = "") {
  const safe = new Set(links);
  for (const url of supplied.match(/https?:\/\/[^\s<>)\]]+/gi) ?? []) {
    const address = url.replace(/[.,;!?]+$/, "");
    if (!URL.canParse(address)) continue;
    safe.add(address);
    safe.add(new URL(address).href);
  }
  return text.split("\n").map(line => {
    const plain = line.replace(/!?\[([^\]\n]*)\]\(([^)\n]*)\)/g, (whole, label, url) => safe.has(url) || home(url) ? whole : label);
    const cleaned = plain.replace(/(?:\*\*)?(?:https?:\/\/|sandbox:|file:\/\/|www\.|\/mnt\/data\/|\/api\/assistant\/files\/)[^\s<>)\]]+/gi,
      url => {
        const address = url.replace(/^\*\*|[.,;!?*]+$/g, "");
        return safe.has(address) || home(address) ? url : "";
      });
    return cleaned !== line && /:[\s*_]*$/.test(cleaned) ? "" : cleaned.trimEnd();
  }).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export type PageEvidence = { url: string; text: string };
const hindiMonths = "जनवरी फरवरी मार्च अप्रैल मई जून जुलाई अगस्त सितंबर अक्टूबर नवंबर दिसंबर".split(" ");
const englishMonths = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const categories = (s: string): string[] => s.toLowerCase().match(/\b(?:sc|st|obc|ews|pwbd|pwd|general|ur|others)\b/g) ?? [];

export function checkPages(answer: string, pages: PageEvidence[]) {
  // Compare complete dates as one fact, regardless of how the page displayed them.
  const dates = new RegExp(datePattern.source, "gi");
  const normalize = (s: string) => s.replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966))
    .replace(/[\u0900-\u097f]+/g, w => englishMonths[hindiMonths.indexOf(w.replace("म्बर", "ंबर").replace("फ़", "फ"))] ?? w)
    .replace(dates, raw => {
      const iso = day(raw);
      return iso ? "date " + iso.replaceAll("-", "") : raw;
    });
  const figures = (s: string) => normalize(s).replace(/https?:\/\/\S+/g, "").replace(/(\d),(?=\d)/g, "$1").match(/\d+(?:\.\d+)?/g) ?? [];
  const words = (s: string) => normalize(s).toLowerCase().replace(/\b(fee|charge|cost|amount|date)s\b/g, "$1").replace(/\b(?:post|vacanc)(?:s|y|ies)?\b/g, "vacancy")
    .match(/[a-z]{3,}/g)?.filter(w => !/^(the|and|are|was|for|has|from|with|this|that|there|source)$/.test(w)) ?? [];
  const rows = pages.flatMap(p => {
    let fee = false;
    return p.text.split(/\n|(?<!\bRs\.)(?<=[.!?])\s+|(?:[,;]|\band)\s+(?=(?:₹|Rs\.?|INR)\s*\d)/i).map(row => {
      const terms = new Set(words(row));
      // A fee heading can cover several consecutive prices. Categories stay local to each price.
      fee = terms.has("fee") || fee && /^\s*[-–•]?\s*(?:Rs\.?|₹|INR)\s*\d/i.test(row);
      if (fee) terms.add("fee");
      const mixed = (row.match(/(?:₹|\bRs\.?|\bINR)\s*\d/gi)?.length ?? 0) > 1;
      return { url: p.url, numbers: new Set(figures(row)), terms, groups: mixed ? [] : categories(row) };
    });
  });
  const unknown = new Set<string>();
  // Name a page where the figures change to it, not on every line. A link inside a table row would break the table.
  let last = "", table = new Set<string>();
  const links = (urls: Iterable<string>) => Array.from(urls, url => "[Source](" + url + ")");
  const text = [...answer.split(/\n|(?<!^\s*\d+\.)(?<!\b[Rr][Ss]\.)(?<=[.!?])\s+(?=[A-Z*])/m), ""].flatMap(line => {
    const row = /^\s*\|/.test(line), ended = !row && table.size ? ["", ...links(table), ""] : [];
    if (!row) table = new Set();
    if (ended.length && !line.trim()) return ended;
    const numbers = figures(line.replace(/^\s*\d+[.)]\s+/, "").replace(/^[\s#|>*-]*week\s+\d+\b/i, ""));
    if (!numbers.length) return [...ended, line];
    const terms = words(line);
    const groups = categories(line);
    const focus = terms.filter(w => /^(date|deadline|last|closing|start|opening|vacancy|fees?|cost|charge|amount)$/.test(w));
    const cited = new Set<string>();
    for (const n of numbers) {
      const hit = rows.find(row => row.numbers.has(n) &&
        groups.every(g => row.groups.includes(g)) &&
        (!focus.length || focus.some(t => row.terms.has(t))) &&
        (!terms.length || terms.some(t => row.terms.has(t)) || groups.length > 0));
      if (!hit) { unknown.add(n); return ended; }
      if (!line.includes(hit.url) && hit.url !== last) cited.add(hit.url);
      last = hit.url;
    }
    if (row) { for (const url of cited) table.add(url); return [line]; }
    return [...ended, [line, ...links(cited)].join(" ")];
  }).join("\n").trim();
  return { text, unknown: [...unknown] };
}

export function webAnswer(answer: string, pages: PageEvidence[]) {
  if (!pages.length) return "I couldn’t verify that from a public page. Please send the official exam notice or public page.";
  const checked = checkPages(answer, pages);
  const prose = checked.text.replace(/\[[^\]]+\]\([^)]+\)|https?:\/\/\S+|[*#]/g, "").trim();
  if (!prose || /^(?:open|see|view|download|read)\b[^.!?\n]{0,90}(?:notice|notification|pdf|page|document)(?:\s*\(pdf\))?[.!]?$/i.test(prose) || (checked.unknown.length && !/\d/.test(prose) && !/[.!?]/.test(prose)))
    return "I couldn’t verify the requested details on this page. [Source](" + pages[0].url + ")";
  return checked.text;
}

export function indianMoney(text: string) {
  return text.replace(/(₹\s*[-−]?)(\d[\d,]*\d)(?!\d)/g, (all, currency, digits) => {
    const amount = Number(digits.replaceAll(",", ""));
    return Number.isSafeInteger(amount) ? currency + amount.toLocaleString("en-IN") : all;
  });
}

/** A refused aggregation may still have individual rows that can be compared honestly. */
export function rowBars(data: WorkResult, label: string, values: string[]): import("./events").ChartCard | undefined {
  const axis = data.columns.find(c => c.key === label && (c.type === "text" || c.type === "date"));
  const column = data.columns.find(c => c.key === values[0] && ["rupees", "percent", "number"].includes(c.type));
  if (!axis || /(^|_)id$/i.test(axis.key) || !column || values.length !== 1) return;
  const key = column.key;
  const rows = data.rows.filter(r => r[label] && typeof r[key] === "number");
  if (!rows.length || new Set(rows.map(r => r[label])).size !== rows.length) return;
  const top = rows.sort((a,b) => Number(b[key]) - Number(a[key])).slice(0, 10);
  return { type: "chart", kind: "bar", title: column.label + " · " + top.length + " of " + data.rows.length + " shown",
    unit: column.type === "number" ? "count" : column.type === "rupees" ? "rupees" : "percent",
    labels: top.map(r => String(r[label])), series: [{ name: column.label, values: top.map(r => Number(r[key])) }],
    note: data.basis, asOf: data.asOf };
}
