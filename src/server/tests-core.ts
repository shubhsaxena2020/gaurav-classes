/**
 * Pure test logic: grading, marks arithmetic, ranking and CSV parsing. No database here, so it can be checked
 * against hand-computed fixtures. Marks are integers in hundredths (4 marks = 400).
 */
export type QuestionType = "mcq_single" | "mcq_multi" | "numeric";
export type Difficulty = "easy" | "medium" | "hard";
export const QUESTION_TYPES: QuestionType[] = ["mcq_single", "mcq_multi", "numeric"];
export const TYPE_LABEL: Record<QuestionType, string> = { mcq_single: "Single correct", mcq_multi: "Multiple correct", numeric: "Numeric" };
export const MAX_OPTIONS = 6;
export const MIN_OPTIONS = 2;

export type McqAnswer = { options: number[] };
export type NumericAnswer = { value: number; tolerance: number };
export type StoredAnswer = McqAnswer | NumericAnswer;
export type CleanResponse = { options: number[] } | { value: string };
export type Verdict = "correct" | "wrong" | "skipped";

/** "4" -> 400, "0.25" -> 25, "1.5" -> 150. Null when it is not a number with at most two decimals. */
export function parseMarks(raw: string): number | null {
  const s = raw.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

/** 400 -> "4", 25 -> "0.25", -150 -> "-1.5". */
export function fmtMarks(hundredths: number): string {
  const v = hundredths / 100;
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)));
}

export function parseNumber(raw: string): number | null {
  const s = raw.trim().replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Turns whatever the client sent into a clean response for this question type, or null when it is blank (= skipped). */
export function cleanResponse(type: QuestionType, optionCount: number, raw: unknown): CleanResponse | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { options?: unknown; value?: unknown };
  if (type === "numeric") {
    const v = typeof r.value === "string" || typeof r.value === "number" ? String(r.value).trim() : "";
    if (!v || parseNumber(v) === null) return null;
    return { value: v };
  }
  if (!Array.isArray(r.options)) return null;
  const set = [...new Set(r.options.filter((x): x is number => Number.isInteger(x) && x >= 0 && x < optionCount))].sort((a, b) => a - b);
  if (!set.length) return null;
  if (type === "mcq_single" && set.length !== 1) return null;
  return { options: set };
}

/** Right only when the chosen set equals the answer set (no partial credit). Numeric: within the tolerance. */
export function grade(type: QuestionType, answer: unknown, response: CleanResponse | null): Verdict {
  if (!response) return "skipped";
  if (type === "numeric") {
    const a = answer as NumericAnswer;
    const given = parseNumber((response as { value: string }).value);
    if (given === null) return "skipped";
    return Math.abs(given - a.value) <= (a.tolerance ?? 0) + 1e-9 ? "correct" : "wrong";
  }
  const want = [...(answer as McqAnswer).options].sort((a, b) => a - b);
  const got = (response as { options: number[] }).options;
  return want.length === got.length && want.every((x, i) => x === got[i]) ? "correct" : "wrong";
}

/** Marks for one question in hundredths: +marks when right, -negative when wrong, 0 when skipped. */
export const marksFor = (v: Verdict, marks: number, negative: number) => (v === "correct" ? marks : v === "wrong" ? -negative : 0);

export type GradableQuestion = { id: string; type: QuestionType; options: unknown; answer: unknown; marks: number; negative: number };
export type ScoredQuestion = { id: string; verdict: Verdict; delta: number };

export function scoreAttempt(qs: GradableQuestion[], responses: Map<string, unknown>) {
  const per: ScoredQuestion[] = qs.map((q) => {
    const clean = cleanResponse(q.type, Array.isArray(q.options) ? q.options.length : 0, responses.get(q.id));
    const verdict = grade(q.type, q.answer, clean);
    return { id: q.id, verdict, delta: marksFor(verdict, q.marks, q.negative) };
  });
  return {
    per,
    score: per.reduce((s, p) => s + p.delta, 0),
    correct: per.filter((p) => p.verdict === "correct").length,
    wrong: per.filter((p) => p.verdict === "wrong").length,
    skipped: per.filter((p) => p.verdict === "skipped").length,
  };
}

/** Competition ranking: equal scores share a rank and the next rank skips (1, 2, 2, 4). */
export function rankScores<T extends { score: number }>(rows: T[]): (T & { rank: number })[] {
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  const out: (T & { rank: number })[] = [];
  sorted.forEach((r, i) => out.push({ ...r, rank: i > 0 && sorted[i - 1].score === r.score ? out[i - 1].rank : i + 1 }));
  return out;
}

export type TopicRow = { subject: string; chapter: string; questions: number; correct: number; wrong: number; skipped: number; obtained: number; max: number; percent: number };

/** Topic-wise analysis from graded rows. `percent` is marks obtained over marks available (never below 0). */
export function topicAnalysis(rows: { subject: string; chapter: string; verdict: Verdict; delta: number; marks: number }[]): TopicRow[] {
  const map = new Map<string, TopicRow>();
  for (const r of rows) {
    const key = `${r.subject}\u0000${r.chapter}`;
    const t = map.get(key) ?? { subject: r.subject, chapter: r.chapter, questions: 0, correct: 0, wrong: 0, skipped: 0, obtained: 0, max: 0, percent: 0 };
    t.questions++;
    t[r.verdict]++;
    t.obtained += r.delta;
    t.max += r.marks;
    map.set(key, t);
  }
  return [...map.values()]
    .map((t) => ({ ...t, percent: t.max > 0 ? Math.max(0, Math.round((t.obtained / t.max) * 1000) / 10) : 0 }))
    .sort((a, b) => a.percent - b.percent);
}

