// Which figures a composed file may carry. A figure is the records', the person's, worked out by code, on an opened
// page, or marked as an estimate. Everything here reads the model's writing; nothing decides from the person's words.
import { checkNumbers, figuresIn, sentencesOf } from "./answer";
import type { PageEvidence } from "./evidence";
import type { Spec } from "./documents/spec";
import type { Table } from "./record-numbers";
import { sentencesWithRole, unsupported } from "./reply-sources";
import { inDigits } from "./spoken";

type Block = Spec["blocks"][number];
/** One stretch of the file's own text, where it sits, and how to change it. */
export type Piece = { place: string; text: string; /** words beside it that say what it is about */ context: string; set: (text: string) => void };
const own = /\b(?:we|our|ours)\b|\b(?:this|our|my|the) (?:centre|center|institute|coaching|academy)\b|हमार|(?<![\p{L}\p{M}])(?:हम|हमने)(?![\p{L}\p{M}])|\b(?:hamar|humar)(?:a|e|i)\b/iu;
const estimate = /\b(?:estimat(?:e|ed|es)|approx\b|approximate(?:ly)?|assum(?:e|ed|ing|ption))|अनुमान/i;
const ownRecords = /\b(?:students? (?:enrolled|passed|selected)|enrol(?:led|ment)s?|passed|pass (?:rate|percentage)|results?|selections?|admissions?|toppers?|collect(?:ed|ions?)|outstanding|dues|overdue|attendance|strength|fees?)\b|फ़ीस|फीस|सफलता|चयन|परिणाम|बकाया|शुल्क/i;
// What the centre offers, and what it boasts of. An opened page's figure may sit in such a sentence only when it says whose it is.
const offering = /\b(?:batch(?:es)?|course|tuition|admissions?|coaching|join|class(?:es)? (?:timings?|run|start)|call us)\b|बैच|कोर्स|प्रवेश|एडमिशन|कक्षा/i;
const boast = /\b(?:success rate|pass (?:rate|percentage)|selections?|selected|toppers?|results?)\b|सफलता|चयन|परिणाम/i;
const attributed = /\baccording to\b|\breport(?:s|ed)?\b|\bnotif|\bnotice\b|\bannounc|\bofficial|\bsources?\b|https?:|अनुसार/i;
// Small figures that are claims when said of the centre: a count of people, seats or years, a rank, a share of students.
const smallClaim = /(\d+)\+?\s+(?:[\p{L}\p{M}]+\s+){0,2}?(?:years?|seats?|students?|teachers?|faculty|selections?|toppers?|rankers?|saal|shikshak|साल|वर्ष|सीट|शिक्षक|अध्यापक|छात्र|विद्यार्थी)|\brank\s*#?\s*(\d+)/giu;
const since = /\b(?:since|established in|founded in|estd\.?)\s+((?:19|20)\d\d)\b/giu;
const ratio = /(\d+)\s+out of\s+(?:every\s+)?(\d+)\s+(?:[\p{L}]+\s+)?(?:students?|children|aspirants)/giu;
const clock = /(?<![\d:.])(\d{1,2})(?:[:.](\d\d))?\s*(?:(?:[ap]\.m\.|[ap]m(?![\p{L}]))|बजे|baje\b)|(?<![\d:.])(\d{1,2}):(\d\d)(?![\d:])/giu;
const classTime = /\b(?:class(?:es)?|batch(?:es)?|timings?)\b|कक्षा|क्लास|बैच/i;
const measure = /^\s*(?:°|degrees?\b|celsius\b|fahrenheit\b|kg\b|km\b|cm\b|mm\b|metres?\b|meters?\b|litres?\b|ml\b)/i;
// A number that names something: Class 10, कक्षा 9, Tier 1, Room 4.
const named = /(?:\b(?:class|grade|std\.?|standard|tier|paper|level|chapter|unit|room|hall)|कक्षा)[\s-]*$/i;
const times = (text: string) => new Set(Array.from(text.matchAll(clock), m => Number(m[1] ?? m[3]) % 12 + ":" + (m[2] ?? m[4] ?? "00")));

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
  const read = list.map(piece => ({ piece, said: inDigits(piece.text) }));
  const typed = typedFigures(inDigits(facts.typed).text);
  const { unknown } = checkNumbers(read.map(r => r.said.text).join("\n"), facts.evidence, facts.tables, typed, facts.computed, true);
  const refused: Refused[] = [], cited = new Set<string>();
  const pages = facts.pages.map(p => { const text = inDigits(p.text).text; return { url: p.url, figures: new Set(figuresIn(text)), times: times(text) }; });
  const known = new Set([...figuresIn(facts.evidence), ...figuresIn(typed), ...facts.computed]);
  const knownTimes = times(facts.evidence + "\n" + typed);
  for (const { piece, said } of read) {
    let from = 0;
    for (const sentence of sentencesOf(said.text)) {
      const start = said.text.indexOf(sentence, from);
      from = start + sentence.length;
      const about = piece.context + " " + sentence, centre = aboutCentre(about, facts.names);
      // An exam's name on both sides proves nothing: a result or a rate from a page must say whose it is.
      const whose = () => attributed.test(about) || !offering.test(about) && !boast.test(about);
      const refuse = (at: number, token: string) => refused.push({ figure: said.original(start + at, start + at + token.length),
        place: piece.place, sentence: said.original(start, from).trim(), piece });
      // Figures the general check found no source for.
      for (const figure of unknown) {
        const at = sentence.indexOf(figure);
        if (at < 0) continue;
        const [value] = figuresIn(figure);
        if (value <= 12 && named.test(sentence.slice(0, at))) continue;
        if (!centre) {
          if (estimate.test(about) && !ownRecords.test(about)) continue;
          if (measure.test(sentence.slice(at + figure.length))) continue;
          const page = pages.find(p => p.figures.has(value) && whose());
          if (page) { cited.add(page.url); continue; }
        }
        refuse(at, figure);
      }
      const small = [...sentence.matchAll(ratio), ...centre ? [...sentence.matchAll(smallClaim), ...sentence.matchAll(since)] : []];
      for (const m of small) {
        const value = Number(m[1] ?? m[2]);
        if (value >= 100 && !m[0].match(since) || known.has(value) || unknown.includes(String(value)) || value <= 12 && named.test(sentence.slice(0, m.index))) continue;
        const page = !centre && pages.find(p => p.figures.has(value) && whose());
        if (page) { cited.add(page.url); continue; }
        refuse(m.index + m[0].indexOf(String(value)), String(value));
      }
      // A clock time said of the centre or its classes.
      if (centre || classTime.test(about)) for (const m of sentence.matchAll(clock)) {
        const [time] = times(m[0]);
        // "7 to 8" as typed covers 7:00.
        const [hour, minutes] = time.split(":").map(Number);
        if (knownTimes.has(time) || !minutes && figuresIn(typed).some(n => n === hour || n === hour + 12)) continue;
        const page = !centre && pages.find(p => p.times.has(time) && whose());
        if (page) { cited.add(page.url); continue; }
        refuse(m.index, m[0]);
      }
    }
  }
  return { refused, cited: [...cited] };
}

