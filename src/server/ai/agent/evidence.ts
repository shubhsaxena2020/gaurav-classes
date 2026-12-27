import type { WorkResult } from "./work";

export function numericColumns(results: WorkResult[]) {
  const figures: number[] = [];
  for (const { columns, rows } of results) {
    for (const c of columns) {
      if (c.type !== "number" && c.type !== "rupees") continue;
      const numbers = rows.map(row => row[c.key]).filter((n): n is number => typeof n === "number");
      if (numbers.length < 2) continue;
      const total = numbers.reduce((sum, n) => sum + n, 0);
      figures.push(total, total / numbers.length);
    }
  }
  return figures;
}

export function recordQuestion(request: string) {
  return !/\b(?:explain|example|draft|imagine|suppose|practice|solve|discount|how (?:to|do I)|quiz|worksheet|exam dates?|notification|cut[ -]?offs?|vacancies)\b/i.test(request) &&
    /\b(?:students?|children|staff|teachers?|enrolments?|admissions?|batches|batch|attendance|absen\w*|present|marks?|results?|rank|fees?|dues?|collected|collection[s]?|payments?|receipts?|balance|refunds?|paid|overdue|instalments?|cash|homework|timetable|classes|enquiries|headcount|revenue|enrolled)\b/i.test(request);
}

export function cleanLinks(text: string, links: string[]) {
  const safe = new Set(links);
  const plain = text.replace(/!?\[([^\]\n]*)\]\(([^)\n]*)\)/g, (whole, label, url) => safe.has(url) ? whole : label);
  return plain.replace(/(?:https?:\/\/|sandbox:|file:\/\/|www\.|\/mnt\/data\/|\/api\/assistant\/files\/)[^\s<>)\]]+/gi,
    url => safe.has(url.replace(/[.,;!?]+$/, "")) ? url : "").trim();
}

export type PageEvidence = { url: string; text: string };
export function webAnswer(answer: string, pages: PageEvidence[]) {
  const unavailable = "I couldn’t verify that from a public page. Please send the official exam notice or public page.";
  if (!pages.length) return unavailable;
  const figures = (s: string) => s.replace(/https?:\/\/\S+/g, "").replace(/(\d),(?=\d)/g, "$1").match(/\d+(?:\.\d+)?/g) ?? [];
  const sources = pages.map(p => ({ ...p, numbers: new Set(figures(p.text)) }));
  return answer.split("\n").map(line => {
    const numbers = figures(line.replace(/^\s*\d+[.)]\s+/, ""));
    if (!numbers.length) return line;
    const cited = new Set<string>();
    for (const n of numbers) {
      const hit = sources.find(p => p.numbers.has(n));
      if (!hit) return "I couldn’t verify this figure in the pages I read.";
      if (!line.includes(hit.url)) cited.add(hit.url);
    }
    return [line, ...Array.from(cited, url => "[Source](" + url + ")")].join(" ");
  }).join("\n");
}
