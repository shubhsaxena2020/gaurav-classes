import { mkdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { plan, specification } from "@/server/ai/agent/projects/author";
import { CannotFit, publish } from "@/server/ai/agent/projects/publish";

type Order = { name: string; title: string; subtitle: string; motif: string; spec: object; chapters: [string, string[]][] };
const ORDERS: Order[] = [
  {
    name: "work",
    title: "Time and Work",
    subtitle: "For class 10 students preparing for entrance exams",
    motif: "work",
    spec: { kind: "book", brief: "Time and work for entrance practice", chapters: 3, questions: 20, pages: 24, level: "competitive" },
    chapters: [
      ["Working Together", ["work-together"]],
      ["Changing Teams and Pipes", ["work-leave", "work-pipes"]],
      ["Workers, Hours and Efficiency", ["work-days"]],
    ],
  },
  {
    name: "reason",
    title: "Syllogism and Direction Sense",
    subtitle: "Reasoning practice for SSC and bank exams",
    motif: "reasoning",
    spec: { kind: "book", brief: "Syllogism and direction sense for SSC and bank exams", chapters: 2, questions: 15, pages: 20, design: "studio", level: "competitive" },
    chapters: [
      ["Statements and Conclusions", ["syllogism"]],
      ["Direction Sense", ["direction"]],
    ],
  },
  {
    name: "hindi",
    title: "अनुपात और औसत",
    subtitle: "कक्षा 8 के लिए गणित",
    motif: "ratio",
    spec: { kind: "book", brief: "कक्षा 8 के लिए अनुपात और औसत", chapters: 2, questions: 20, pages: 20, design: "classic", hindi: true },
    chapters: [
      ["अनुपात", ["ratio-share", "ratio-change"]],
      ["औसत", ["average-basic", "average-change"]],
    ],
  },
  {
    name: "paper",
    title: "",
    subtitle: "",
    motif: "test",
    spec: { kind: "mock", brief: "SSC CGL style practice test: reasoning and quantitative aptitude", chapters: 2, questions: 50, pages: 10, level: "competitive", size: "A4" },
    chapters: [
      ["Reasoning", ["series", "coding", "blood", "direction", "syllogism", "seating-row", "seating-circle", "ranking", "calendar", "clocks"]],
      ["Maths", ["percent-change", "percent-compare", "profit", "interest", "ratio-share", "ratio-change", "average-basic", "average-change", "work-together", "work-days", "work-pipes"]],
    ],
  },
  {
    name: "percent",
    title: "Percentage and Profit",
    subtitle: "Practice for SSC and bank exams",
    motif: "percent",
    spec: { kind: "book", brief: "Percentage and profit for SSC and bank exams", chapters: 2, questions: 80, pages: 30, level: "competitive" },
    chapters: [
      ["Percentage", ["percent-change", "percent-compare"]],
      ["Profit and Loss", ["profit"]],
    ],
  },
  {
    name: "average-hindi",
    title: "औसत",
    subtitle: "अभ्यास पुस्तिका",
    motif: "numbers",
    spec: { kind: "book", brief: "औसत पर एक अध्याय की पुस्तिका", chapters: 1, questions: 30, pages: 12, hindi: true },
    chapters: [["औसत", ["average-basic", "average-change"]]],
  },
];

const outline = (o: Order) => async () =>
  JSON.stringify({
    title: o.title || "Practice",
    subtitle: o.subtitle || "Practice",
    blurb: "hindi" in o.spec ? "छोटे पाठ, हल किए उदाहरण और पूरे हल के साथ अभ्यास।" : "Short lessons, solved examples and practice with full solutions.",
    motif: o.motif,
    style: "plain",
    chapters: o.chapters.map(([title, skills]) => ({ title, topics: skills.slice(0, 4), skills })),
  });

describe("a book is what was ordered", () => {
  for (const order of ORDERS)
    it(
      order.name,
      async () => {
        const spec = specification.parse(order.spec);
        const result = await publish(await plan(spec, outline(order)), "Sample Classes");
        const practice = result.book.parts.filter((p) => p.topic === undefined).flatMap((p) => p.accepted);
        const out = process.env.R5_OUT;
        if (out) {
          mkdirSync(out + "/" + order.name, { recursive: true });
          for (const [name, bytes] of Object.entries(result.files)) writeFileSync(out + "/" + order.name + "/" + name, bytes);
          writeFileSync(out + "/" + order.name + "/book.json", JSON.stringify(result.book));
        }
        console.log(
          order.name,
          "pages", result.pages, "of", spec.pages,
          "questions", practice.length, "of", spec.questions,
          "examples", result.checked - practice.length,
          "fit", JSON.stringify(result.book.fit ?? {}),
          "fill", result.fill.map((f) => f.share.toFixed(2) + (f.end ? "e" : "")).join(" "),
        );
        expect(practice).toHaveLength(spec.questions);
        expect(result.faults).toEqual([]);
        expect(Math.abs(result.pages - spec.pages)).toBeLessThanOrEqual(1);
        // 70 % is what is aimed at; a block that cannot break may leave a page a little under it.
        expect(result.fill.filter((f) => !f.end && f.share < 0.6)).toEqual([]);
        expect(result.proved).toBe(result.checked);
      },
      600_000,
    );

  it("says before making it that an order cannot fit, with the nearest two that do", async () => {
    const order: Order = {
      ...ORDERS[4],
      spec: { kind: "book", brief: "Percentage, profit, ratio and average", chapters: 3, questions: 42, pages: 8, level: "competitive" },
      chapters: [
        ["Percentage", ["percent-change", "percent-compare"]],
        ["Profit and Interest", ["profit", "interest"]],
        ["Ratio and Average", ["ratio-share", "average-basic"]],
      ],
    };
    const { fitted } = await import("@/server/ai/agent/projects/publish");
    const draft = await plan(specification.parse(order.spec), outline(order));
    const refused = await fitted(draft, { centre: "Sample Classes", edition: "" }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(refused).toBeInstanceOf(CannotFit);
    console.log((refused as Error).message);
    expect((refused as Error).message).toMatch(/42 questions on these topics do not fit in 8 pages: they need at least \d+/);
  }, 600_000);

  it("sets twice as many questions as solved examples when no number is given", async () => {
    const book = await plan(specification.parse({ kind: "book", brief: "Time and work", chapters: 1, pages: 16 }), outline({ ...ORDERS[0], chapters: [["Working Together", ["work-together"]]] }));
    const examples = book.parts.filter((p) => p.topic !== undefined).reduce((a, p) => a + p.count, 0);
    expect(book.spec.questions).toBe(2 * examples);
  });
});
