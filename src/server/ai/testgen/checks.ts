import { z } from "zod";
import { words } from "./paper-parse";

// ---------------------------------------------------------------------------------------------
// The shape the model must produce (anything else is dropped, never repaired)
// ---------------------------------------------------------------------------------------------
export const GeneratedQuestion = z.object({
  type: z.enum(["mcq_single", "numeric"]).default("mcq_single"),
  body: z.string().trim().min(8).max(1500),
  options: z.array(z.string().trim().min(1).max(300)).max(6).default([]),
  /** index of the correct option (mcq) */
  answer: z.number().int().min(0).max(5).optional(),
  /** numeric answer (type numeric) */
  numericAnswer: z.number().finite().optional(),
  tolerance: z.number().min(0).optional(),
  explanation: z.string().trim().min(5).max(2000),
  topic: z.string().trim().max(120).default(""),
  difficulty: z.enum(["easy", "medium", "hard"]),
  difficultyReason: z.string().trim().default(""),
  /** arithmetic that yields the answer, when the question is a calculation: recomputed by code */
  calc: z.string().trim().max(200).optional(),
  basedOn: z.array(z.string()).default([]),
});
export type GeneratedQuestion = z.infer<typeof GeneratedQuestion>;

/** Reads a JSON array out of a model answer (possibly fenced or wrapped in prose). */
export function parseJsonArray(raw: string): unknown[] {
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) return [];
  try {
    const v = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const KEY_ALIASES: Record<string, string> = { difficulty_reason: "difficultyReason", numeric_answer: "numericAnswer", based_on: "basedOn", correct: "answer", answer_index: "answer", question: "body" };
export function normaliseItem(item: unknown): unknown {
  if (!item || typeof item !== "object") return item;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item as Record<string, unknown>)) o[KEY_ALIASES[k] ?? k] = v;
  if (Array.isArray(o.answer)) o.answer = o.answer.length === 1 ? o.answer[0] : undefined;
  return o;
}

export type Rejected = { reason: "invalid" | "duplicate" | "copy"; detail: string };

/** Structural validation of one generated question. Returns the clean question or why it was refused. */
export function validateGenerated(item: unknown): { ok: true; q: GeneratedQuestion } | { ok: false; why: string } {
  const r = GeneratedQuestion.safeParse(normaliseItem(item));
  if (!r.success) return { ok: false, why: r.error.issues[0]?.message ?? "invalid" };
  const q = r.data;
  if (q.type === "numeric") {
    if (q.numericAnswer === undefined) return { ok: false, why: "numeric answer missing" };
    return { ok: true, q: { ...q, options: [], tolerance: q.tolerance ?? 0 } };
  }
  if (q.options.length !== 4) return { ok: false, why: "needs exactly 4 options" };
  const norm = q.options.map((o) => words(o).join(" "));
  if (new Set(norm).size !== norm.length) return { ok: false, why: "duplicate options" };
  if (q.answer === undefined || q.answer >= q.options.length) return { ok: false, why: "answer index missing or out of range" };
  return { ok: true, q };
}

// ---------------------------------------------------------------------------------------------
// Copy and duplicate detection
// ---------------------------------------------------------------------------------------------
const shingles = (w: string[], n = 3) => {
  const s = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) s.add(w.slice(i, i + n).join(" "));
  return s;
};

export function similarity(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  if (wa.length < 4 || wb.length < 4) return wa.join(" ") === wb.join(" ") ? 1 : 0;
  const sa = shingles(wa);
  const sb = shingles(wb);
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter || 1);
}

