import { givenAmounts, statedProduct } from "./change-request";
import { cardTables, recordNumbers, type Table } from "./record-numbers";
/** A follow-up can only transform the result on screen. No free-form names or new targets. */
export function followUps(items: string[], question: string, answer: string, tools: string[], hasRecords: boolean) {
  if (!hasRecords || !answer || /\b(?:couldn’t|cannot|unable|no matching|not found|no records)\b/i.test(answer)) return [];
  const seen = new Set<string>();
  return items.filter(item => {
    const action = /^(?:(?:graph|chart|plot) (?:it|this|these results)|(?:make|draw|show) a (?:bar |line )?(?:graph|chart))$/i.test(item) ? "chart"
      : /^(?:export|make|create|download) (?:(?:it|this|this report) (?:as|to) )?(?:a |an )?(?:pdf|excel|xlsx|csv|word|docx|powerpoint|pptx)(?: file| of (?:it|this))?$/i.test(item) ? "file"
      : /^summari[sz]e (?:it|this|this report|these results)$/i.test(item) ? "summary" : "";
    if (!action || seen.has(action)) return false;
    if (action === "chart" && (!tools.includes("make_chart") || !/\d/.test(answer) || /\b(graph|chart|plot)\b/i.test(question))) return false;
    if (action === "file" && (!tools.includes("make_file") || /\b(pdf|excel|xlsx|csv|word|docx|powerpoint|pptx|export|download|file)\b/i.test(question))) return false;
    if (action === "summary" && (answer.length < 400 || /\b(summary|summari[sz]e|brief)\b/i.test(question))) return false;
    seen.add(action);
    return true;
  });
}

/** Keep even a partially streamed NEXT marker off screen. */
export function splitAnswer(raw: string, streaming = false) {
  const marker = /^[ \t]*NEXT:[ \t]*(.*)$/im.exec(raw);
  const items = marker ? marker[1].split("|").map(s => s.trim()).filter(Boolean).slice(0, 3) : [];
  let text = marker ? raw.slice(0, marker.index) : raw;
  if (streaming) text = text.replace(/(?:^|\n)[ \t]*N(?:E(?:X(?:T)?)?)?$/i, "");
  // The card is rendered separately. Keep Markdown links and bracketed facts.
  text = text.replace(/^[ \t]*\[(?:(?:bar|line|pie|donut) )?(?:chart|graph|table|card|file)(?: (?:displayed|shown|attached|created|ready))?(?: (?:above|below|here))?\][ \t]*(?:\r?\n|$)/gim, "");
  if (streaming) text = text.replace(/(?:^|\n)[ \t]*\[[^\]\n]*$/, "");
  return { text: text.trim(), items };
}

const month = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)";
const days = String.raw`\d\d?(?:st|nd|rd|th)?(?:\s*(?:[-–—]|to|and)\s*\d\d?(?:st|nd|rd|th)?)?`;
// Dates are not quantities, also when written out ("28 December 2026", "December 1–28"). "In December 30 students" stays a count.
const calendar = new RegExp(String.raw`\b(?:\d{4}[-/]\d\d?[-/]\d\d?|\d\d?[-/]\d\d?[-/]\d{4}|\d\d?:\d\d(?::\d\d)?)\b` +
  String.raw`|(?<![\d,.₹])(?<!₹\s)\b${days}\s+${month}\b(?:,?\s+\d{4}\b)?|\b${month}\s+${days}\b(?![,.]?\d)(?:,?\s+\d{4}\b)?(?!\s+(?:\w+\s+)?(?:students?|learners?|children|people|staff|teachers?|classes|batches|payments?|receipts?|absentees?)\b)`, "g");
// A printed receipt serial identifies a payment. It is never a quantity.
const receiptLabel = /\b[A-Z][A-Z0-9]{0,7}-\d{5,}\b/g;
const quantity = /(?<![\w.])(?:(₹|rs\.?|inr|\$)\s*)?([-−+]?\d+(?:,\d{2,3})*(?:\.\d+)?)\s*(%|percentage points?\b|percent\b|per cent\b|rupees?\b|inr\b)?/gi;
const value = (token: string) => Number(token.replaceAll(",", "").replace("−", "-"));

export function checkedAnswer(answer: string, facts: string, tables?: Table[], supplied?: string, calculated?: number[]) {
  const { text, unknown } = checkNumbers(answer, facts, tables, supplied, calculated);
  if (!unknown.length) return text;
  return text || "I couldn’t verify the requested figure from the records. Please try a narrower date range.";
}

