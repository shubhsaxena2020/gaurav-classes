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
  return { text: text.trim(), items };
}

const calendar = /\b(?:\d{4}[-/]\d\d?[-/]\d\d?|\d\d?[-/]\d\d?[-/]\d{4}|\d\d?:\d\d(?::\d\d)?)\b/g;
const quantity = /(?<![\w.])(?:(₹|rs\.?|inr|\$)\s*)?([-−+]?\d+(?:,\d{2,3})*(?:\.\d+)?)\s*(%|percent\b|per cent\b|rupees?\b|inr\b)?/gi;
const value = (token: string) => Number(token.replaceAll(",", "").replace("−", "-"));

/** Prior records should not turn the rest of a conversation into a ledger check. */
export function reusesRecords(request: string, answer: string, verified: number[]) {
  if (!verified.length || /\b(?:example|explain|draft|imagine|suppose|illustrate|discount|off)\b|\d\s*[-+*/×x]\s*\d/i.test(request)) return false;
  return /\b(?:that|those|these|them|he|she|his|her|their|same|above|earlier|previous|total|balance|paid|attendance|dues|collections|fees?|students?|batches|rank)\b/i.test(request)
    || supportedNumbers(answer, verified.join(" ")).some(n => Math.abs(n) >= 100);
}

export function checkedAnswer(answer: string, facts: string) {
  const { text, unknown } = checkNumbers(answer, facts);
  if (!unknown.length) return text;
  return text || "I couldn’t verify the requested figure from the records. Please try a narrower date range.";
}

/** Carry forward only values actually shown and grounded in records or user input, never the rows. */
export function supportedNumbers(answer: string, evidence: string) {
  const values = (text: string) => new Set(Array.from(text.replace(calendar, " ").matchAll(quantity), m => value(m[2])));
  const known = values(evidence);
  return [...values(answer)].filter(n => known.has(n));
}

/** Compare numeric values, allowing both Indian and international digit grouping. */
export function checkNumbers(answer: string, evidence: string) {
  const known = new Set(Array.from(evidence.replace(calendar, " ").matchAll(quantity), m => value(m[2])));
  const inputs = [...known].filter(n => Math.abs(n) < 1e10).slice(0, 80);
  function matches(n: number, digits: string, percentage: boolean) {
    if (known.has(n)) return true;
    const places = digits.split(".")[1]?.length ?? 0;
    const near = (x: number) => Math.abs(x - n) <= 0.5 * 10 ** -places + 1e-9;
    if (inputs.some(x => near(x) || percentage && Math.abs(x - n) <= 0.05 + 1e-9)) return true;
    return inputs.some((a, i) => inputs.some((b, j) => i !== j &&
      (percentage ? b !== 0 && near(100 * a / b) || near((a + b) / 2) : near(a + b) || near(a - b) || near((a + b) / 2))));
  }
  const unknown = new Set<string>();
  const kept = answer.split(/(?<!\bRs\.)(?<=[.!?])(?=\s)|(?=\n)/i).filter(sentence => {
    let valid = true;
    for (const [token, money, digits, unit] of sentence.replace(calendar, " ").matchAll(quantity)) {
      const n = value(digits);
      if (!money && !unit && (Math.abs(n) < 100 || /^(19|20)\d\d$/.test(digits))) continue;
      if (!matches(n, digits, !!unit && /%|per/i.test(unit))) {
        unknown.add(token.trim());
        valid = false;
      }
    }
    return valid;
  });
  let text = kept.join("").trim();
  if (unknown.size) {
    text = text.replace(/^\|[^\n]+\|\n\|[- :|]+\|[ \t]*(?:\n(?!\|)|$)/gm, "")
      .replace(/^(?:#{1,6}\s+.*|[^\n]*:)\s*$(?=\n\n|$)/gm, "").trim();
  }
  return { unknown: [...unknown], text };
}

export { cleanLinks, recordQuestion, webAnswer } from "./evidence";