/** Longest run of identical consecutive words shared by two texts. */
export function longestCommonRun(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  let best = 0;
  let prev = new Array<number>(wb.length + 1).fill(0);
  for (let i = 1; i <= wa.length; i++) {
    const cur = new Array<number>(wb.length + 1).fill(0);
    for (let j = 1; j <= wb.length; j++) {
      if (wa[i - 1] === wb[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    }
    prev = cur;
  }
  return best;
}

/** A short quote (up to this many words in a row) is fine; more than that copied from a source is a copy. */
export const MAX_QUOTE_WORDS = 9;
export const COPY_SIMILARITY = 0.6;

export function copyOf(body: string, options: string[], sources: { id: string; body: string; options: string[] }[]): { id: string; sim: number; run: number } | null {
  const mine = `${body} ${options.join(" ")}`;
  for (const s of sources) {
    const theirs = `${s.body} ${s.options.join(" ")}`;
    const sim = similarity(body, s.body);
    const run = longestCommonRun(mine, theirs);
    if (sim >= COPY_SIMILARITY || (run > MAX_QUOTE_WORDS && sim >= 0.35)) return { id: s.id, sim, run };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Numbers recomputed by code (no eval): + - * / ^ % parentheses, decimals
// ---------------------------------------------------------------------------------------------
export function evalExpr(src: string): number | null {
  const s = src.replace(/[×x]/g, "*").replace(/÷/g, "/").replace(/\s+/g, "").replace(/,/g, "");
  if (!s || !/^[0-9+\-*/^%().]+$/.test(s)) return null;
  let i = 0;
  const peek = () => s[i];
  function num(): number {
    const m = /^\d+(\.\d+)?|^\.\d+/.exec(s.slice(i));
    if (!m) throw new Error("num");
    i += m[0].length;
    return Number(m[0]);
  }
  function atom(): number {
    if (peek() === "(") {
      i++;
      const v = add();
      if (peek() !== ")") throw new Error("paren");
      i++;
      return v;
    }
    return num();
  }
  // A sign binds looser than ^ (-2^2 = -4), so it is read above the power level; 2^-3 still works (sign in the exponent).
  function pow(): number {
    const b = atom();
    if (peek() === "^") {
      i++;
      return Math.pow(b, signed());
    }
    return b;
  }
  function signed(): number {
    if (peek() === "-") {
      i++;
      return -signed();
    }
    if (peek() === "+") {
      i++;
      return signed();
    }
    return pow();
  }
  function pct(): number {
    let v = signed();
    while (peek() === "%") {
      i++;
      v /= 100;
    }
    return v;
  }
  function mul(): number {
    let v = pct();
    while (peek() === "*" || peek() === "/") {
      const op = s[i++];
      const r = pct();
      v = op === "*" ? v * r : v / r;
    }
    return v;
  }
  function add(): number {
    let v = mul();
    while (peek() === "+" || peek() === "-") {
      const op = s[i++];
      const r = mul();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  }
  try {
    const v = add();
    return i === s.length && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/** The number in an option text such as "Rs. 1,250", "45%" or "3.5 km"; null when there is none or more than one. */
export function numberIn(text: string): number | null {
  const m = text.replace(/,/g, "").match(/-?\d+(\.\d+)?/g);
  return m && m.length === 1 ? Number(m[0]) : null;
}

/** The most a numeric key may be off and still count as right: 1% of the answer (at least 0.01). A model-set tolerance above this is capped and flagged. */
export const capTolerance = (answer: number | undefined, tol: number | undefined) => Math.min(tol ?? 0, Math.max(0.01 * Math.abs(answer ?? 0), 0.01));
const tolFlag = (q: GeneratedQuestion) => (q.type === "numeric" && q.numericAnswer !== undefined && (q.tolerance ?? 0) > capTolerance(q.numericAnswer, q.tolerance) + 1e-12 ? [`Tolerance ${q.tolerance} is wider than 1% of the answer; it was capped to ${capTolerance(q.numericAnswer, q.tolerance)}.`] : []);
const close = (a: number, b: number, tol: number) => Math.abs(a - b) <= Math.max(tol, 1e-6 * Math.max(1, Math.abs(b)));

/** Flags from recomputing a calculation with code. Empty when it agrees or cannot be checked. */
export function calcFlags(q: GeneratedQuestion): string[] {
  if (!q.calc) return [];
  const v = evalExpr(q.calc);
  if (v === null) return [];
  if (q.type === "numeric") return q.numericAnswer !== undefined && !close(v, q.numericAnswer, capTolerance(q.numericAnswer, q.tolerance)) ? [`Recomputed ${q.calc} = ${round(v)}, but the key says ${q.numericAnswer}.`] : [];
  const opt = q.answer !== undefined ? numberIn(q.options[q.answer] ?? "") : null;
  if (opt === null) return [];
  // The marked option must equal the recomputed value up to the rounding the option itself shows (half a unit of its last decimal place). A looser
  // band (the old 0.5 percent of the value) accepted a wrong key whenever the distractors sat close to the answer.
  return close(v, opt, roundingOf(options0(q))) ? [] : [`Recomputed ${q.calc} = ${round(v)}, but the marked option is ${opt}.`];
}
const options0 = (q: GeneratedQuestion) => (q.answer !== undefined ? q.options[q.answer] ?? "" : "");
/** Half a unit of the last decimal place written in an option ("12.5" -> 0.05, "40" -> 0.5), at least 1e-9. */
const roundingOf = (text: string) => {
  const m = /\d+\.(\d+)/.exec(text.replace(/,/g, ""));
  return Math.max(0.5 * Math.pow(10, -(m ? m[1].length : 0)), 1e-9);
};
const round = (n: number) => Math.round(n * 1e6) / 1e6;

// ---------------------------------------------------------------------------------------------
// The independent solving pass
// ---------------------------------------------------------------------------------------------
export type SolverVerdict = { id: string; choice: number | null; /** numeric questions: the number the solver got */ value?: number | null; ambiguous?: boolean; multiple?: boolean };

export function parseSolver(raw: string): SolverVerdict[] {
  return parseJsonArray(raw).flatMap((x) => {
    if (!x || typeof x !== "object") return [];
    const o = x as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : typeof o.id === "number" ? String(o.id) : null;
    if (!id) return [];
    const c = o.choice ?? o.answer;
    const v = typeof o.value === "number" && Number.isFinite(o.value) ? o.value : null;
    return [{ id, choice: typeof c === "number" && Number.isInteger(c) ? c : null, value: v, ambiguous: o.ambiguous === true, multiple: o.multiple_correct === true || o.multiple === true }];
  });
}

/** Every reason a person must look at this question before it is used. Empty = the independent solver agreed with the key. */
export function reviewFlags(q: GeneratedQuestion, verdict: SolverVerdict | undefined): string[] {
  const flags: string[] = [...tolFlag(q), ...calcFlags(q)];
  if (q.difficultyReason.length < 12) flags.push("Difficulty label has no justification.");
  if (!verdict) {
    flags.push("The independent solver did not answer this question.");
    return flags;
  }
  if (verdict.ambiguous) flags.push("Solver found the question ambiguous.");
  if (verdict.multiple) flags.push("Solver found more than one correct option.");
  if (q.type === "numeric") {
    if (verdict.value === null || verdict.value === undefined) flags.push("Solver could not decide an answer.");
    else if (q.numericAnswer !== undefined && !close(verdict.value, q.numericAnswer, capTolerance(q.numericAnswer, q.tolerance))) flags.push(`Solver got ${verdict.value} but the key is ${q.numericAnswer}.`);
  } else if (verdict.choice === null) flags.push("Solver could not decide an answer.");
  else if (q.type === "mcq_single" && verdict.choice !== q.answer) flags.push(`Solver chose option ${String.fromCharCode(65 + verdict.choice)} but the key is ${String.fromCharCode(65 + (q.answer ?? 0))}.`);
  return flags;
}