/** Carry forward only values actually shown and grounded in records or user input, never the rows. */
export function supportedNumbers(answer: string, evidence: string) {
  const values = (text: string) => new Set(Array.from(text.replace(receiptLabel, " ").replace(calendar, " ").matchAll(quantity), m => value(m[2])));
  const known = values(evidence);
  return [...values(answer)].filter(n => known.has(n));
}

/** A word problem can use the same units as a report. Check the actual arithmetic. */
export function suppliedCalculation(answer: string, supplied: string) {
  const numbers = (s: string) => Array.from(s.replace(receiptLabel, " ").replace(calendar, " ").matchAll(quantity), m => value(m[2]));
  const operands = numbers(supplied);
  if (operands.length < 2 || operands.length > 3) return false;
  const [a, b, years] = operands;
  const interest = a * b * (years ?? 1) / 100;
  const results = years === undefined
    ? [a + b, a - b, b - a, a * b, a / b, b / a, interest, a - interest, b - interest, a + interest, 100 - b]
    : [interest, a + interest, a * b / 100];
  const stated = numbers(answer.replace(/^\s*\d+[.)]\s+/gm, ""));
  const derived = (n: number) => results.some(v => Math.abs(v - n) < 1e-8);
  return stated.some(derived) && stated.every(n => operands.includes(n) || n === 100 || derived(n));
}

