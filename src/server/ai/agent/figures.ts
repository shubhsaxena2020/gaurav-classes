// Which figures a composed file may carry. A figure is the records', the person's, worked out by code, on an opened
// page, or marked as an estimate. Everything here reads the model's writing; nothing decides from the person's words.
import { checkNumbers, figuresIn, sentencesOf } from "./answer";
import type { PageEvidence } from "./evidence";
import type { Spec } from "./documents/spec";
import type { Table } from "./record-numbers";

type Block = Spec["blocks"][number];
/** One stretch of the file's own text, where it sits, and how to change it. */
export type Piece = { place: string; text: string; /** words beside it that say what it is about */ context: string; set: (text: string) => void };
const own = /\b(?:we|our|ours)\b|\b(?:this|our|my|the) (?:centre|center|institute|coaching|academy)\b|हमार/i;
const estimate = /\b(?:estimat(?:e|ed|es)|approx\b|approximate(?:ly)?|assum(?:e|ed|ing|ption))|अनुमान/i;
const ownRecords = /\b(?:students? (?:enrolled|passed|selected)|enrol(?:led|ment)s?|passed|pass (?:rate|percentage)|results?|selections?|admissions?|toppers?|collect(?:ed|ions?)|outstanding|dues|overdue|attendance|strength|fees?)\b/i;

export type Refused = { figure: string; place: string; sentence: string; piece: Piece };

export function pieces(spec: Spec, recordsRead: boolean, names: string[] = []) {
  const out: Piece[] = [];
  const add = (place: string, text: string | undefined, set: (text: string) => void, context = "") => {
    if (text) out.push({ place, text, set, context });
  };
  add("the title", spec.title, t => spec.title = t);
  add("the subtitle", spec.subtitle, t => spec.subtitle = t);
  spec.blocks.forEach((b: Block, i) => {
    const at = "block " + (i + 1) + " (" + b.type + ")";
    const each = (values: string[] | undefined, label: string, context: (j: number) => string = () => "") =>
      values?.forEach((v, j) => add(at + ", " + label + " " + (j + 1), v, t => values[j] = t, context(j)));
    if (b.type === "heading" || b.type === "paragraph" || b.type === "speaker_notes") add(at, b.text, t => b.text = t);
    else if (b.type === "list") each(b.items, "item");
    else if (b.type === "stats") b.items.forEach(s => add(at + ", a box label", s.label, t => s.label = t));
    else if (b.type === "table") { add(at + ", caption", b.caption, t => b.caption = t); each(b.blank_columns, "column"); }
    else if (b.type === "blank_table") { add(at + ", caption", b.caption, t => b.caption = t); each(b.columns, "column"); }
    else if (b.type === "fields") { each(b.labels, "label"); each(b.values, "value", j => b.labels[j] ?? ""); }
    else if (b.type === "signatures") each(b.labels, "label");
    else if (b.type === "own_table") {
      add(at + ", caption", b.caption, t => b.caption = t);
      each(b.columns, "column");
      // A duty list or a timetable is the person's own. Once records were read, or where a cell sits under a heading
      // about results, fees or the centre, its figures are checked like any other.
      b.rows.forEach((row, r) => row.forEach((v, c) => {
        const context = [spec.title, b.caption, b.columns[c], typeof row[0] === "string" && c ? row[0] : ""].filter(Boolean).join(" ");
        if (!String(v).startsWith("=") && (recordsRead || ownRecords.test(context) || aboutCentre(context, names)))
          add(at + ", row " + (r + 1) + ", column " + (b.columns[c] ?? c + 1), String(v), t => row[c] = t === "____" ? "" : t, context);
      }));
    }
  });
  return out;
}

/** Does this text speak about the centre itself? */
export function aboutCentre(text: string, names: string[]) {
  const lower = text.toLowerCase();
  return own.test(text) || names.some(n => n.length > 2 && lower.includes(n.toLowerCase()));
}
/** "1.2 lakh" or "14k" as the person typed it, also as digits. */
export function typedFigures(said: string) {
  const scale: Record<string, number> = { k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, crore: 1e7, crores: 1e7 };
  const more = Array.from(said.matchAll(/(\d+(?:\.\d+)?)\s*(k|thousand|lakhs?|lac|crores?)\b/gi), m => Math.round(Number(m[1]) * scale[m[2].toLowerCase()]));
  return more.length ? said + "\n" + more.join(" ; ") : said;
}

export function refusedFigures(list: Piece[], facts: { evidence: string; tables: Table[]; typed: string; computed: number[]; pages: PageEvidence[]; names: string[] }) {
  const { unknown } = checkNumbers(list.map(p => p.text).join("\n"), facts.evidence, facts.tables, typedFigures(facts.typed), facts.computed, true);
  const refused: Refused[] = [], cited = new Set<string>();
  const pages = facts.pages.map(p => ({ url: p.url, figures: new Set(figuresIn(p.text)) }));
  for (const figure of unknown) {
    const [value] = figuresIn(figure);
    for (const piece of list) for (const sentence of sentencesOf(piece.text)) {
      if (!sentence.includes(figure)) continue;
      const about = piece.context + " " + sentence;
      if (!aboutCentre(about, facts.names)) {
        if (estimate.test(about) && !ownRecords.test(about)) continue;
        const page = pages.find(p => p.figures.has(value));
        if (page) { cited.add(page.url); continue; }
      }
      refused.push({ figure, place: piece.place, sentence: sentence.trim(), piece });
    }
  }
  return { refused, cited: [...cited] };
}

/** Marks the message as meant for the model alone. */
export const REPAIR = "Figures to repair";

export function repairMessage(refused: Refused[]) {
  return REPAIR + ": " + refused.slice(0, 12).map(r => r.figure + " in " + r.place + ", sentence “" + r.sentence.slice(0, 160) + "”").join("; ") +
    ". Each is neither in the records, nor typed by the person, nor worked out by calculate, nor on a page opened now. Change only those places and send the same file again with everything else unchanged: " +
    "use the recorded or typed figure, call calculate for a derived one, write (estimate) beside a guess, or move a practice question or worked example into an exercise block. Never state it as a fact about the centre. Never send a trial file.";
}

/** Leaves a blank for the person where a figure could not be checked, so the rest of the file is not lost. */
export function blankFigures(refused: Refused[]) {
  const changed = new Map<Piece, string>();
  for (const { figure, piece } of refused) {
    const pattern = new RegExp("(?<![\\d.,])" + figure.replace(/[.*+?^${}()|[\]\\$]/g, "\\$&") + "(?![\\d]|[.,]\\d)", "g");
    changed.set(piece, (changed.get(piece) ?? piece.text).replace(pattern, "____"));
  }
  for (const [piece, text] of changed) piece.set(text);
  const shown = [...changed.values()].map(t => "“" + (t.length > 80 ? t.slice(Math.max(0, t.indexOf("____") - 40), t.indexOf("____") + 40) : t) + "”");
  return "Left blank for you to fill in, because the figure could not be checked: " + shown.slice(0, 4).join(", ") + (shown.length > 4 ? " and " + (shown.length - 4) + " more places" : "");
}
