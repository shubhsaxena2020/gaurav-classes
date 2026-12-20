/**
 * Self-check helpers for the paper studio: code recomputation of numeric keys and a two-solver ensemble. Neither ever sees or alters the key
 * beyond comparing it; any doubt becomes a flag for a person, nothing is silently fixed.
 */
import { calcFlags, reviewFlags, type GeneratedQuestion, type SolverVerdict } from "@/server/ai/testgen/checks";

export type Recompute = { status: "agrees" | "disagrees" | "unchecked"; flags: string[] };

/** Recompute the stated arithmetic by code. `unchecked` = the question carries no expression the safe evaluator can read. */
export function recomputeKey(q: GeneratedQuestion): Recompute {
  const flags = calcFlags(q);
  if (flags.length) return { status: "disagrees", flags };
  return { status: q.calc ? "agrees" : "unchecked", flags: [] };
}

/** A numeric-type key nobody recomputed is not trusted: a person looks at it. */
export function uncheckedNumericFlags(q: GeneratedQuestion): string[] {
  return q.type === "numeric" && recomputeKey(q).status === "unchecked" ? ["The numeric answer could not be recomputed by code."] : [];
}

export type NamedVerdict = { solver: string; verdict: SolverVerdict | undefined };

const sameAnswer = (q: GeneratedQuestion, a: SolverVerdict, b: SolverVerdict) => (q.type === "numeric" ? a.value === b.value : a.choice === b.choice);

/**
 * Flags from every solver. The first solver's flags are reported as they are; each further solver adds only what it found that is new, prefixed
 * with its name. Two solvers that both answered but differ from each other are a flag even if one matches the key.
 */
export function ensembleFlags(q: GeneratedQuestion, solvers: readonly NamedVerdict[]): string[] {
  const [first, ...rest] = solvers;
  const base = reviewFlags(q, first?.verdict);
  const out = [...base, ...uncheckedNumericFlags(q)];
  for (const s of rest) for (const f of reviewFlags(q, s.verdict)) if (!base.includes(f)) out.push(`${s.solver}: ${f}`);
  const answered = solvers.filter((s) => s.verdict && (q.type === "numeric" ? s.verdict.value != null : s.verdict.choice != null));
  for (let i = 1; i < answered.length; i++) if (!sameAnswer(q, answered[0].verdict!, answered[i].verdict!)) out.push(`Solvers ${answered[0].solver} and ${answered[i].solver} disagree with each other.`);
  return [...new Set(out)];
}
