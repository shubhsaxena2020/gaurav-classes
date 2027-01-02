import { mkdirSync, writeFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import { plan, specification, types } from "@/server/ai/agent/projects/author";
import { KINDS, levelOf } from "@/server/ai/agent/projects/kinds";
import { checkingReport, compose } from "@/server/ai/agent/projects/layout";
import { publish } from "@/server/ai/agent/projects/publish";
import { SKILLS, draw, type Puzzle, type Skill } from "@/server/ai/agent/projects/puzzles";
import { extractPdfText } from "@/server/ai/testgen/extract";

const all = (Object.keys(SKILLS) as Skill[]).flatMap((skill) => KINDS[skill].map((_, index) => ({ skill, index })));
const many = (skill: Skill, index: number, n = 12) => Array.from({ length: n }, (_, seed) => draw(skill, index, seed * 131 + 7, false, new Set()));

describe("types of question", () => {
  it("names a rule and a level for every maker", () => {
    for (const skill of Object.keys(SKILLS) as Skill[]) expect([skill, KINDS[skill].length]).toEqual([skill, SKILLS[skill].makers.length]);
  });

  it("draws every type: four options, the level its steps give, and named mistakes above warm up", () => {
    const weak: string[] = [];
    for (const { skill, index } of all) {
      for (const q of many(skill, index)) {
        expect(new Set(q.options).size).toBe(4);
        expect(q.answer).toBeGreaterThanOrEqual(0);
        expect(q.level).toBe(levelOf(KINDS[skill][index]));
        expect(q.body + q.options.join() + q.steps.join()).not.toMatch(/NaN|undefined|Infinity/);
        // A line that opens with "=" is a sum broken from its left side.
        expect(q.steps.filter((s) => s.startsWith("="))).toEqual([]);
        if (q.level > 1 && q.traps < 2) weak.push(skill + "/" + index);
      }
    }
    expect([...new Set(weak)]).toEqual([]);
  }, 300_000);
});

/** The answer read again from the words of the question, by other arithmetic than the maker's. */
const right = (q: Puzzle) => q.options[q.answer];
const numbers = (s: string) => (s.match(/\d+/g) ?? []).map(Number);
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dates = (s: string) => [...s.matchAll(/(\d+) ([A-Z][a-z]+) (\d{4})/g)].map((m) => Date.UTC(Number(m[3]), MONTHS.indexOf(m[2]), Number(m[1])));

describe("the new skills, answered a second way", () => {
  it("ranks", () => {
    for (const q of many("ranking", 0)) {
      const [a, b] = numbers(q.body);
      expect(Number(right(q))).toBe(a - 1 + (b - 1) + 1);
    }
    for (const q of many("ranking", 1)) {
      const [n, k] = numbers(q.body);
      expect(parseInt(right(q))).toBe(Array.from({ length: n }, (_, i) => n - i)[k - 1]);
    }
    for (const q of many("ranking", 2)) {
      const [n, a, b] = numbers(q.body);
      const row = Array.from({ length: n }, (_, i) => i + 1);
      expect(Number(right(q))).toBe(row.filter((p) => p > a && p < row[n - b]).length);
    }
    for (const q of many("ranking", 3)) {
      const [a, b, c] = numbers(q.body);
      // The first stands at a, the second at total - b + 1, which is where the first goes: c.
      const total = c + b - 1;
      expect(parseInt(right(q))).toBe(total - a + 1);
    }
    for (const q of many("ranking", 4)) {
      const friends = q.body.slice(0, q.body.indexOf(" are five")).split(/, | and /);
      const over = [...q.body.matchAll(/(\w+) is (taller|shorter) than (\w+)\./g)].map((m) => (m[2] === "taller" ? [m[1], m[3]] : [m[3], m[1]]));
      const above = (x: string): number => over.filter(([, low]) => low === x).reduce((n, [high]) => n + 1 + above(high), 0);
      const want = ["second", "third", "fourth"].indexOf(q.body.match(/the (\w+) tallest/)![1]) + 1;
      expect(friends.filter((f) => above(f) === want)).toEqual([right(q)]);
    }
  });

  it("reads the calendar", () => {
    for (const q of many("calendar", 0)) {
      const [n] = numbers(q.body);
      let at = DAYS.indexOf(q.body.match(/today is (\w+)/)![1]);
      for (let i = 0; i < n; i++) at = (at + 1) % 7;
      expect(right(q)).toBe(DAYS[at]);
    }
    for (const index of [1, 2])
      for (const q of many("calendar", index)) {
        const [from, to] = dates(q.body);
        expect(q.body).toContain(DAYS[new Date(from).getUTCDay()]);
        expect(right(q)).toBe(DAYS[new Date(to).getUTCDay()]);
      }
    for (const q of many("calendar", 3)) {
      const [, extra, given] = q.body.match(/^(\d+) days after the day (?:after tomorrow|before yesterday) will be (\w+)/)!;
      const by = q.body.includes("after tomorrow") ? 2 : -2;
      const today = (DAYS.indexOf(given) - by - Number(extra) + 70) % 7;
      expect(right(q)).toBe(DAYS[(today + (q.body.includes("yesterday?") ? 6 : 1)) % 7]);
    }
    for (const q of many("calendar", 4)) {
      const [y] = numbers(q.body);
      const page = (v: number) => Array.from({ length: 12 }, (_, m) => [new Date(Date.UTC(v, m, 1)).getUTCDay(), new Date(Date.UTC(v, m + 1, 0)).getUTCDate()]).join();
      expect(q.options.filter((o) => page(Number(o)) === page(y))).toEqual([right(q)]);
    }
  });

  it("reads the clock", () => {
    const hands = (minutes: number) => {
      const gap = Math.abs(((minutes % 720) * 0.5 - (minutes % 60) * 6 + 720) % 360);
      return Math.min(gap, 360 - gap);
    };
    const value = (s: string) => {
      const m = s.match(/^(\d+)(?: (\d+)\/(\d+))?/)!;
      return Number(m[1]) + (m[2] ? Number(m[2]) / Number(m[3]) : 0);
    };
    for (const q of many("clocks", 0)) {
      const [h, m] = numbers(q.body);
      expect(value(right(q).replace("°", ""))).toBeCloseTo(hands(h * 60 + m), 6);
    }
    for (const q of many("clocks", 1)) {
      const [h] = numbers(q.body);
      expect(hands(h * 60 + value(right(q)))).toBeCloseTo(0, 6);
    }
    for (const q of many("clocks", 2)) {
      const [h, m] = numbers(q.body);
      const [rh, rm] = numbers(right(q));
      expect((rh * 60 + rm + h * 60 + m) % 720).toBe(0);
    }
    for (const q of many("clocks", 3)) {
      const [start, , gain, end] = numbers(q.body);
      const passed = (end - start + 24) % 12 || 12;
      const [h, m] = numbers(right(q));
      expect((h * 60 + m) % 720).toBe((end * 60 + passed * gain) % 720);
    }
    for (const q of many("clocks", 4)) {
      const [h] = numbers(q.body);
      const at = value(right(q));
      expect(hands(h * 60 + at)).toBeCloseTo(90, 6);
      for (let t = 0; t < at - 0.5; t += 0.25) expect(Math.abs(hands(h * 60 + t) - 90)).toBeGreaterThan(0.5);
    }
  });

  it("draws a syllogism whose pictures keep its statements", () => {
    const read = (names: string[], s: string) => {
      const none = s.match(/^No (\w+) is an? (\w+)/);
      if (none) return { q: "no", a: names.findIndex((n) => n.startsWith(none[1])), b: names.findIndex((n) => n.startsWith(none[2])) };
      const [, q, a, not, b] = s.match(/^(All|Some) (\w+) are (not )?(\w+)/)!;
      return { q: q === "Some" && not ? "not" : q.toLowerCase(), a: names.indexOf(a), b: names.indexOf(b) };
    };
    const holds = (cols: number[], s: { q: string; a: number; b: number }) => {
      const a = cols.filter((c) => (c >> s.a) & 1);
      const both = a.filter((c) => (c >> s.b) & 1);
      return s.q === "all" ? a.length === both.length : s.q === "some" ? both.length > 0 : s.q === "no" ? both.length === 0 : a.length > both.length;
    };
    let pictures = 0;
    for (const index of [1, 2, 3, 4, 6])
      for (const q of many("syllogism", index)) {
        const given = q.body.slice(q.body.indexOf(":") + 2).split(/ Conclusions: | Which /)[0];
        for (const figure of q.figures ?? []) {
          if (figure.type !== "sets") continue;
          pictures++;
          for (const s of given.split(/(?<=\.) /)) expect([s, holds(figure.cols, read(figure.names, s))]).toEqual([s, true]);
          // Every group has a member, and each is drawn as one loop.
          figure.names.forEach((_, g) => {
            const run = figure.cols.map((c) => (c >> g) & 1).join("");
            expect(run).toMatch(/^0*1+0*$/);
          });
        }
      }
    expect(pictures).toBeGreaterThan(20);
  });
});

const outline = (chapters: { title: string; skills: string[] }[], motif = "numbers") => async () =>
  JSON.stringify({
    title: "SSC CGL Practice Test",
    subtitle: "For entrance practice",
    blurb: "Short lessons, solved examples and practice with full solutions.",
    motif,
    style: "plain",
    chapters: chapters.map((c) => ({ title: c.title, topics: c.skills.slice(0, 4), skills: c.skills })),
  });

describe("a book asks only what it teaches", () => {
  it("teaches every skill a chapter names, works an example of every type it asks and asks exactly the number ordered, each time in other words", async () => {
    const spec = specification.parse({ kind: "book", brief: "Work and reasoning", chapters: 2, questions: 60, pages: 20, level: "competitive" });
    const book = await plan(spec, outline([
      { title: "Changing teams and pipes", skills: ["work-leave", "work-pipes"] },
      { title: "Logic", skills: ["syllogism", "ranking", "calendar", "clocks"] },
    ]));
    for (const chapter of [0, 1]) {
      const mine = book.parts.filter((p) => p.chapter === chapter);
      const type = (k: string) => k.split("/").slice(0, 2).join("/");
      const solved = mine.filter((p) => p.topic !== undefined).flatMap((p) => p.accepted.map((q) => q.kind!));
      const asked = mine.filter((p) => p.topic === undefined).flatMap((p) => p.accepted.map((q) => q.kind!));
      const taught = solved.map(type);
      expect(asked.filter((k) => !taught.includes(type(k)))).toEqual([]);
      expect(new Set(taught).size).toBe(taught.length);
      expect(asked).toHaveLength(30);
      // No practice question is asked the way its solved example was before every other way has been used.
      const first = asked.filter((k, i) => asked.findIndex((x) => type(x) === type(k)) === i);
      expect(first.filter((k) => solved.includes(k))).toEqual([]);
      for (const skill of book.plan.chapters[chapter].topics.length ? new Set(asked.map((k) => k.split("/")[0])) : [])
        expect(taught.some((k) => k.startsWith(skill + "/"))).toBe(true);
    }
    // The chapter is named for the lessons in it.
    expect(book.plan.chapters[0].title).toBe("Changing Teams and Pipes");
    expect(book.spec.questions).toBe(60);
    compose(book);
    const broken = structuredClone(book);
    broken.parts.find((p) => p.topic !== undefined)!.accepted.forEach((q) => (q.kind = "interest/0/0"));
    expect(() => compose(broken)).toThrow(/does not teach/);
  });
});

const text = (file: Buffer, entry: RegExp) =>
  Object.entries(unzipSync(file))
    .filter(([name]) => entry.test(name))
    .map(([, bytes]) => strFromU8(bytes).replace(/<[^>]+>/g, " "))
    .join(" ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("a paper", () => {
  it("is named for what it is, and no form of it carries an answer", async () => {
    const spec = specification.parse({ kind: "mock", brief: "SSC CGL mock test", chapters: 2, questions: 30, pages: 8, level: "competitive" });
    const draft = await plan(spec, outline([
      { title: "Reasoning", skills: ["direction", "syllogism", "coding", "series", "blood", "ranking", "clocks"] },
      { title: "Maths", skills: ["work-together", "percent-change", "profit", "ratio-share", "average-change"] },
    ], "test"));
    expect(draft.plan.title).toBe("Reasoning and Maths practice paper");
    expect(draft.plan.subtitle).toMatch(/Not an official paper/);
    const result = await publish(draft, "Sample Classes");
    const qs = result.book.parts.flatMap((p) => p.accepted);
    expect(qs).toHaveLength(30);
    expect(qs.every((q) => q.level > 1)).toBe(true);
    expect(new Set(qs.map((q) => q.kind)).size).toBe(30);
    const pdf = async (name: string) => (await extractPdfText(result.files[name])).pages.join(" ").replace(/\s+/g, " ");
    const paper = {
      "book.pdf": await pdf("book.pdf"),
      "print.pdf": await pdf("print.pdf"),
      "book.docx": text(result.files["book.docx"], /word\/(document|header\d|footer\d)\.xml/),
      "book.epub": text(result.files["book.epub"], /xhtml$/),
    };
    for (const [name, words] of Object.entries(paper)) {
      expect([name, words.match(/Worked solutions|Quick answer|Answers and solutions|Answer:/)?.[0]]).toEqual([name, undefined]);
      for (const q of qs.slice(0, 30)) {
        // The last line of the working, which the question itself does not print.
        const line = q.explanation.split("\n").at(-1)!;
        if (line.length > 25 && !line.includes("/")) expect(words).not.toContain(line);
      }
      expect(words).toContain("Instructions");
      expect(words).toMatch(/Maximum marks: 60/);
      expect(words).toMatch(/Roll number/);
    }
    for (const name of ["solutions.pdf", "solutions.docx", "solutions.epub"]) expect(Object.keys(result.files)).toContain(name);
    expect(text(result.files["solutions.docx"], /word\/document\.xml/)).toContain("Worked solutions");
    expect(text(result.files["solutions.epub"], /xhtml$/)).toContain("Worked solutions");

    // Word looks like the book: its own fonts, a cover, a running head, page numbers, real tables.
    const parts = Object.keys(unzipSync(result.files["book.docx"]));
    expect(parts.filter((p) => p.startsWith("word/fonts/")).length).toBeGreaterThan(0);
    expect(parts.some((p) => /word\/header\d\.xml/.test(p))).toBe(true);
    const footer = parts.find((p) => /word\/footer\d\.xml/.test(p))!;
    expect(strFromU8(unzipSync(result.files["book.docx"])[footer])).toContain("PAGE");
    // Options and numbers stand on tab stops, not a single space apart.
    expect(strFromU8(unzipSync(result.files["book.docx"])["word/document.xml"])).toContain("<w:tab/>");
    expect(strFromU8(unzipSync(result.files["solutions.docx"])["word/document.xml"])).toContain("<w:tbl>");

    const report = JSON.stringify(checkingReport(result.book, result));
    expect(report).not.toMatch(/listed below|No candidate was dropped|Nothing is flagged/);
    const out = process.env.R4_OUT;
    if (out) {
      mkdirSync(out, { recursive: true });
      for (const [name, bytes] of Object.entries(result.files)) writeFileSync(out + "/" + name, bytes);
    }
  }, 600_000);

  it("offers only types that need more than one step", () => {
    expect(types(["percent-change", "direction", "ranking"], true).every((t) => t.level > 1)).toBe(true);
  });
});