// ---------------------------------------------------------------------------------------------
// CSV import of questions
// ---------------------------------------------------------------------------------------------
/** RFC 4180 style: quoted fields may hold commas, quotes ("") and line breaks. Blank lines are skipped. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(cur);
      cur = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cur);
      cur = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

export type ParsedQuestion = { type: QuestionType; chapter: string; difficulty: Difficulty; body: string; options: string[]; answer: StoredAnswer; explanation: string };
export type CsvIssue = { line: number; message: string };

export const CSV_TEMPLATE =
  "type,chapter,difficulty,question,option_a,option_b,option_c,option_d,option_e,option_f,answer,tolerance,explanation\n" +
  'single,Algebra,easy,"If 2x + 3 = 11, what is x?",2,3,4,5,,,C,,"2x = 8, so x = 4"\n' +
  'multi,Algebra,medium,"Which of these are prime?",2,4,5,9,,,"A;C",,"2 and 5 are prime"\n' +
  'numeric,Geometry,hard,"Sum of the angles of a triangle in degrees?",,,,,,,180,0.5,"Always 180"\n';

const TYPE_ALIASES: Record<string, QuestionType> = { single: "mcq_single", mcq_single: "mcq_single", mcq: "mcq_single", multi: "mcq_multi", mcq_multi: "mcq_multi", multiple: "mcq_multi", numeric: "numeric", number: "numeric" };
const LETTERS = "ABCDEF";

/** Validates every row and reports every problem with its line number. Nothing is imported unless the whole file is clean. */
export function parseQuestionCsv(text: string): { rows: ParsedQuestion[]; issues: CsvIssue[] } {
  const table = parseCsv(text);
  const issues: CsvIssue[] = [];
  if (table.length < 2) return { rows: [], issues: [{ line: 1, message: "The file has no question rows. Use the template." }] };
  const header = table[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  for (const need of ["type", "question", "answer"]) if (col(need) < 0) issues.push({ line: 1, message: `Missing column "${need}". Use the template.` });
  if (issues.length) return { rows: [], issues };
  const rows: ParsedQuestion[] = [];
  for (let i = 1; i < table.length; i++) {
    const line = i + 1;
    const cell = (name: string) => (table[i][col(name)] ?? "").trim();
    const bad = (message: string) => issues.push({ line, message });
    const type = TYPE_ALIASES[cell("type").toLowerCase()];
    if (!type) {
      bad(`Type must be single, multi or numeric (got "${cell("type")}").`);
      continue;
    }
    const body = cell("question");
    if (body.length < 3) {
      bad("The question text is missing.");
      continue;
    }
    const diffRaw = (cell("difficulty") || "medium").toLowerCase();
    if (!["easy", "medium", "hard"].includes(diffRaw)) {
      bad(`Difficulty must be easy, medium or hard (got "${diffRaw}").`);
      continue;
    }
    const base = { chapter: cell("chapter").slice(0, 120), difficulty: diffRaw as Difficulty, body: body.slice(0, 2000), explanation: cell("explanation").slice(0, 2000) };
    if (type === "numeric") {
      const v = parseNumber(cell("answer"));
      const tolRaw = cell("tolerance");
      const tol = tolRaw === "" ? 0 : parseNumber(tolRaw);
      if (v === null) bad(`Numeric answer must be a number (got "${cell("answer")}").`);
      else if (tol === null || tol < 0) bad(`Tolerance must be zero or a positive number (got "${tolRaw}").`);
      else rows.push({ ...base, type, options: [], answer: { value: v, tolerance: tol } });
      continue;
    }
    const options = [...LETTERS].map((l) => cell(`option_${l.toLowerCase()}`));
    const used = options.map((o, k) => (o ? k : -1)).filter((k) => k >= 0);
    // Options must be filled from A without gaps.
    if (used.length < MIN_OPTIONS || used.some((k, idx) => k !== idx)) {
      bad("Fill option_a, option_b, ... in order (at least two, no gaps).");
      continue;
    }
    const opts = options.slice(0, used.length).map((o) => o.slice(0, 500));
    const letters = cell("answer").toUpperCase().split(/[\s;,|/]+/).filter(Boolean).flatMap((x) => (/^[A-F]+$/.test(x) && x.length > 1 && type === "mcq_multi" ? [...x] : [x]));
    const idxs = [...new Set(letters.map((l) => LETTERS.indexOf(l)))].sort((a, b) => a - b);
    if (!letters.length || idxs.some((k) => k < 0 || k >= opts.length) || letters.some((l) => l.length !== 1)) {
      bad(`Answer must be option letters between A and ${LETTERS[opts.length - 1]} (got "${cell("answer")}").`);
      continue;
    }
    if (type === "mcq_single" && idxs.length !== 1) {
      bad("A single-correct question needs exactly one answer letter.");
      continue;
    }
    rows.push({ ...base, type, options: opts, answer: { options: idxs } });
  }
  if (!rows.length && !issues.length) issues.push({ line: 1, message: "The file has no question rows. Use the template." });
  return { rows: issues.length ? [] : rows, issues };
}

/** A student "passed" a test with at least this share of its total marks. The app has no per-test pass mark, so the summary tables use one rule everywhere. */
export const PASS_PERCENT = 40;
/** True when `score` (hundredths) reaches PASS_PERCENT of `max` (hundredths). Integer maths so the SQL and the TypeScript rule agree exactly. */
export const isPass = (score: number, max: number) => max > 0 && score * 100 >= max * PASS_PERCENT;