// What a reply may not say of the centre without a source. Narrower than a file: "we get 450" in worked steps is not a claim.
const replyClaim = /\b(?:fees?|selections?|selected|toppers?|pass (?:rate|percentage)|success rate|admissions?|seats?|discount|scholarship|phone|call us|batch(?:es)? (?:starts?|runs?|timings?)|class(?:es)? (?:starts?|runs?|timings?))\b|फ़ीस|फीस|चयन|सफलता|प्रवेश|सीट|शुल्क/i;
/** What a chat reply states without support: centre claims by the same rules as a file, and anything shaped like a record. */
export function replyClaims(reply: string, facts: Parameters<typeof refusedFigures>[1] & { today: string; people?: string[] }) {
  const piece: Piece = { place: "the reply", text: reply, context: "", set: () => {} };
  const teaching = new Set(sentencesWithRole(reply).filter(s => s.teaching).map(s => s.text));
  const ours = refusedFigures([piece], facts).refused.filter(({ sentence }) => {
    const said = inDigits(sentence).text;
    // "We get ₹4,000" in a worked sum is not the centre speaking; "our" or its name is.
    if ([...teaching].some(t => t.includes(sentence)) && !aboutCentre(said.replace(/\bwe\b/gi, " "), facts.names)) return false;
    return aboutCentre(said, facts.names) && [replyClaim, ratio, smallClaim, since, classTime].some(p => new RegExp(p.source, p.flags.replace("g", "")).test(said));
  });
  const typed = typedFigures(inDigits(facts.typed).text);
  const { unknown } = checkNumbers(inDigits(reply).text, facts.evidence, facts.tables, typed, facts.computed);
  const other = unsupported(reply, { text: facts.evidence + "\n" + typed, computed: facts.computed, typed, unknown: unknown.flatMap(u => figuresIn(u)),
    today: facts.today, people: facts.people ?? [], centre: facts.names });
  return [...ours, ...other];
}

/** The reply without the sentences that state something unsupported. */
export function withoutClaims(reply: string, claims: { sentence: string }[]) {
  return claims.reduce((text, c) => text.replace(c.sentence, ""), reply).replace(/^[ \t]*(?:[-*•]|\d+[.)])[ \t]*$/gm, "")
    .replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

/** Marks the message as meant for the model alone. */
export const REPAIR = "Figures to repair";

export function repairMessage(refused: Refused[]) {
  return REPAIR + ": " + refused.slice(0, 12).map(r => r.figure + " in " + r.place + ", sentence “" + r.sentence.slice(0, 160) + "”").join("; ") +
    ". Each is neither in the records, nor typed by the person, nor worked out by calculate, nor on a page opened now. Change only those places and send the same file again with everything else unchanged: " +
    "use the recorded or typed figure, call calculate for a derived one, say whose figure it is when it comes from an opened page (according to …), write (estimate) beside a guess, or move a practice question or worked example into an exercise block. Never state it as a fact about the centre. Never send a trial file.";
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
