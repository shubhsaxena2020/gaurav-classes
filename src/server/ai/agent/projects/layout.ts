import { choice, computed, type Book, type Item, type Level } from "./author";
import type { Figure } from "./figures";

export type Block =
  /** opens a chapter at the head of its first page */
  | { t: "chapter"; chapter: number; title: string; learn: string[] }
  /** text shared by the questions that follow it */
  | { t: "passage"; label: string; text: string }
  | { t: "topic"; n: string; text: string }
  | { t: "head"; text: string }
  | { t: "p"; text: string }
  | { t: "list"; items: string[]; mark: "bullet" | "num" }
  | { t: "box"; tone: "rule" | "fast" | "trap" | "idea"; label: string; lines: string[] }
  | { t: "example"; label: string; level: Level; question: string; options: string[]; steps: string[]; answer: string }
  | { t: "figure"; figure: Figure; caption?: string }
  | { t: "level"; level: Level; label: string }
  | { t: "mcq"; n: number; question: string; options: string[]; keep?: boolean }
  | { t: "grid"; entries: [number, string][] }
  | { t: "solution"; n: number; answer: string; text: string };
export type Group = { cols: 1 | 2; blocks: Block[] };
export type Section = {
  kind: "cover" | "title" | "contents" | "body" | "key" | "summary" | "sources" | "back";
  title: string;
  groups?: Group[];
  chapter?: number;
};
export type Edition = {
  sections: Section[];
  solutions: Section[];
  summary: Section | null;
  checked: number;
  arithmetic: number;
  /** questions the program built and proved */
  proved: number;
  honest: string;
};

const ENGLISH = {
  contents: "Contents",
  chapter: "Chapter",
  learn: "By the end of this chapter you can",
  passage: "Read this and answer the questions that follow",
  inside: "In this book",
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
  honest: (proved: number, all: number) =>
    (proved === all
      ? "All " + all + " questions were built, solved and checked by a program."
      : proved
        ? proved + " of " + all + " questions were built and proved by a program; the other " + (all - proved) + " were written with AI help and solved again by a second AI, not proved."
        : "Written with AI help. Answers were solved again by a second AI and sums were recalculated where possible; no program can prove them all.") +
    " If you find a mistake, please tell us.",
};
const HINDI: typeof ENGLISH = {
  contents: "विषय सूची",
  chapter: "अध्याय",
  learn: "इस अध्याय के बाद आप कर सकेंगे",
  passage: "इसे पढ़कर आगे के प्रश्नों के उत्तर दें",
  inside: "इस पुस्तक में",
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
  honest: (proved: number, all: number) =>
    (proved === all
      ? "सभी " + all + " प्रश्न एक कंप्यूटर प्रोग्राम ने बनाए, हल किए और जाँचे हैं।"
      : proved
        ? all + " में से " + proved + " प्रश्न प्रोग्राम ने बनाए और सिद्ध किए हैं; बाकी एआई की सहायता से लिखे गए और दूसरे एआई ने दोबारा हल किए, सिद्ध नहीं किए।"
        : "एआई की सहायता से तैयार; उत्तर दूसरे एआई से दोबारा हल कराए गए हैं, सभी सिद्ध नहीं किए जा सकते।") +
    " कोई गलती दिखे तो हमें बताएँ।",
};
export const words = (hindi: boolean) => (hindi ? HINDI : ENGLISH);
const LETTERS = "ABCD";
export const letter = (q: Item) => LETTERS[q.answer!];

/** A rule said again in the summary is printed once. */
const once = (lines: string[]) => [...new Map(lines.map((l) => [l.replace(/[\s.।]+/g, "").toLowerCase(), l])).values()];

