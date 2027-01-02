import { choice, computed, examples, type Book } from "./author";
import type { GeneratedQuestion } from "../../testgen/checks";

export type Page = {
  kind: "cover" | "title" | "imprint" | "contents" | "chapter" | "practice" | "key" | "sources" | "back";
  title: string;
  blocks: string[];
  labels?: string[];
  columns?: boolean;
  chapter?: number;
};
export type Edition = { pages: Page[]; solutions: Page[]; checked: number; arithmetic: number };
const letters = "ABCD";
const options = (q: GeneratedQuestion) => q.options.map((v, i) => letters[i] + ". " + v).join("    ");
const answer = (q: GeneratedQuestion) => letters[q.answer!] + ". " + choice(q) + "\n" + q.explanation;
function split<T>(items: T[], count: number) {
  return Array.from({ length: count }, (_, i) =>
    items.slice(Math.floor((items.length * i) / count), Math.floor((items.length * (i + 1)) / count)),
  );
}

export function paginate(book: Book, centre: string): Edition {
  const { spec: s, plan, parts } = book;
  const hi = s.hindi,
    mock = s.kind === "mock",
    compact = s.kind === "notes";
  const all = parts.flatMap((p) => p.accepted);
  if (
    parts.some((p) => p.state !== "done" || p.accepted.length !== p.count) ||
    all.some((q) => !choice(q) || !q.explanation || (q.calc && !computed(q))) ||
    new Set(all.map((q) => q.body)).size !== all.length
  )
    throw Error("Incomplete or repeated questions");
  const checked = all.length,
    arithmetic = all.filter(computed).length;
  const audit = hi
    ? checked + " प्रश्नों के उत्तर एआई ने अलग से हल करके जाँचे। इनमें से " + arithmetic + " गणनाएँ कोड से भी जाँची गईं।"
    : checked + " answers independently solved by AI. " + arithmetic + " calculations also recomputed by code.";
  const pages: Page[] = [],
    solutions: Page[] = [],
    key: string[] = [];
  const contents: Page = { kind: "contents", title: hi ? "विषय सूची" : "Contents", blocks: [] };
  const cover: Page = {
    kind: "cover",
    title: plan.title,
    blocks: [centre, hi ? "अभ्यास पुस्तिका" : mock ? "Practice test" : compact ? "Class handout" : "Study edition"],
  };
  if (!compact) {
    pages.push(
      cover,
      { kind: "title", title: plan.title, blocks: [centre, ...plan.chapters] },
      {
        kind: "imprint",
        title: hi ? "इस पुस्तक का उपयोग" : "Using this edition",
        blocks: [
          centre + "  /  " + plan.title,
          hi
            ? "पहले नियम समझें। फिर हल किए हुए उदाहरण को ढककर खुद हल करें।"
            : mock
              ? "Work through each section on a separate sheet. Mark one option for each question. Keep the solutions closed until you finish."
              : s.questions
                ? "Read the rule, then cover the worked solution and try the example yourself. Explain each step in your own words."
                : "Read each section in order. Compare the main idea with the caution that follows it.",
          hi
            ? "अभ्यास के बाद उत्तर मिलाएँ। गलत सवाल फिर हल करें और अपनी गलती लिखें।"
            : "Keep a record of points to revisit. Write down what changed your mind and come back to it after a day.",
          hi ? "एआई की सहायता से तैयार अध्ययन सामग्री।" : "Original AI-assisted classroom material. For independent study.",
        ],
      },
      contents,
    );
  }
  for (const [chapter, title] of plan.chapters.entries()) {
    const section = parts.filter((p) => p.chapter === chapter),
      qs = section.flatMap((p) => p.accepted);
    const ex = (section[0].example ?? examples(s)) ? qs.shift() : undefined,
      lesson = section[0].lesson;
    contents.blocks.push(title + "  ·  " + (pages.length + 1));
    if (!mock) {
      if (!lesson) throw Error("Missing lesson");
      pages.push({
        kind: "chapter",
        title,
        chapter,
        labels: hi ? ["", "नियम", "सामान्य गलती", "हल किया उदाहरण"] : ["", "Key idea", "Common mistake", "Worked example"],
        blocks: [
          lesson.explanation,
          lesson.rule,
          lesson.mistake,
          ...(ex ? [ex.body + "\n" + options(ex) + "\n" + answer(ex)] : []),
        ],
      });
    }
    const blocks = qs.map((q) => {
      const n = key.length + 1;
      key.push(n + ".  " + answer(q));
      return n + ".  " + q.body + "\n" + options(q);
    });
    const count = Math.ceil(qs.length / (compact ? 6 : s.size === "A4" ? 12 : 9));
    for (const group of split(blocks, count)) pages.push({ kind: "practice", chapter, title, columns: true, blocks: group });
  }
  if (book.sources?.length) {
    const refs = book.plan.chapters.map((name, i) => {
      const source = book.sources![i % book.sources!.length];
      return name + " · " + source.date + "\n" + source.title + "\n" + source.url;
    });
    const title = hi ? "स्रोत" : "Sources";
    contents.blocks.push(title + "  ·  " + (pages.length + 1));
    for (const blocks of split(refs, Math.ceil(refs.length / 3))) pages.push({ kind: "sources", title, blocks });
  }
  if (key.length !== s.questions) throw Error("Wrong answer count");
  const keyTitle = hi ? "उत्तर और हल" : "Answers & solutions";
  if (key.length && !mock) contents.blocks.push(keyTitle + "  ·  " + (pages.length + 1));
  const count = Math.max(
    Math.ceil(key.length / (s.size === "A4" ? 12 : 8)),
    mock ? 0 : Math.min(Math.floor(key.length / 5), s.pages - pages.length - 1),
  );
  for (const blocks of split(key, count))
    (mock ? solutions : pages).push({ kind: "key", title: keyTitle, blocks, columns: blocks.length > 8 });
  if (mock && solutions.length) solutions.at(-1)!.blocks.push(audit);
  pages.push({ kind: "back", title: plan.title, blocks: [centre, ...(checked ? [audit] : []), plan.terms.join("   /   ")] });
  return { pages, solutions, checked, arithmetic };
}
