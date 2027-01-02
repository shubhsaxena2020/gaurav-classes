import { choice, computed, type Book, type Item, type Level } from "./author";
import type { Figure } from "./figures";
import { KINDS } from "./kinds";
import type { Skill } from "./puzzles";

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
  | { t: "example"; label: string; level: Level; rule?: string; question: string; options: string[]; steps: string[]; figures?: Figure[]; data?: Figure; answer: string }
  | { t: "figure"; figure: Figure; caption?: string }
  | { t: "level"; level: Level; label: string }
  | { t: "mcq"; n: number; question: string; options: string[]; data?: Figure; keep?: boolean; space?: number }
  | { t: "grid"; entries: [number, string][] }
  | { t: "solution"; n: number; answer: string; text: string; figures?: Figure[] };
/** `split`: where the second block of a side-by-side pair begins. */
export type Group = { cols: 1 | 2; blocks: Block[]; split?: number };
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
  care: "Keep in mind: ",
  ruleOf: "Rule: ",
  instructions: "Instructions",
  paper: (n: number) => "Time: " + Math.ceil(n / 5) * 5 + " minutes · Maximum marks: " + n * 2 + " · 2 marks for each correct answer, 0.50 taken off for each wrong one (set for this paper, not taken from any examination).",
  candidate: "Name: ______________________    Roll number: ____________    Marks: ________",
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
      ? all === 1
        ? "The question was written by a computer program, which worked out the answer itself. No person has checked it."
        : "All " + all + " questions were written by a computer program, which worked out each answer itself. No person has checked them."
      : proved
        ? proved + " of " + all + (proved === 1 ? " questions was" : " questions were") + " written and answered by a program; the other " + (all - proved === 1 ? "one was" : all - proved + " were") + " written with AI help and solved again by a second AI, not proved."
        : "Written with AI help. Answers were solved again by a second AI and sums were recalculated where possible; no program can prove them all.") +
    " If you find a mistake, please tell us.",
};
const HINDI: typeof ENGLISH = {
  contents: "विषय-सूची",
  chapter: "अध्याय",
  learn: "इस अध्याय के बाद आप कर सकेंगे",
  passage: "इसे पढ़कर आगे के प्रश्नों के उत्तर दें",
  inside: "इस पुस्तक में",
  rule: "नियम",
  fast: "झटपट तरीका",
  fails: "कब काम नहीं करता: ",
  care: "ध्यान रखें: ",
  ruleOf: "नियम: ",
  instructions: "निर्देश",
  paper: (n: number) => "समय: " + Math.ceil(n / 5) * 5 + " मिनट · अधिकतम अंक: " + n * 2 + " · हर सही उत्तर के 2 अंक, हर गलत उत्तर पर 0.50 अंक कटेंगे (इस प्रश्न-पत्र के लिए तय, किसी परीक्षा से नहीं लिए गए)।",
  candidate: "नाम: ______________________    अनुक्रमांक: ____________    अंक: ________",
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
    "दोहराने के लिए अंत में दिए गए नियमों का सार पढ़ें।",
  ],
  mockSteps: [
    "पास में रफ़ कागज़ और घड़ी रखें।",
    "हल देखे बिना हर भाग करें।",
    "हर प्रश्न में एक ही विकल्प चुनें।",
    "अलग दी गई हल पुस्तिका से जाँचें और दोहराने वाले विषय लिखें।",
  ],
  honest: (proved: number, all: number) =>
    (proved === all && all === 1
      ? "यह प्रश्न एक कंप्यूटर प्रोग्राम ने लिखा है और उत्तर खुद निकाला है। किसी व्यक्ति ने इसे नहीं जाँचा है।"
      : proved === all
      ? "सभी " + all + " प्रश्न एक कंप्यूटर प्रोग्राम ने लिखे हैं और हर उत्तर खुद निकाला है। किसी व्यक्ति ने इन्हें नहीं जाँचा है।"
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
    new Set(all.map((q) => q.body + JSON.stringify(q.data ?? ""))).size !== all.length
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
  const paper: Block[] = mock
    ? [
        { t: "head", text: w.instructions },
        { t: "list", mark: "num", items: w.mockSteps },
        { t: "p", text: w.paper(spec.questions) },
        { t: "p", text: w.candidate },
      ]
    : [];
  const rules: Block[] = [];
  let example = 0;
  for (const [index, chapter] of plan.chapters.entries()) {
    const mine = parts.filter((p) => p.chapter === index);
    const lessons = mine.filter((p) => p.topic !== undefined);
    const practice = mine.filter((p) => p.topic === undefined).flatMap((p) => p.accepted);
    if (!mock && lessons.some((p) => !p.lesson)) throw Error("Missing lesson");
    const groups: Group[] = [];
    // A book asks only what it has taught: every program question's type stands solved in the same chapter.
    const type = (q: Item) => q.kind?.split("/").slice(0, 2).join("/");
    const solved = new Set(lessons.flatMap((p) => p.accepted.map(type)));
    if (!mock && practice.some((q) => q.kind && !solved.has(type(q)))) throw Error("A practice question of a type the chapter does not teach");
    for (const p of lessons) {
      const l = p.lesson!,
        topic = chapter.topics[p.topic!],
        n = index + 1 + "." + (p.topic! + 1);
      const blocks: Block[] = [{ t: "topic", n, text: topic }];
      for (const paragraph of l.idea.split(/\n+/).filter(Boolean)) blocks.push({ t: "p", text: paragraph });
      if (l.figure && !book.fit?.lean) blocks.push({ t: "figure", figure: l.figure });
      blocks.push({ t: "box", tone: "rule", label: w.rule, lines: l.rule });
      // Short examples stand two in a row, between the rule and the warnings.
      const examples: Block[] = [];
      for (const q of [...p.accepted].sort((a, b) => a.level - b.level)) {
        const [skill, at] = q.kind?.split("/") ?? [];
        const kind = skill ? KINDS[skill as Skill][Number(at)] : undefined,
          said = kind && (spec.hindi ? kind.hi : kind);
        examples.push({
          t: "example",
          label: w.example + " " + ++example + (said ? ": " + said.name : ""),
          level: q.level,
          ...(said && !book.fit?.short ? { rule: w.ruleOf + said.rule } : {}),
          question: q.body,
          options: q.options,
          steps: q.steps ?? [q.explanation],
          ...(q.figures && !book.fit?.short ? { figures: q.figures } : {}),
          ...(q.data ? { data: q.data } : {}),
          answer: w.answer + ": (" + letter(q) + ") " + choice(q),
        });
        if (q.figure) examples.push({ t: "figure", figure: q.figure });
      }
      const after: Block[] = [];
      if (l.shortcut)
        after.push({
          t: "box",
          tone: "fast",
          label: w.fast,
          lines: [l.shortcut.how, ...(l.shortcut.fails ? [w.fails + l.shortcut.fails] : []), ...(l.shortcut.care ? [w.care + l.shortcut.care] : [])],
        });
      after.push({ t: "box", tone: "trap", label: w.trap, lines: l.traps.map((t) => t.trap + "\n" + w.fix + t.fix) });
      if (p === lessons[0]) blocks.unshift({ t: "chapter", chapter: index, title: chapter.title, learn: lessons.map((x) => x.lesson!.learn) });
      if (book.fit?.short) {
        // Pairs stand side by side; one left over takes the whole width, not half of it.
        groups.push({ cols: 1, blocks });
        const starts = examples.flatMap((b, i) => (b.t === "example" ? [i] : []));
        for (let i = 0; i < starts.length; i += 2) {
          const pair = examples.slice(starts[i], starts[i + 2]);
          groups.push(i + 1 < starts.length ? { cols: 2, blocks: pair, split: starts[i + 1] - starts[i] } : { cols: 1, blocks: pair });
        }
        groups.push({ cols: 1, blocks: after });
      }
      else groups.push({ cols: 1, blocks: [...blocks, ...examples, ...after] });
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
        // The last two questions stay together, so that none is left alone at the head of a page.
        const keep = (q.passage && list[i + 1]?.passage === q.passage) || (list.length > 2 && i === list.length - 2);
        blocks.push({ t: "mcq", n, question: q.body, options: q.options, ...(q.data ? { data: q.data } : {}), ...(keep ? { keep: true } : {}), ...(book.fit?.space ? { space: book.fit.space } : {}) });
      }
      // Practice is set close, two to a row, like the practice paper.
      groups.push({ cols: 2, blocks });
    }
    if (mock) paper.push({ t: "head", text: chapter.title }, ...groups.flatMap((g) => g.blocks));
    else sections.push({ kind: "body", title: chapter.title, chapter: index, groups });
  }
  if (mock) sections.push({ kind: "body", title: plan.title, groups: [{ cols: 2, blocks: paper }] });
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
      ...(a.q.figures && !book.fit?.lean ? { figures: a.q.figures } : {}),
    }));
    const key: Section = {
      kind: "key",
      title: mock ? w.quick : w.key,
      groups: [
        { cols: 1, blocks },
        // A drawing needs the width of the page.
        { cols: !book.fit?.lean && answers.some((a) => a.q.figures) ? 1 : 2, blocks: detail },
      ],
    };
    (mock ? solutions : sections).push(key);
  }
  const summary: Section | null = rules.length && !book.fit?.lean
    ? { kind: "summary", title: w.summary, groups: [{ cols: 2, blocks: rules }] }
    : null;
  if (summary) sections.push(summary);
  sections.push({ kind: "back", title: plan.title });
  const proved = all.filter((q) => q.proof === "code").length;
  return {
    sections: sections.filter(
      (s) =>
        !(spec.kind === "notes" && ["cover", "title", "contents", "back"].includes(s.kind)) &&
        !(mock && ["title", "contents"].includes(s.kind)) &&
        !(book.fit?.lean && (s.kind === "title" || (s.kind === "contents" && plan.chapters.length === 1))),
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
const reason = (q: Item, hindi: boolean) =>
  computed(q)
    ? hindi
      ? "प्रोग्राम ने केवल यह देखा कि दिया गया जोड़-घटाव चिह्नित विकल्प के बराबर है; सवाल सही है या नहीं, यह दो एआई उत्तरों पर टिका है"
      : "the program only confirmed that the sum given equals the marked option; whether it is the right sum rests on two AI calls"
    : hindi
      ? "शब्द या तथ्य जिन्हें कोई प्रोग्राम सिद्ध नहीं कर सकता; यह दो एआई उत्तरों पर टिका है"
      : "words or facts no program can prove; it rests on two AI calls";

/** What the teacher gets and the student never sees: what was checked, what was changed, what to look at. */
export function checkingReport(book: Book, printed?: { pages: number }): Section[] {
  const { plan, parts, spec } = book;
  const hi = spec.hindi,
    say = (en: string, hindi: string) => (hi ? hindi : en);
  const all = parts.flatMap((p) => p.accepted);
  const proved = all.filter((q) => q.proof === "code").length,
    ai = all.length - proved;
  const look: string[] = [];
  let n = 0,
    example = 0;
  for (const [index] of plan.chapters.entries()) {
    for (const p of parts.filter((p) => p.chapter === index && p.topic !== undefined))
      for (const q of [...p.accepted].sort((a, b) => a.level - b.level)) {
        example++;
        if (q.proof !== "code") look.push(say("Solved example ", "हल किया उदाहरण ") + example + say(": read this one yourself (", ": इसे खुद पढ़ें (") + reason(q, hi) + "): " + q.body.slice(0, 80));
      }
    const practice = parts.filter((p) => p.chapter === index && p.topic === undefined).flatMap((p) => p.accepted);
    for (const q of together(spec.kind === "mock" ? practice : [...practice].sort((a, b) => a.level - b.level))) {
      n++;
      if (q.proof !== "code") look.push(say("Question ", "प्रश्न ") + n + say(": read this one yourself (", ": इसे खुद पढ़ें (") + reason(q, hi) + "): " + q.body.slice(0, 80));
    }
  }
  const lessons = parts.filter((p) => p.topic !== undefined);
  const ours = lessons.filter((p) => p.skills?.length).length;
  const notes = parts.flatMap((p) => (p.notes ?? []).map((s) => plan.chapters[p.chapter].title + " – " + s.replace(/[\u2500-\u25ff|]|\s+/g, " ").replace(/ {2,}/g, " ")));
  const level = (l: number) => all.filter((q) => q.level === l).length;
  const items = [
    proved
      ? say(
          proved + " of " + all.length + (spec.kind === "mock" ? " question" : " question" + (all.length === 1 ? "" : "s") + " and worked example") + (all.length === 1 ? "" : "s") + (proved === 1 ? " was" : " were") + " written by the program, which also worked out each answer from the numbers or clues it had chosen.",
          all.length + " में से " + proved + (spec.kind === "mock" ? " प्रश्न" : " प्रश्न और हल किए उदाहरण") + " प्रोग्राम ने लिखे और अपनी चुनी संख्याओं से उनके उत्तर खुद निकाले।",
        )
      : "",
    proved
      ? say(
          "A practice question asks its type another way from the solved example: a different unknown, the data in another form, or one more step. Where a type is asked several times, the ways take turns.",
          "अभ्यास प्रश्न अपने प्रकार को हल किए उदाहरण से अलग ढंग से पूछता है: दूसरी अज्ञात राशि, आँकड़े दूसरे रूप में, या एक और चरण। एक प्रकार कई बार पूछा जाए तो ढंग बदलते रहते हैं।",
        )
      : "",
    ai
      ? say(
          ai === 1
            ? "1 was written by AI and solved again by a second AI call that saw no key. It is listed below for you to read."
            : ai + " were written by AI and solved again by a second AI call that saw no key. Each of those is listed below for you to read.",
          ai === 1
            ? "1 प्रश्न एआई ने लिखा और दूसरे एआई ने बिना उत्तर देखे दोबारा हल किया। वह नीचे दिया है; कृपया पढ़ लें।"
            : ai + " प्रश्न एआई ने लिखे और दूसरे एआई ने बिना उत्तर देखे दोबारा हल किए। उनकी सूची नीचे है; कृपया पढ़ लें।",
        )
      : "",
    !lessons.length
      ? say("This paper has no lessons.", "इस प्रश्न-पत्र में पाठ नहीं हैं।")
      : say(
          ours + " of " + lessons.length + " lesson" + (lessons.length === 1 ? "" : "s") + " (rules, shortcuts, traps) " + (ours === 1 ? "comes" : "come") + " from the fixed reference list kept with the program; " + (lessons.length - ours) + (lessons.length - ours === 1 ? " is" : " are") + " AI writing.",
          lessons.length + " में से " + ours + " पाठ (नियम, तरीके, सावधानियाँ) प्रोग्राम के साथ रखी तय सूची से हैं; " + (lessons.length - ours) + " एआई के लिखे हैं।",
        ),
    say(
      "Levels: " + level(1) + " warm up, " + level(2) + " exam level, " + level(3) + " challenge. For program questions the level is fixed for each type: the linked steps, plus one where the type is built round a trap (up to two: warm up; three: exam level; four or more: challenge). It has not been tried on students.",
      "स्तर: " + level(1) + " शुरुआत, " + level(2) + " परीक्षा स्तर, " + level(3) + " चुनौती। हर प्रकार का स्तर तय है: जुड़े हुए चरण, और जाल पर बने प्रकार में एक अधिक; विद्यार्थियों पर इसे परखा नहीं गया है।",
    ),
    printed && printed.pages !== spec.pages
      ? say(
          "You ordered " + spec.pages + (spec.pages === 1 ? " page" : " pages") + "; the book has " + printed.pages + ".",
          "आपने " + spec.pages + (spec.pages === 1 ? " पृष्ठ माँगा था" : " पृष्ठ माँगे थे") + "; पुस्तक में " + printed.pages + " हैं।",
        )
      : "",
    say("No person has checked this book.", "किसी व्यक्ति ने इस पुस्तक को नहीं जाँचा है।"),
  ].filter(Boolean);
  const blocks: Block[] = [{ t: "head", text: say("What was checked", "क्या जाँचा गया") }, { t: "list", mark: "bullet", items }];
  if (notes.length) blocks.push({ t: "head", text: say("What was changed", "क्या बदला गया") + " (" + notes.length + ")" }, { t: "list", mark: "bullet", items: notes });
  if (look.length)
    blocks.push({ t: "head", text: say("Please look at these yourself", "कृपया इन्हें खुद देखें") + " (" + look.length + ")" }, { t: "list", mark: "bullet", items: look });
  return [{ kind: "sources", title: say("Checking report for the teacher", "शिक्षक के लिए जाँच रिपोर्ट"), groups: [{ cols: 1, blocks }] }];
}