function together(list: Item[]) {
  const order = new Map<string, number>();
  list.forEach((q, i) => q.passage && !order.has(q.passage) && order.set(q.passage, i));
  return list.map((q, i) => ({ q, i })).sort((a, b) => (order.get(a.q.passage ?? "") ?? a.i) - (order.get(b.q.passage ?? "") ?? b.i) || a.i - b.i).map((x) => x.q);
}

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
    { kind: "contents", title: w.contents },
  ];
  const answers: { n: number; q: Item; chapter: number }[] = [];
  // A mock is one paper: its sections follow each other instead of each starting a page.
  const paper: Block[] = mock ? [{ t: "list", mark: "num", items: w.mockSteps }] : [];
  const rules: Block[] = [];
  let example = 0;
  for (const [index, chapter] of plan.chapters.entries()) {
    const mine = parts.filter((p) => p.chapter === index);
    const lessons = mine.filter((p) => p.topic !== undefined);
    const practice = mine.filter((p) => p.topic === undefined).flatMap((p) => p.accepted);
    if (!mock && lessons.some((p) => !p.lesson)) throw Error("Missing lesson");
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
      if (p === lessons[0]) blocks.unshift({ t: "chapter", chapter: index, title: chapter.title, learn: lessons.map((x) => x.lesson!.learn) });
      groups.push({ cols: 1, blocks });
      rules.push({ t: "box", tone: "idea", label: n + "  " + topic, lines: once([...l.rule, ...l.summary]) });
    }
    if (practice.length) {
      const blocks: Block[] = [];
      // The heading spans the page; only the questions run in columns.
      if (!mock) groups.push({ cols: 1, blocks: [{ t: "head", text: w.practice + ": " + chapter.title }] });
      let level = 0;
      // Questions that share a text stand together under one copy of it.
      const list = mock ? together(practice) : together([...practice].sort((a, b) => a.level - b.level));
      for (const [i, q] of list.entries()) {
        const n = answers.push({ n: answers.length + 1, q, chapter: index });
        if (!mock && q.level !== level) blocks.push({ t: "level", level: q.level, label: w.levels[(level = q.level) - 1] });
        if (q.passage && list[i - 1]?.passage !== q.passage) blocks.push({ t: "passage", label: w.passage, text: q.passage });
        blocks.push({ t: "mcq", n, question: q.body, options: q.options, ...(q.passage && list[i + 1]?.passage === q.passage ? { keep: true } : {}) });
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
  const proved = all.filter((q) => q.proof === "code").length;
  return {
    sections: sections.filter(
      (s) =>
        !(spec.kind === "notes" && ["cover", "title", "contents", "back"].includes(s.kind)) &&
        !(mock && ["title", "contents"].includes(s.kind)),
    ),
    solutions,
    summary,
    checked: all.length,
    arithmetic: all.filter(computed).length,
    proved,
    honest: w.honest(proved, all.length),
  };
}

/** Why a question the model wrote must still be read by a person. */
const reason = (q: Item) =>
  computed(q)
    ? "the program only confirmed that the sum given equals the marked option; whether it is the right sum rests on two AI calls"
    : "words or facts no program can prove; it rests on two AI calls";

/** What the teacher gets and the student never sees: what was checked, what was changed, what to look at. */
export function checkingReport(book: Book): Section[] {
  const { plan, parts } = book;
  const all = parts.flatMap((p) => p.accepted);
  const proved = all.filter((q) => q.proof === "code").length;
  const look: string[] = [];
  let n = 0,
    example = 0;
  for (const [index] of plan.chapters.entries()) {
    for (const p of parts.filter((p) => p.chapter === index && p.topic !== undefined))
      for (const q of [...p.accepted].sort((a, b) => a.level - b.level)) {
        example++;
        if (q.proof !== "code") look.push("Solved example " + example + ": read this one yourself (" + reason(q) + "): " + q.body.slice(0, 80));
      }
    const practice = parts.filter((p) => p.chapter === index && p.topic === undefined).flatMap((p) => p.accepted);
    for (const q of together(book.spec.kind === "mock" ? practice : [...practice].sort((a, b) => a.level - b.level))) {
      n++;
      if (q.proof !== "code") look.push("Question " + n + ": read this one yourself (" + reason(q) + "): " + q.body.slice(0, 80));
    }
  }
  const lessons = parts.filter((p) => p.topic !== undefined);
  const ours = lessons.filter((p) => p.skills?.length).length;
  const notes = parts.flatMap((p) => (p.notes ?? []).map((s) => plan.chapters[p.chapter].title + " – " + s.replace(/[\u2500-\u25ff|]|\s+/g, " ").replace(/ {2,}/g, " ")));
  const level = (l: number) => all.filter((q) => q.level === l).length;
  const blocks: Block[] = [
    { t: "head", text: "What was checked" },
    {
      t: "list",
      mark: "bullet",
      items: [
        proved + " of " + all.length + " questions and solved examples were made by the program itself: it wrote the numbers or clues, worked out every possibility, and kept a question only when one answer was left.",
        all.length - proved + " were written by AI and solved again by a second AI call that saw no key. Each of those is listed below for you to read.",
        lessons.length
          ? ours + " of " + lessons.length + " lessons (rules, shortcuts, traps) come from the fixed reference list kept with the program; " + (lessons.length - ours) + " are AI writing."
          : "This paper has no lessons.",
        "Levels: " + level(1) + " warm up, " + level(2) + " exam level, " + level(3) + " challenge. For program questions the level is the number of linked steps; for AI questions it is what the second solver needed.",
        "No person has checked this book.",
      ],
    },
    { t: "head", text: "What was changed (" + notes.length + ")" },
    { t: "list", mark: "bullet", items: notes.length ? notes : ["No candidate was dropped."] },
    { t: "head", text: "Please look at these yourself (" + look.length + ")" },
    { t: "list", mark: "bullet", items: look.length ? look : ["Nothing is flagged."] },
  ];
  return [{ kind: "sources", title: "Checking report for the teacher", groups: [{ cols: 1, blocks }] }];
}
