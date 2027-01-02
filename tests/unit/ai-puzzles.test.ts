import PDFDocument from "pdfkit";
import { drawFigure } from "@/server/ai/agent/projects/figures";
import { describe, expect, it } from "vitest";
import { SKILLS, arrangements, derive, draw, judgeSyllogism, picture, random, relation, family, seatingPuzzle, walk, type Skill } from "@/server/ai/agent/projects/puzzles";

describe("puzzles the program writes", () => {
  it("draws a skill's types without repeating a question", () => {
    for (const skill of Object.keys(SKILLS) as Skill[]) {
      const bodies = new Set<string>();
      let drawn = 0;
      for (let index = 0; index < SKILLS[skill].makers.length; index++)
        for (let seed = 0; seed < 3; seed++, drawn++) draw(skill, index, seed * 31 + index, false, bodies);
      expect([...bodies].filter((b) => !/^(word|shape):/.test(b))).toHaveLength(drawn);
    }
  }, 120_000);

  it("leaves one seating only, and no single clue gives the answer", () => {
    let made = 0;
    for (let seed = 0; seed < 60; seed++) {
      const table = { circle: seed % 2 === 0, outward: seed % 4 === 0, size: 6 };
      const p = seatingPuzzle(random(seed), table, 3);
      if (!p) continue;
      made++;
      expect(arrangements(table, p.clues)).toHaveLength(1);
      for (const c of p.clues) expect(arrangements(table, [c]).length).toBeGreaterThan(1);
    }
    expect(made).toBeGreaterThan(10);
  });

  it("does not ask the same question again under another name", () => {
    const index = SKILLS.direction.makers.findIndex((_, i) => draw("direction", i, 1, false, new Set()).body.includes("shadow"));
    for (let seed = 0; seed < 20; seed++) {
      const bodies = new Set<string>();
      const shapes = [0, 1, 2].map((n) => draw("direction", index, seed * 97 + n, false, bodies).body.replace(/\b(Aarav|Kabir|Rohan|Imran|Vikram|Manish|Deepak|Sameer|Harpreet|Joseph|Meera|Neha|Farida|Lakshmi|Pooja|Anjali|Kavya|Simran|Ritu|Sana)\b/g, "#"));
      expect(new Set(shapes).size).toBe(shapes.length);
    }
  });

  it("writes only letters the book's font can print", () => {
    const doc = new PDFDocument() as unknown as { font(path: string): void; _font: { font: { hasGlyphForCodePoint(c: number): boolean } } };
    doc.font("src/server/ai/agent/documents/Hind-Regular.ttf");
    const missing = new Set<string>();
    for (const skill of Object.keys(SKILLS) as Skill[])
      for (let index = 0; index < SKILLS[skill].makers.length; index++)
        for (const hindi of [false, true]) {
          const p = draw(skill, index, index + 7, hindi, new Set());
          // The arrow is drawn by the page itself.
          for (const c of [p.body, ...p.options, ...p.steps].join(""))
            if (c !== "\u2192" && c !== "\n" && !doc._font.font.hasGlyphForCodePoint(c.codePointAt(0)!)) missing.add(skill + "/" + index + " " + c);
        }
    expect([...missing]).toEqual([]);
  }, 120_000);

  it("knows the conventions it prints", () => {
    // Odd days and leap years against the calendar of the language.
    const days = (y: number) => (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 86_400_000;
    expect([2025, 2028, 2100, 2400].map((y) => days(y) % 7)).toEqual([1, 2, 1, 2]);
    // The clock hands minute by minute: at 3:20 they are 20 degrees apart.
    expect(Math.abs((3 * 60 + 20) * 0.5 - 20 * 6)).toBe(20);
    expect("ABCDEFGHIJKLMNOPQRSTUVWXYZ"[27 - 3 - 1]).toBe("X");
    expect((72 * 5) / 18).toBe(20);
    // Facing the centre, right is anticlockwise: with seats clockwise, person 1 right of person 0 sits on the last seat.
    const table = { circle: true, outward: false, size: 4 };
    for (const s of arrangements(table, [{ kind: "right", a: 1, b: 0, gap: 1 }])) expect(s.indexOf(1)).toBe(3);
    for (const s of arrangements({ ...table, outward: true }, [{ kind: "right", a: 1, b: 0, gap: 1 }])) expect(s.indexOf(1)).toBe(1);
    // North, 3; right (east), 4: five metres away to the north-east.
    expect(walk(0, [{ turn: 0, length: 3 }, { turn: 1, length: 4 }])).toMatchObject({ x: 4, y: 3, heading: 1 });
    expect(judgeSyllogism(3, [{ q: "all", a: 0, b: 1 }, { q: "all", a: 1, b: 2 }], { q: "all", a: 0, b: 2 }, { q: "some", a: 2, b: 0 })).toBe("both");
    expect(judgeSyllogism(3, [{ q: "some", a: 0, b: 1 }, { q: "some", a: 1, b: 2 }], { q: "some", a: 0, b: 2 }, { q: "no", a: 0, b: 2 })).toBe("either");
    // All pens are cups does not make all cups pens: a picture keeps the first and breaks the second.
    const all = { q: "all", a: 0, b: 1 } as const,
      back = { q: "all", a: 1, b: 0 } as const;
    expect(picture(2, [all], [back])).not.toBeNull();
    expect(picture(2, [all], [{ q: "some", a: 1, b: 0 }])).toBeNull();
    // Every reason the rules give is true in every picture.
    for (const f of derive([all, { q: "no", a: 1, b: 2 }]).values()) expect(picture(3, [all, { q: "no", a: 1, b: 2 }], [f])).toBeNull();
    const p = family(random(7));
    // 0 and 1 are the grandparents, 2 their son, 3 their daughter, 7 the son's son.
    expect(relation(p, 0, 7)).toBe("Grandfather");
    expect(relation(p, 3, 7)).toBe("Aunt");
    expect(relation(p, 7, 2)).toBe("Son");
  });
});

it("keeps the word Start off the first legs of a walk", () => {
  const words: { s: string; x: number; y: number; w: number }[] = [];
  const ink = {
    width: (s: string, p: number) => s.length * p * 0.5,
    text: (s: string, x: number, y: number, p: number) => words.push({ s, x, y, w: s.length * p * 0.5 }),
    arrow: () => {},
    circle: () => {},
    line: () => {},
  };
  const walk = [[0, 0], [0, -2], [-9, -2], [-9, -20], [15, -20]];
  drawFigure(ink as never, { type: "path", walks: [walk], legs: true, caption: "" }, 0, 0, 300, { ink: "", accent: "", tint: "", soft: "" });
  const start = words.find((w) => w.s === "Start")!;
  for (const other of words.filter((w) => w !== start))
    expect(other.x + other.w <= start.x || other.x >= start.x + start.w || Math.abs(other.y - start.y) >= 8, other.s).toBe(true);
});
