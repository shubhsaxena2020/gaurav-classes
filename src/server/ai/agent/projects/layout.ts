import { choice, computed, type Book, type Item, type Level } from "./author";
import type { Figure } from "./figures";

export type Block =
  | { t: "topic"; n: string; text: string }
  | { t: "head"; text: string }
  | { t: "p"; text: string }
  | { t: "list"; items: string[]; mark: "bullet" | "num" }
  | { t: "box"; tone: "rule" | "fast" | "trap" | "idea"; label: string; lines: string[] }
  | { t: "example"; label: string; level: Level; question: string; options: string[]; steps: string[]; answer: string }
  | { t: "figure"; figure: Figure; caption?: string }
  | { t: "level"; level: Level; label: string }
  | { t: "mcq"; n: number; question: string; options: string[] }
  | { t: "grid"; entries: [number, string][] }
  | { t: "solution"; n: number; answer: string; text: string };
export type Group = { cols: 1 | 2; blocks: Block[] };
export type Section = {
  kind: "cover" | "title" | "imprint" | "contents" | "opener" | "body" | "key" | "summary" | "sources" | "back";
  title: string;
  groups?: Group[];
  chapter?: number;
  /** opener only */
  learn?: string[];
  keys?: string[];
  topics?: string[];
};
export type Edition = {
  sections: Section[];
  solutions: Section[];
  summary: Section | null;
  checked: number;
  arithmetic: number;
};

const ENGLISH = {
  contents: "Contents",
  chapter: "Chapter",
  learn: "By the end of this chapter you can",
  topics: "In this chapter",
  inside: "In this book",
  keys: "Keep in mind",
  rule: "The rule",
  fast: "Shortcut",
  fails: "Where it fails: ",
  trap: "Watch out",
  fix: "Instead: ",
  example: "Solved example",
  answer: "Answer",
  practice: "Practice",
  levels: ["Warm up", "Exam level", "Challenge"],
  key: "Answers and solutions",
  quick: "Quick answer key",
  detail: "Worked solutions",
  summary: "All the rules at a glance",
  sources: "Sources",
  how: "How to use this book",
  steps: [
    "Read the idea and the rule first, then look at the diagram.",
    "Cover each solved example and try it yourself before reading the steps.",
    "Do the warm up, then the exam level, and keep the challenge for last.",
    "Check the quick key, then read the worked solution for every mistake.",
    "Revise from the rule summary at the back.",
  ],
  mockSteps: [
    "Keep a rough sheet and a clock beside you.",
    "Attempt every section without looking at the solutions.",
    "Mark one option for each question.",
    "Check the separate solutions and note the topics to revise.",
  ],
  honest: "Made with AI help and answers checked twice by computer. If you find a mistake, please tell us.",
};
const HINDI: typeof ENGLISH = {
  contents: "विषय सूची",
  chapter: "अध्याय",
  learn: "इस अध्याय के बाद आप कर सकेंगे",
  topics: "इस अध्याय में",
  inside: "इस पुस्तक में",
  keys: "ध्यान रखें",
  rule: "नियम",
  fast: "झटपट तरीका",
  fails: "कब काम नहीं करता: ",
  trap: "सावधान",
  fix: "सही तरीका: ",
  example: "हल किया उदाहरण",
  answer: "उत्तर",
  practice: "अभ्यास",
  levels: ["शुरुआत", "परीक्षा स्तर", "चुनौती"],
  key: "उत्तर और हल",
  quick: "उत्तर तालिका",
  detail: "विस्तृत हल",
  summary: "सारे नियम एक नज़र में",
  sources: "स्रोत",
  how: "इस पुस्तक का उपयोग कैसे करें",
  steps: [
    "पहले विचार और नियम पढ़ें, फिर चित्र देखें।",
    "हर हल किए उदाहरण को ढककर पहले खुद हल करें।",
    "पहले शुरुआत, फिर परीक्षा स्तर और अंत में चुनौती वाले सवाल करें।",
    "उत्तर तालिका से मिलाएँ और हर गलती का विस्तृत हल पढ़ें।",
    "दोहराने के लिए अंत में दिया नियमों का सार पढ़ें।",
  ],
  mockSteps: [
    "पास में रफ़ कागज़ और घड़ी रखें।",
    "हल देखे बिना हर भाग करें।",
    "हर प्रश्न में एक ही विकल्प चुनें।",
    "अलग दी गई हल पुस्तिका से जाँचें और दोहराने वाले विषय लिखें।",
  ],
  honest: "एआई की सहायता से तैयार; उत्तर कंप्यूटर से दो बार जाँचे गए हैं। कोई गलती दिखे तो हमें बताएँ।",
};
export const words = (hindi: boolean) => (hindi ? HINDI : ENGLISH);
const LETTERS = "ABCD";
export const letter = (q: Item) => LETTERS[q.answer!];

