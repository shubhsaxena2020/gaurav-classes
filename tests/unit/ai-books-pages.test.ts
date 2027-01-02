import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { plan, specification } from "@/server/ai/agent/projects/author";
import { publish, wrong } from "@/server/ai/agent/projects/publish";

const outline = (chapters: { title: string; skills: string[] }[]) => async () =>
  JSON.stringify({
    title: "Practice that shows the way",
    subtitle: "For class 10 and entrance practice",
    blurb: "Short lessons, solved examples and practice with full solutions.",
    motif: "numbers",
    style: "plain",
    chapters: chapters.map((c) => ({ title: c.title, topics: c.skills.map((s) => s), skills: c.skills })),
  });

const books = [
  {
    name: "work",
    spec: { kind: "book", brief: "Time and work", chapters: 3, questions: 24, pages: 24, level: "competitive" },
    chapters: [
      { title: "Working together", skills: ["work-together"] },
      { title: "Changing teams", skills: ["work-leave", "work-pipes"] },
      { title: "Workers and days", skills: ["work-days"] },
    ],
  },
  {
    name: "hindi",
    spec: { kind: "book", brief: "Ratio and average", chapters: 2, questions: 20, pages: 20, hindi: true },
    chapters: [
      { title: "अनुपात", skills: ["ratio-share", "ratio-change"] },
      { title: "औसत", skills: ["average-basic", "average-change"] },
    ],
  },
];

describe("a book of questions the program writes", () => {
  for (const book of books)
    it(
      "is the ordered length, with no thin or split page: " + book.name,
      async () => {
        const spec = specification.parse(book.spec);
        const draft = await plan(spec, outline(book.chapters));
        const result = await publish(draft, "Sample Classes");
        const out = process.env.R3_OUT;
        if (out) {
          mkdirSync(out, { recursive: true });
          for (const name of ["book.pdf", "report.pdf"]) writeFileSync(out + "/" + book.name + "-" + name, result.files[name]);
        }
        expect(result.faults).toEqual([]);
        expect(result.fill.filter((f) => f.share < 0.6)).toEqual([]);
        expect(wrong(result.book.spec, result)).toBe(0);
        expect(result.proved).toBe(result.checked);
      },
      600_000,
    );
});