/** Compare numeric values, allowing both Indian and international digit grouping. */
/** Removing a line can leave a heading, a "Label:" or a table header with nothing below it. */
function withoutEmptyParts(text: string) {
  const level = (line = "") => /^#{1,6}(?=\s)/.exec(line)?.[0].length ?? 0;
  const separator = (line = "") => /^\|[- :|]+\|\s*$/.test(line);
  const lines = text.split("\n"), kept: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i], next = kept.find(l => l.trim());
    if (separator(line) && !kept[0]?.startsWith("|")) { i--; continue; }
    if (level(line) && (!next || level(next) && level(next) <= level(line))) continue;
    if (!level(line) && /:\s*$/.test(line) && (!next || level(next) || !kept[0].trim() && !/^\s*(?:[-*|]|\d+[.)])/.test(next))) continue;
    kept.unshift(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** The figures written in a text, as numbers. */
export const figuresIn = (text: string) => Array.from(text.replace(receiptLabel, " ").replace(calendar, " ").matchAll(quantity), m => value(m[2]));
export const sentencesOf = (text: string) => text.split(/(?<!\bRs\.)(?<=[.!?])(?=\s)|(?=\n)/i);

const counted = /\d\s*(?:students?|learners?|children|people|staff|teachers?|classes|batches|payments?|receipts?|absentees?)\b/i;
// In a file even a small or year-like number of people is a claim: "45 faculty members", "2000 students".
const claimed = /\d\+?\s+(?:[a-z-]+\s+)?(?:students|learners|faculty|members|teachers|selections|toppers|rankers|aspirants)\b/i;

export function checkNumbers(answer: string, evidence: string, tables = cardTables(evidence), supplied = "", calculated: number[] = [], file = false) {
  const receipts = new Set(evidence.match(receiptLabel));
  const known = new Set(Array.from(evidence.replace(receiptLabel, " ").replace(calendar, " ").matchAll(quantity), m => value(m[2])));
  // Derive only within one row. A flattened list of unrelated figures has no units or relationships.
  const derived = new Set<number>(), rates = new Set<number>();
  const pair = (a: number, b: number) => {
    derived.add(a + b);
    derived.add(a - b);
    derived.add(b - a);
    rates.add((a + b) / 2);
    if (b) rates.add(100 * a / b);
  };
  const numbers = (line: string) => Array.from(line.replace(receiptLabel, " ").replace(calendar, " ").matchAll(quantity), m => value(m[2]));
  for (const row of evidence.split(/[;\n{}\[\]]/)) {
    const ns = numbers(row);
    if (ns.length === 2 && /,|\b(?:of|held|and|out|paid|present)\b|\/|\|/i.test(row)) pair(ns[0], ns[1]);
  }
  const stated = new Set(numbers(supplied));
  // A stated unit price and quantity can be checked without trusting the model's total.
  const given = new Set(givenAmounts(supplied));
  const products = new Set(numbers(answer).filter(n => statedProduct(given, n)));
  const balances = Array.from(evidence.matchAll(/\b(?:balance|outstanding|unpaid)(?:[_ ](?:balance|remaining|rupees|fee))?(?: is)?["\s:=₹]*([\d,]+(?:\.\d+)?)/gi), m => value(m[1]));
  const lines = answer.split("\n");
  const listed = lines.filter(line => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(line)).length;
  const nearby = lines.map(line => numbers(line).filter(n => known.has(n)));
  // An unlabelled scalar can be a calculation result. Mixed records need evidence of the unit.
  const scalar = /^[\d ,.\-+]+$/.test(evidence.trim());
  const typed = (unit: RegExp) => new Set(evidence.split(/[;\n]/).flatMap(row =>
    scalar || unit.test(row) ? numbers(row) : []));
  const currency = typed(/₹|\brs\.?|\binr\b|rupee|paid|net|due|receiv|amount|balance|total|fee|cash|payment|refund|collection|price/i);
  const percentages = typed(/%|percent|rate|score|attendance|marks?|accuracy/i);
  function matches(n: number, digits: string, percentage: boolean, money: boolean, line: number, sentence: string) {
    const places = digits.split(".")[1]?.length ?? 0;
    const near = (x: number) => Math.abs(x - n) <= 0.5 * 10 ** -places + 1e-9;
    if (stated.has(n) || calculated.some(near)) return true;
    if (money && (products.has(n) || /\b(?:shortfall|left|unpaid|remain(?:ing)?|still need|still due)\b/i.test(sentence) &&
        balances.some(balance => products.has(balance - n) || stated.has(balance - n)))) return true;
    if (!money && !percentage && n === 100 && /[×*]\s*100\s*=/.test(sentence) && sentence.includes("%")) return true;
    if (!money && !percentage && n > 0 && n === listed && /\b(?:classes|batches|students|teachers|items)\b/i.test(sentence)) return true;
    if (tables.length) {
      const result = recordNumbers(tables, sentence, percentage ? "percent" : money ? "rupees" : "number");
      if (result.values.some(v => percentage ? near(v) : Math.abs(v - n) < 1e-8)) return true;
      if (result.strict) {
        if (!percentage && /\b(?:gap|difference|more|less|fewer)\b/i.test(sentence)) {
          const operands = numbers(sentence).filter(x => result.values.includes(x));
          return operands.some((a, i) => operands.some((b, j) => i !== j && a - b === n));
        }
        return false;
      }
    }
    if (money ? currency.has(n) : percentage ? percentages.has(n) : known.has(n)) return true;
    if (percentage && [...percentages].some(x => near(x) || !Number.isInteger(x) && Math.abs(x - n) <= 0.05 + 1e-9)) return true;
    const local = [...new Set(nearby.slice(Math.max(0, line - 1), line + 2).flat())].slice(0, 24);
    if (percentage ? [...rates].some(near) : derived.has(n)) return true;
    return local.some(a => local.some(b => a !== b && (percentage
      ? b !== 0 && near(100 * a / b) || near((a + b) / 2)
      : a + b === n || a - b === n)));
  }
  let line = 0;
  const unknown = new Set<string>();
  const kept = sentencesOf(answer).filter(sentence => {
    line += sentence.split("\n").length - 1;
    let valid = true;
    const amounts = sentence.replace(receiptLabel, label => {
      if (!receipts.has(label)) {
        unknown.add(label);
        valid = false;
      }
      return " ";
    });
    for (const [token, money, digits, unit] of amounts.replace(calendar, " ").matchAll(quantity)) {
      const n = value(digits);
      const people = file && claimed.test(sentence.slice(sentence.indexOf(digits)).slice(0, digits.length + 30));
      // "SSC 2027 aspirants" is a year; "we have trained 2000 students" is a count.
      if (!money && !unit && (/^(19|20)\d\d$/.test(digits) ? !(people && /\b(?:we|our)\b/i.test(sentence))
          : Math.abs(n) < 100 && !counted.test(sentence) && !people)) continue;
      if (!matches(n, digits, !!unit && /%|per/i.test(unit), !!money || /rupee|inr/i.test(unit ?? ""), line, sentence)) {
        unknown.add(token.trim());
        valid = false;
      }
    }
    return valid;
  });
  const text = kept.join("").trim();
  return { unknown: [...unknown], text: unknown.size ? withoutEmptyParts(text) : text };
}

export { cleanLinks, recordClaim, webAnswer } from "./evidence";