/** A rule said again in the summary is printed once. */
const once = (lines: string[]) => [...new Map(lines.map((l) => [l.replace(/[\s.।]+/g, "").toLowerCase(), l])).values()];

export function compose(book: Book): Edition {
  const { spec, plan, parts } = book;
  const w = words(spec.hindi),
    mock = spec.kind === "mock";
  const all = parts.flatMap((p) => p.accepted);
  if (
    parts.some((p) => p.state !== "done" || p.accepted.length !== p.count) ||
    all.some((q) => !choice(q) || !q.explanation || (q.calc && !computed(q))) ||
    new Set(all.map((q) => q.body)).size !== all.length
  )
    throw Error("Incomplete or repeated questions");
  if (parts.filter((p) => p.topic === undefined).reduce((a, p) => a + p.count, 0) !== spec.questions)
    throw Error("Wrong answer count");
  const sections: Section[] = [
    { kind: "cover", title: plan.title },
    { kind: "title", title: plan.title },
    { kind: "imprint", title: w.how },
    { kind: "contents", title: w.contents },
  ];
  const answers: { n: number; q: Item; chapter: number }[] = [];
  // A mock is one paper: its sections follow each other instead of each starting a page.
  const paper: Block[] = [];
  const rules: Block[] = [];
  let example = 0;
  for (const [index, chapter] of plan.chapters.entries()) {
    const mine = parts.filter((p) => p.chapter === index);
    const lessons = mine.filter((p) => p.topic !== undefined);
    const practice = mine.filter((p) => p.topic === undefined).flatMap((p) => p.accepted);
    if (!mock && lessons.some((p) => !p.lesson)) throw Error("Missing lesson");
    if (!mock)
      sections.push({
        kind: "opener",
        title: chapter.title,
        chapter: index,
        learn: lessons.map((p) => p.lesson!.learn),
        topics: lessons.map((p) => chapter.topics[p.topic!]),
        keys: [...new Set(lessons.flatMap((p) => p.lesson!.summary))].slice(0, 5),
      });
    const groups: Group[] = [];
    for (const p of lessons) {
      const l = p.lesson!,
        topic = chapter.topics[p.topic!],
        n = index + 1 + "." + (p.topic! + 1);
      const blocks: Block[] = [{ t: "topic", n, text: topic }];
      for (const paragraph of l.idea.split(/\n+/).filter(Boolean)) blocks.push({ t: "p", text: paragraph });
      if (l.figure) blocks.push({ t: "figure", figure: l.figure });
      blocks.push({ t: "box", tone: "rule", label: w.rule, lines: l.rule });
      for (const q of [...p.accepted].sort((a, b) => a.level - b.level)) {
        blocks.push({
          t: "example",
          label: w.example + " " + ++example,
          level: q.level,
          question: q.body,
          options: q.options,
          steps: q.steps ?? [q.explanation],
          answer: w.answer + ": (" + letter(q) + ") " + choice(q),
        });
        if (q.figure) blocks.push({ t: "figure", figure: q.figure });
      }
      if (l.shortcut)
        blocks.push({ t: "box", tone: "fast", label: w.fast, lines: [l.shortcut.how, w.fails + l.shortcut.fails] });
      blocks.push({ t: "box", tone: "trap", label: w.trap, lines: l.traps.map((t) => t.trap + "\n" + w.fix + t.fix) });
      groups.push({ cols: 1, blocks });
      rules.push({ t: "box", tone: "idea", label: n + "  " + topic, lines: once([...l.rule, ...l.summary]) });
    }
    if (practice.length) {
      const blocks: Block[] = [];
      // The heading spans the page; only the questions run in columns.
      if (!mock) groups.push({ cols: 1, blocks: [{ t: "head", text: w.practice + ": " + chapter.title }] });
      let level = 0;
      for (const q of mock ? practice : [...practice].sort((a, b) => a.level - b.level)) {
        const n = answers.push({ n: answers.length + 1, q, chapter: index });
        if (!mock && q.level !== level) blocks.push({ t: "level", level: q.level, label: w.levels[(level = q.level) - 1] });
        blocks.push({ t: "mcq", n, question: q.body, options: q.options });
      }
      groups.push({ cols: spec.design === "exam" ? 2 : 1, blocks });
    }
    if (mock) paper.push({ t: "head", text: chapter.title }, ...groups.flatMap((g) => g.blocks));
    else sections.push({ kind: "body", title: chapter.title, chapter: index, groups });
  }
  if (mock) sections.push({ kind: "body", title: plan.title, groups: [{ cols: spec.design === "exam" ? 2 : 1, blocks: paper }] });
  if (book.sources?.length) {
    const blocks: Block[] = plan.chapters.map((c, i) => {
      const source = book.sources![i % book.sources!.length];
      return { t: "p", text: c.title + " · " + source.date + "\n" + source.title + "\n" + source.url };
    });
    sections.push({ kind: "sources", title: w.sources, groups: [{ cols: 1, blocks }] });
  }
  const solutions: Section[] = [];
  if (answers.length) {
    const blocks: Block[] = [{ t: "grid", entries: answers.map((a) => [a.n, letter(a.q)]) }, { t: "head", text: w.detail }];
    const detail: Block[] = answers.map((a) => ({
      t: "solution",
      n: a.n,
      answer: "(" + letter(a.q) + ") " + choice(a.q),
      text: a.q.explanation,
    }));
    const key: Section = {
      kind: "key",
      title: mock ? w.quick : w.key,
      groups: [
        { cols: 1, blocks },
        { cols: 2, blocks: detail },
      ],
    };
    (mock ? solutions : sections).push(key);
  }
  const summary: Section | null = rules.length
    ? { kind: "summary", title: w.summary, groups: [{ cols: 2, blocks: rules }] }
    : null;
  if (summary) sections.push(summary);
  sections.push({ kind: "back", title: plan.title });
  return {
    sections: sections.filter(
      (s) =>
        !(spec.kind === "notes" && ["cover", "title", "imprint", "contents", "back"].includes(s.kind)) &&
        !(mock && ["title", "contents"].includes(s.kind)),
    ),
    solutions,
    summary,
    checked: all.length,
    arithmetic: all.filter(computed).length,
  };
}

