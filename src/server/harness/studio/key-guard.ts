/**
 * Key separation for the paper studio. A model that SOLVES or CRITIQUES a question is shown the public question only: type, text and
 * options. The key, the explanation, the recomputation expression and the tolerance never travel with it. `toPublicQuestion` is the only
 * projection used for model input, and `assertPublicModelInput` is the runtime tripwire in front of every solver call.
 */
import type { GeneratedQuestion } from "@/server/ai/testgen/checks";

export type PublicQuestion = { id: string; type: "mcq_single" | "numeric"; question: string; options: string[] };

/** The only shape a solver sees. Built by listing the allowed fields, never by deleting the forbidden ones. */
export function toPublicQuestion(id: string, q: Pick<GeneratedQuestion, "type" | "body" | "options">): PublicQuestion {
  return { id, type: q.type, question: q.body, options: [...q.options] };
}

/** Property names that mean "the answer" in any spelling the generator or a fixture uses. */
export const KEY_FIELDS = ["answer", "answerindex", "answer_index", "correct", "correctoption", "key", "numericanswer", "numeric_answer", "explanation", "solution", "calc", "tolerance", "truth", "wrongkey"] as const;

export class KeyLeak extends Error {
  constructor(readonly why: string) {
    super(`answer key would reach the model: ${why}`);
  }
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

function scan(v: unknown, path: string): void {
  if (Array.isArray(v)) v.forEach((x, i) => scan(x, `${path}[${i}]`));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if ((KEY_FIELDS as readonly string[]).includes(k.toLowerCase())) throw new KeyLeak(`field "${k}" at ${path}`);
      scan(x, `${path}.${k}`);
    }
  }
}

/**
 * Throws KeyLeak when the model-bound payload has a key-bearing field, or when the written-out explanation of any keyed question appears in
 * the prompt text. `payload` is the structured data about to be serialised; `prompt` is the final text; `keyed` is the full questions.
 */
export function assertPublicModelInput(payload: unknown, prompt: string, keyed: readonly Pick<GeneratedQuestion, "explanation">[]): void {
  scan(payload, "payload");
  const p = norm(prompt);
  for (const q of keyed) {
    const e = norm(q.explanation);
    if (e.length >= 12 && p.includes(e)) throw new KeyLeak("a worked explanation is inside the prompt");
  }
}
