/**
 * Reads numbered multiple-choice questions out of past-paper text without a model: "1. question ... (a) .. (b) .. (c) .. (d) ..",
 * options on separate lines or in one line, and an answer key ("Answer Key: 1-b 2-d ..." or "Ans: (b)" under a question).
 * What it cannot read it leaves out: nothing is invented.
 */
export type ParsedPaperQuestion = { n: number; body: string; options: string[]; answerIndex: number | null; page: number; section: string };

const OPT_LINE = /^\s*\(?([A-Fa-f])[.)]\s*(.+)$/;
const OPT_INLINE = /\(([A-Fa-f])\)\s*/g;
const Q_START = /^\s*(?:Q\.?\s*)?(\d{1,3})\s*[.)]\s+(\S.*)$/;
const SECTION = /^\s*(?:section|part)\s*[-:]?\s*([A-Za-z0-9 &,/()-]{2,60})\s*$/i;

const letterIdx = (l: string) => "abcdef".indexOf(l.toLowerCase());

function splitInline(line: string): string[] | null {
  const marks = [...line.matchAll(OPT_INLINE)];
  if (marks.length < 2) return null;
  const out: string[] = [];
  marks.forEach((m, i) => out.push(line.slice((m.index ?? 0) + m[0].length, i + 1 < marks.length ? marks[i + 1].index : undefined).trim()));
  return out.every(Boolean) ? out : null;
}

export function parsePaperText(text: string): ParsedPaperQuestion[] {
  const out: ParsedPaperQuestion[] = [];
  let page = 1;
  let section = "";
  let cur: { n: number; body: string[]; options: string[]; page: number; section: string; ans: number | null } | null = null;
  const keyed = new Map<number, number>();
  let inKey = false;
  const flush = () => {
    if (cur && cur.options.length >= 2 && cur.body.join(" ").trim().length >= 5) out.push({ n: cur.n, body: cur.body.join(" ").replace(/\s+/g, " ").trim(), options: cur.options.map((o) => o.replace(/\s+/g, " ").trim()), answerIndex: cur.ans, page: cur.page, section: cur.section });
    cur = null;
  };
  for (const raw of text.split("\n")) {
    if (raw.includes("\f")) {
      page += (raw.match(/\f/g) ?? []).length;
      if (!raw.replace(/\f/g, "").trim()) continue;
    }
    const line = raw.replace(/\f/g, "").trim();
    if (!line) continue;
    if (/^answer\s*key|^answers?\s*[:\-]?$/i.test(line)) {
      flush();
      inKey = true;
      continue;
    }
    if (inKey) {
      for (const m of line.matchAll(/(\d{1,3})\s*[-.:)]?\s*\(?([A-Fa-f])\)?(?![A-Za-z])/g)) keyed.set(Number(m[1]), letterIdx(m[2]));
      continue;
    }
    const sec = SECTION.exec(line);
    if (sec && !Q_START.test(line)) {
      flush();
      section = sec[1].trim();
      continue;
    }
    const ans = /^\s*(?:ans(?:wer)?|key)\s*[:\-]?\s*\(?([A-Fa-f])\)?\s*$/i.exec(line);
    if (ans && cur) {
      cur.ans = letterIdx(ans[1]);
      continue;
    }
    const q = Q_START.exec(line);
    if (q && !(cur && cur.options.length && !cur.body.length)) {
      flush();
      const rest = q[2];
      const firstOpt = rest.search(/\([A-Fa-f]\)\s*\S/);
      cur = { n: Number(q[1]), body: [firstOpt > 0 ? rest.slice(0, firstOpt).trim() : rest], options: [], page, section, ans: null };
      if (firstOpt > 0) {
        const opts = splitInline(rest.slice(firstOpt));
        if (opts) cur.options.push(...opts);
      }
      continue;
    }
    if (!cur) continue;
    const inline = splitInline(line);
    if (inline && !cur.options.length) {
      cur.options.push(...inline);
      continue;
    }
    const o = OPT_LINE.exec(line);
    if (o && letterIdx(o[1]) === cur.options.length) {
      cur.options.push(o[2]);
      continue;
    }
    if (!cur.options.length) cur.body.push(line);
    else if (cur.options.length) cur.options[cur.options.length - 1] += ` ${line}`;
  }
  flush();
  return out.map((q) => (q.answerIndex === null && keyed.has(q.n) ? { ...q, answerIndex: keyed.get(q.n)! } : q)).map((q) => (q.answerIndex !== null && q.answerIndex >= q.options.length ? { ...q, answerIndex: null } : q));
}

/** Lower-case words only: the base of de-duplication and the copy check. */
export const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

export function fingerprintOf(body: string, options: string[]): string {
  return `${words(body).join(" ")}|${options.map((o) => words(o).join(" ")).sort().join("|")}`;
}