/** What the teacher gets and the student never sees: what was checked, what was changed, what to look at. */
export function checkingReport(book: Book): Section[] {
  const { plan, parts } = book;
  const all = parts.flatMap((p) => p.accepted);
  const byCode = all.filter(computed).length;
  const look: string[] = [];
  let n = 0,
    example = 0;
  for (const [index] of plan.chapters.entries()) {
    for (const p of parts.filter((p) => p.chapter === index && p.topic !== undefined))
      for (const q of [...p.accepted].sort((a, b) => a.level - b.level)) {
        example++;
        if (!computed(q)) look.push("Solved example " + example + ": " + q.body.slice(0, 80));
      }
    const practice = parts.filter((p) => p.chapter === index && p.topic === undefined).flatMap((p) => p.accepted);
    for (const q of book.spec.kind === "mock" ? practice : [...practice].sort((a, b) => a.level - b.level)) {
      n++;
      if (!computed(q)) look.push("Question " + n + ": " + q.body.slice(0, 80));
    }
  }
  const notes = parts.flatMap((p) => (p.notes ?? []).map((s) => plan.chapters[p.chapter].title + " – " + s));
  const level = (l: number) => all.filter((q) => q.level === l).length;
  const blocks: Block[] = [
    { t: "head", text: "What was checked" },
    {
      t: "list",
      mark: "bullet",
      items: [
        all.length + " questions and solved examples. Each was solved a second time by a separate AI call that saw no key or working.",
        byCode + " of them were also recomputed by the program. Without a program check: " + (all.length - byCode) + ".",
        "Levels after the second solving: " + level(1) + " warm up, " + level(2) + " exam level, " + level(3) + " challenge.",
        all.filter((q) => (q.solved ?? 1) >= 2).length + " needed two or more steps according to the second solver.",
        "Explanations, rules and shortcuts are AI writing. Only the arithmetic lines in worked steps were recomputed. No person has checked this book.",
      ],
    },
    { t: "head", text: "What was changed (" + notes.length + ")" },
    { t: "list", mark: "bullet", items: notes.length ? notes : ["No candidate was dropped."] },
    { t: "head", text: "Please look at these yourself (" + look.length + ", no program check)" },
    { t: "list", mark: "bullet", items: look.length ? look : ["Nothing is flagged."] },
  ];
  return [{ kind: "sources", title: "Checking report for the teacher", groups: [{ cols: 1, blocks }] }];
}
