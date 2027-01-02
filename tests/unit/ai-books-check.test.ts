import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import { extractPdfText } from "@/server/ai/testgen/extract";
import { plan, specification } from "@/server/ai/agent/projects/author";
import { Ink } from "@/server/ai/agent/projects/ink";
import { compose, type Block } from "@/server/ai/agent/projects/layout";
import { printBook } from "@/server/ai/agent/projects/pdf";
import { compile } from "@/server/ai/agent/projects/pieces";
import { fitted, publish } from "@/server/ai/agent/projects/publish";
import { KINDS } from "@/server/ai/agent/projects/kinds";
import { theme } from "@/server/ai/agent/projects/themes";
import { ask, ways } from "@/server/ai/agent/projects/ways";

const face = { centre: "Sample Classes", edition: "" };
const draft = (order: object, skills = ["average-basic", "average-change"]) => {
  const spec = specification.parse({ kind: "book", brief: "Average booklet", chapters: 1, pages: 12, ...order });
  return plan(spec, async () =>
    JSON.stringify({ title: "Average", subtitle: "Practice", blurb: "Lessons and practice.", motif: "numbers", style: "plain", chapters: [{ title: "Average", topics: skills, skills }] }),
  );
};
const body = async (blocks: Block[]) => {
  const book = await draft({});
  return printBook(book, [{ kind: "body", title: "Average", chapter: 0, groups: [{ cols: 1, blocks }] }], face);
};
const filler = (n: number): Block[] => Array.from({ length: n }, (_, i) => ({ t: "p", text: "Line number " + i + " of the lesson." }));
const style = () => {
  const spec = specification.parse({ kind: "book", brief: "Average", chapters: 1, pages: 12 });
  return { ink: new Ink({ title: "t", author: "a" }), t: theme(spec), pt: 10.8 };
};

describe("the pages of a book", () => {
  it("never leaves a section heading with one line under it at the foot of a page", async () => {
    for (let n = 6; n <= 26; n++) {
      const printed = await body([...filler(n), { t: "chapter", chapter: 0, title: "Average", learn: ["Find an average."] }, { t: "topic", n: "1.1", text: "Zebra heading" }, { t: "p", text: "One short line." }, { t: "p", text: "omega ".repeat(70) }]);
      const page = (await extractPdfText(printed.bytes)).pages.find((p) => p.includes("Zebra"))!;
      expect(page, "filler " + n).toContain("omega");
    }
  }, 120_000);

  it("spreads the room a moved box leaves between the blocks, not at the foot", async () => {
    const printed = await body([
      ...filler(16),
      { t: "box", tone: "rule", label: "The rule", lines: Array.from({ length: 16 }, (_, i) => "Rule line " + i) },
    ]);
    expect(printed.pages).toBe(2);
    expect(printed.fill[0].share).toBeGreaterThan(0.95);
  });

  it("reads back a book of more than 120 pages", async () => {
    const printed = await body(filler(4500));
    expect(printed.pages).toBeGreaterThan(120);
  }, 120_000);

  it("closes the box of a solved example that is carried over", () => {
    const pieces = compile(style(), { t: "example", label: "Solved example 1", level: 1, question: "What is 2 + 2?", options: ["1", "2", "3", "4"], steps: ["Add.", "So 4."], answer: "Answer: (D) 4" }, 340);
    const carried = pieces.find((p) => p.carry)!.carry!();
    expect(carried.foot).toBeDefined();
    expect(carried.head).toBeDefined();
  });

  it("sets the four options of a row on one line, with a fraction among them", () => {
    const s = style();
    const text = vi.spyOn(s.ink, "text");
    s.ink.d.addPage();
    compile(s, { t: "mcq", n: 1, question: "How long?", options: ["2 days", "3 days", "4 days", "31 1/3 days"] }, 340)[0].draw(0, 0);
    const ys = text.mock.calls.filter((c) => /^\([A-D]\)$/.test(c[0])).map((c) => c[2]);
    expect(ys).toHaveLength(4);
    expect(new Set(ys).size).toBe(1);
  });

  it("does not print the same line of a syllogism solution twice", () => {
    const bodies = new Set<string>();
    for (const [index] of KINDS.syllogism.entries())
      for (let way = 0; way < ways("syllogism", index).length; way++)
        for (let seed = 1; seed <= 12; seed++) {
          const { steps } = ask("syllogism", index, way, seed * 97 + index, false, bodies);
          expect(new Set(steps).size, steps.join("\n")).toBe(steps.length);
        }
  });

  it("draws crop marks outside the bleed, and keeps options apart on a phone", async () => {
    const result = await publish(await draft({ questions: 6 }), "Sample Classes");
    const raw = result.files["print.pdf"].toString("latin1");
    const box = (name: string) => Number(new RegExp("/" + name + " \\[\\s*[\\d.]+ [\\d.]+ ([\\d.]+)").exec(raw)![1]);
    expect(box("MediaBox")).toBeGreaterThan(box("BleedBox") + 10);
    expect(box("BleedBox")).toBeGreaterThan(box("TrimBox"));
    expect(strFromU8(unzipSync(result.files["book.epub"])["book.css"])).toMatch(/\.options li\{[^}]*padding-right/);
    expect(compose(result.book).checked).toBeGreaterThan(6);
  }, 300_000);

  it("gives both nearest orders in numbers when it refuses one", async () => {
    const refused = async (order: object) =>
      fitted(await draft(order), face).then(
        () => "made",
        (e: Error) => e.message,
      );
    // Too short even for one question: the smallest book there is.
    expect(await refused({ questions: 10, pages: 6 })).toMatch(/Order 10 questions in \d+ pages, or \d+ questions? in \d+ pages\./);
    expect(await refused({ questions: 4, pages: 40 })).toMatch(/Order \d+ pages, or \d+ questions in 40 pages\.|even 200 questions.*make only \d+ pages/);
  }, 600_000);
});
