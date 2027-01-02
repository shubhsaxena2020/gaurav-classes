import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { advance, plan, specification } from "@/server/ai/agent/projects/author";
import { checkingReport, compose } from "@/server/ai/agent/projects/layout";
import { publish } from "@/server/ai/agent/projects/publish";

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
        // A worked example is never split, and the practice heading takes its first question with it, so a page may
        // end a little under six tenths full. A chapter end may stop early: a heading does not stand at a page foot.
        expect(result.fill.filter((f) => !f.end && f.share < 0.55)).toEqual([]);
        console.log(book.name, "pages", result.pages, "of", result.book.spec.pages, "questions", result.book.spec.questions, "fill", result.fill.map((f) => f.share.toFixed(2)).join(" "), "press", result.press.map((f) => f.share.toFixed(2)).join(" "));
        // Never padded: at most one page over, and where the types run out, fewer pages and a report that says so.
        // Nor cut: what was ordered, or one of every type there is.
        expect(result.book.spec.questions).toBeGreaterThanOrEqual(draft.spec.questions);
        if (Math.abs(result.pages - result.book.spec.pages) > 1) expect(JSON.stringify(checkingReport(result.book, result))).toContain(String(result.pages));
        expect(result.proved).toBe(result.checked);
      },
      600_000,
    );
});

const passage = "The school library in our town opens at eight. Children return their books on Monday and choose new ones the same day.";
it("prints a shared passage once, above both of its questions", async () => {
  const spec = specification.parse({ kind: "mock", brief: "English practice", chapters: 1, questions: 2, pages: 2, level: "competitive" });
  const draft = await plan(spec, outline([{ title: "English Comprehension", skills: ["reading"] }]));
  const items = [
    [2, "When does the library open?", "At eight", "At nine", "At noon", "On Monday", 0, "The passage says eight.", "", null, passage],
    [2, "On which day do children return books?", "Monday", "Friday", "Sunday", "Tuesday", 0, "The passage says Monday.", "", null, passage],
  ];
  let part = await advance(draft, draft.parts[0], async () => JSON.stringify({ items }));
  part = await advance(draft, part, async (prompt) => {
    // The second solver reads the passage too.
    expect(prompt).toContain(passage.slice(0, 40));
    const sent = JSON.parse(prompt.slice(prompt.indexOf('[{"id":0'))) as { id: number; body: string; options: string[] }[];
    return JSON.stringify(sent.map((q) => ({ id: q.id, choice: q.options.indexOf(q.body.startsWith("When") ? "At eight" : "Monday"), steps: 2 })));
  });
  const book = { ...draft, parts: [part] };
  const blocks = compose(book).sections.flatMap((s) => s.groups?.flatMap((g) => g.blocks) ?? []);
  expect(blocks.filter((b) => b.t === "passage")).toHaveLength(1);
  expect(blocks.findIndex((b) => b.t === "passage")).toBe(blocks.findIndex((b) => b.t === "mcq") - 1);
  const result = await publish(book, "Sample Classes");
  expect(result.faults).toEqual([]);
  expect(result.proved).toBe(0);
});
