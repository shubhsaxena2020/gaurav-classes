import { describe, expect, it } from "vitest";
import { KINDS } from "@/server/ai/agent/projects/kinds";
import { CannotFit } from "@/server/ai/agent/projects/publish";
import { specification } from "@/server/ai/agent/projects/author";
import { ask, ways } from "@/server/ai/agent/projects/ways";

// A count of one joined to a plural. "3, 2, 1 units" and "3, 2 and 1 units" are lists, and right.
const ONE_PLURAL =
  /(?<![\d/.,]|\d, |\d and )\b1 (?:(?:more|other|equal|full) )?(?:(?!is\b|as\b)[a-z]+s\b|men\b|women\b|people\b|children\b|(?:दिनों|घंटे|घंटों|लोगों|वर्षों|रुपये|प्रश्नों|पृष्ठों)(?![\u0900-\u097F]))/i;

describe("the wording of counts", () => {
  it("never joins 1 to a plural in any kind of question, in English or Hindi", () => {
    const wrong = new Set<string>();
    for (const skill of Object.keys(KINDS) as (keyof typeof KINDS)[])
      for (const [index] of KINDS[skill].entries())
        for (let way = 0; way < ways(skill, index).length; way++)
          for (const hindi of [false, true]) {
            const bodies = new Set<string>();
            for (let seed = 1; seed <= 40; seed++) {
              let q;
              try {
                q = ask(skill, index, way, seed * 97 + index, hindi, bodies);
              } catch {
                // A type with few forms has no new question left to give.
                break;
              }
              for (const s of [q.body, ...q.options, ...q.steps, JSON.stringify([q.data, q.figures])])
                if (ONE_PLURAL.test(s)) wrong.add(skill + "/" + index + "/" + way + ": " + s);
            }
          }
    expect([...wrong]).toEqual([]);
  }, 600_000);

  it("never suggests an order longer than a book may be", () => {
    const spec = specification.parse({ kind: "book", brief: "Average", chapters: 1, pages: 120, questions: 200 });
    expect(new CannotFit(spec, 123, 192).message).toMatch(/Order 192 questions in 120 pages\.$/);
    expect(new CannotFit(spec, 123, 192).message).not.toMatch(/in 123 pages/);
    expect(new CannotFit(spec, 123, null).message).toMatch(/Order fewer topics\.$/);
  });

  it("says one question and one page in a refusal", () => {
    const spec = (hindi: boolean) => specification.parse({ kind: "book", brief: "Average", chapters: 1, pages: 1, questions: 1, hindi });
    for (const hindi of [false, true])
      for (const [pages, questions] of [[7, 1], [7, null]] as const) {
        const { message } = new CannotFit(spec(hindi), pages, questions, { questions: 1, pages: 7 });
        expect(message).not.toMatch(ONE_PLURAL);
        expect(message).not.toMatch(/1 question on these topics do |: they /);
      }
  });
});
