// What a chat reply may state without a source, decided from the shape of what the model wrote. An amount, a clock time,
// a date, a phone number, a person's result or a teacher's name must be in the records, the person's own words, a figure
// worked out by code, or part of teaching: a worked sum, a question, or an example marked as one.
// Only the model's writing is read for the shape. The records and typed text only add what is already known.
import { figuresIn, suppliedCalculation } from "./answer";
import { inDigits } from "./spoken";

export type Known = { text: string; computed: number[]; today: string; /** what the person typed */ typed: string;
  /** amounts the records check could not find or derive */ unknown: number[]; /** roster names found in the reply */ people: string[]; centre: string[] };
export type Unsupported = { figure: string; sentence: string };

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const hindiMonths = "जनवरी फरवरी मार्च अप्रैल मई जून जुलाई अगस्त सितंबर अक्टूबर नवंबर दिसंबर".split(" ");
const month = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|" + hindiMonths.join("|") + ")";
const dates = new RegExp(String.raw`(?<![\d-])(?<iy>(?:19|20)\d\d)-(?<im>\d\d)-(?<id>\d\d)(?![\d-])` +
  String.raw`|(?<![\d/])(?<sd>\d{1,2})[/](?<sm>\d{1,2})[/](?<sy>(?:19|20)\d\d)` +
  String.raw`|(?<![\d,.])(?<d1>\d{1,2})(?:st|nd|rd|th)?\s+(?<m1>${month})(?![a-z])(?:,?\s+(?<y1>1\d{3}|20\d\d)\b)?` +
  String.raw`|(?<![\p{L}])(?<m2>${month})\s+(?<d2>\d{1,2})(?:st|nd|rd|th)?(?![\d%]|[,.:]\d|\s*(?:students?|marks?|questions?))(?:,?\s+(?<y2>1\d{3}|20\d\d)\b)?`, "giu");
const datesIn = (text: string) => Array.from(text.matchAll(dates), m => {
  const g = m.groups!, name = g.m1 ?? g.m2;
  const number = name ? hindiMonths.indexOf(name) + 1 || months.indexOf(name.slice(0, 3).toLowerCase()) + 1 : Number(g.im ?? g.sm);
  return { found: m[0], day: number + "-" + Number(g.id ?? g.sd ?? g.d1 ?? g.d2), year: Number(g.iy ?? g.sy ?? g.y1 ?? g.y2) || 0 };
});
const clock = /(?<![\d:.])(\d{1,2})(?:[:.](\d\d))?\s*(?:(?:[ap]\.m\.|[ap]m(?![\p{L}]))|o['’]clock|बजे|baje\b)|(?<![\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![\d:])|(?<![\d:.,])(\d{1,2})(?=\s+(?:in the (?:morning|afternoon|evening)|at night)\b)/giu;
const timesIn = (text: string) => Array.from(text.matchAll(clock), m => ({ found: m[0], time: Number(m[1] ?? m[3] ?? m[5]) % 12 + ":" + (m[2] ?? m[4] ?? "00") }));
const phone = /(?<![\d,.])(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!,?\d)|(?<![\d,.])0\d{2,4}[\s-]\d{6,8}(?!,?\d)/g;
const phonesIn = (text: string) => Array.from(text.matchAll(phone), m => ({ found: m[0], last: m[0].replace(/\D/g, "").slice(-10) }));

// An amount: marked as money, or a large number that ends its phrase (a measure is followed by its unit).
const amount = /(?:₹|\bRs\.?|\bINR)\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:lakhs?|crores?|thousand|k\b))?|(?<![\w.,])\d[\d,]*(?:\.\d+)?\s*(?:\/-|(?:rupees?|rupaye|rupay|rupaiye|रुपये|रुपए|रुपया)(?![\p{L}\p{M}]))/giu;
const bare = /(?<![\w.,₹-])(?<!\b(?:in|since|year|around|born|circa|सन)\s(?=1\d{3}\b))(?!(?:19|20)\d\d(?![\d,]))(\d{1,3}(?:,\d{2,3})+|\d{4,7})(?![\d,]|\.\d)(?=\s*(?:$|[.;!,)।]|(?:per|a|each|only|every|monthly|yearly|hai|h)\b|है))/giu;

// Teaching: a worked sum, a question, or words that mark the figures as made up for the lesson.
const sum = /\d\s*\)?\s*(?:[+×÷*^=]|\s[-−–x/]\s)\s*\(?\s*(?:₹|Rs\.?\s*)?[\dP]|=\s*(?:₹|Rs\.?\s*)?\d|\d\/\d+\s*[+=]|[A-Za-z)]\s*[×÷]\s*[A-Za-z(\d]/;
const opening = /^[\s>*_#-]*(?:\d+[.)]\s*)?[*_]*(?:for example|for instance|e\.g\.|example|sample|practice|question|q\.?\s*\d|suppose|let\b|say\b|assume|imagine|consider|if\b|formula|find|calculate|work out|solve|प्रश्न|उदाहरण|मान\s|यदि|अगर|agar\b)/iu;
const within = /\b(?:for example|for instance|suppose|assume|imagine|if|maan\s?lo|let'?s say)\b|\be\.g\.|\b(?:half|quarter|third|double|twice) (?:of|the)\b|मान लीजिए|ज्ञात कीजिए|उदाहरण/iu;
const lead = /\b(?:examples?|samples?|practice|questions?|suggested|suggestions?|plan|routine|study (?:timetable|schedule)|problems?)\b|उदाहरण|प्रश्न|अभ्यास/iu;
const advice = /\b(?:try|should|could|can|aim|suggest(?:ed)?|recommend(?:ed)?|might)\b|^[\s>*_-]*(?:morning|afternoon|evening|night|when|wake|sleep|revise|study|reach|start|keep|take|read|practi[sc]e|review|go|leave|finish)\b/i;
// A named day of the year, such as Teachers' Day, is general knowledge.
const namedDay = /\b[A-Z][a-z'’]+ (?:Day|Jayanti)\b|\bChristmas\b/;
const yearly = /\b(?:every year|each year|annually|celebrated|observed|falls on)\b|हर साल|प्रतिवर्ष/iu;
// A share or a place in a list, said of the person or of somebody by name.
const result = /\d+(?:\.\d+)?\s*(?:%|percent\b|percentile\b|marks\b)|\b(?:rank|AIR)\s*(?:is\s*|of\s*|#\s*)?\d+|\b\d+(?:st|nd|rd|th)\s+rank\b|\b\d+\s*(?:out of|of|\/)\s*\d+\b/giu;
const you = /\b(?:you|your|you're|aap|aapka|aapki|aapke)\b|आप/iu;
const namedResult = /\b[A-Z][a-z]+\s+(?:[A-Z][a-z]+\s+)?(?:has\s+|have\s+)?(?:scored|secured|got|stood|ranked|topped|cleared|obtained)\b/;
const resultWords = /\b(?:pass (?:rate|percentage)|success rate|selections?)\b|सफलता|चयन/iu;
const headcount = /\b(\d+)\+?\s+(?:[a-z]+\s+)?(?:students|learners|aspirants|candidates)\s+(?:were |have been |got )?(?:selected|passed|enrolled|admitted)\b|\b(\d+)\+?\s+(?:students|learners|teachers|faculty|seats)\b/giu;
// The way a teacher here is spoken of. "Dr. Ambedkar" and "Sir Isaac Newton" are not matched.
const honorific = /\b([A-Z][a-z]+)\s+(?:Sir\b(?!\s+[A-Z])|sir\b|Ma['’]am|ma['’]am|Madam\b)|\b(?:Mr|Mrs|Ms|Shri|Smt)\.?\s+([A-Z][a-z]+)/g;
const greeting = new Set("Yes No Dear Thank Thanks Respected Hello Hi Good Sorry Okay Sure Please The Your Our Any Each".split(" "));
const sells = /\b(?:fees?|batch(?:es)?|course|tuition|admissions?|coaching|classes|instal+ments?|dues?)\b|फ़ीस|फीस|शुल्क|बैच/iu;
const general = /\b(?!INR\b|AM\b|PM\b|RS\b)[A-Z]{2,6}\b/;

const marker = /\b(?:example|sample)\b[^.!?\n]{0,40}:/i;
const conversion = /\b(?:1|one)\s*(?:lakh|crore|thousand|million)\b/i;

/** An explained sum without signs: one of the figures is worked from two others standing beside it. */
function worked(block: string) {
  const ns = [...new Set(figuresIn(block))].slice(0, 24);
  if (ns.length < 3) return false;
  return ns.some((c, i) => ns.some((a, j) => i !== j && ns.some((b, k) => k !== i && k !== j &&
    c > 99 && (a + b === c || a - b === c && b > 99 || b <= 100 && (a * b / 100 === c || a + a * b / 100 === c || a - a * b / 100 === c)))));
}

// A problem ends by asking for something: the figures before the question are its data.
const asks = /(?:^|[.!?]\s+)(?:how|what|which|when do|when will|at what|find)\b[^.!?]*\?/i;

/** Sentences as written, with whether each belongs to teaching. */
export function sentencesWithRole(reply: string) {
  const lines = reply.split("\n");
  const item = (line = "") => /^\s*(?:[-*•]|\d+[.)]|\|)\s*/.test(line);
  const out: { text: string; teaching: boolean }[] = [];
  let heading = false, following = false;
  for (let i = 0; i < lines.length;) {
    if (!lines[i].trim()) { i++; continue; }
    // A list or table is one block, and so is a run of prose lines.
    const listed = item(lines[i]);
    let end = i + 1;
    while (end < lines.length && lines[end].trim() && item(lines[end]) === listed) end++;
    const block = lines.slice(i, end), whole = block.join("\n");
    const first = block[0].trim();
    const isHeading = /^#{1,6}\s/.test(first) || /^\*\*[^*]+\*\*:?$/.test(first) && block.length === 1;
    if (isHeading) heading = lead.test(first);
    const marked = heading || following || sum.test(whole) || worked(whole) || listed && /\?/.test(whole) || asks.test(whole);
    following = false;
    let under = false;
    for (const line of block) {
      const example = marker.exec(line);
      for (const text of line.split(/(?<!\b(?:Rs|Mr|Mrs|Ms|Dr|Smt|St|e\.g|i\.e|[A-Z])\.)(?<=[.!?।])(?=\s)/)) {
        if (!text.trim()) continue;
        out.push({ text: text.trim(), teaching: marked || under || !!example && line.indexOf(text) + text.length > example.index || /\?\s*$/.test(text) || opening.test(text) || within.test(text) });
      }
      // "Example:" or "Suggested plan:" covers what comes right under it.
      if (/:\s*[*_]*$/.test(line) && lead.test(line)) under = true;
    }
    if (/:\s*[*_]*$/.test(block.at(-1)!) && lead.test(block.at(-1)!)) following = true;
    i = end;
  }
  return out;
}

export function unsupported(reply: string, known: Known): Unsupported[] {
  const facts = inDigits(known.text).text;
  const figures = new Set([...figuresIn(facts), ...known.computed]);
  // figuresIn leaves out dates and hours; a number typed with a scale word is added by the caller.
  const raw = new Set(Array.from(facts.matchAll(/\d[\d,]*(?:\.\d+)?/g), m => Number(m[0].replaceAll(",", ""))));
  const seen = (n: number) => figures.has(n) || raw.has(n);
  const times = new Set(timesIn(facts).map(t => t.time));
  const knownDates = datesIn(facts);
  const now = new Date(known.today + "T00:00:00Z");
  for (const shift of [-1, 0, 1]) knownDates.push(...datesIn(new Date(now.getTime() + shift * 86400000).toISOString().slice(0, 10)));
  const phones = new Set(phonesIn(facts).map(p => p.last));
  const lower = (known.text + "\n" + known.centre.join("\n")).toLowerCase();
  const out: Unsupported[] = [];
  for (const { text: sentence, teaching } of sentencesWithRole(reply)) {
    const said = inDigits(sentence).text;
    const refuse = (figure: string) => out.push({ figure, sentence });
    // A sum the person asked for, worked from their own figures.
    const theirs = known.typed.split("\n").some(line => suppliedCalculation(said, line));
    // A phone number is never an example.
    for (const p of phonesIn(said)) if (!phones.has(p.last)) refuse(p.found);
    if (teaching) continue;
    const plain = said.replace(phone, " ");
    for (const t of timesIn(plain)) {
      const [hour, minutes] = t.time.split(":").map(Number);
      // "7 to 8" as typed covers 7:00.
      if (!times.has(t.time) && !(!minutes && (seen(hour) || seen(hour + 12))) && !advice.test(said)) refuse(t.found);
    }
    for (const d of datesIn(plain)) {
      // A day that has gone by with its year is history or the period of a report. A day kept every year is general knowledge.
      const [m, day] = d.day.split("-").map(Number);
      if (d.year && Date.UTC(d.year, m - 1, day) < now.getTime() || yearly.test(said) || namedDay.test(said)) continue;
      if (!knownDates.some(k => k.day === d.day && (!d.year || !k.year || k.year === d.year))) refuse(d.found);
    }
    const money = [...plain.replace(dates, " ").matchAll(amount)].map(m => m[0]);
    money.push(...[...plain.replace(dates, " ").replace(amount, " ").matchAll(bare)].map(m => m[1]));
    // "The minimum for RTGS is ₹2,00,000" is about something else; a fee or a batch is never let off this way.
    const elsewhere = conversion.test(sentence) || general.test(plain) && !sells.test(plain);
    for (const token of money) {
      const [value] = figuresIn(token.replace(/\/-/, ""));
      const scale = /lakh/i.test(token) ? 1e5 : /crore/i.test(token) ? 1e7 : /thousand|\dk$/i.test(token) ? 1e3 : 1;
      if (!elsewhere && !theirs && value !== undefined && !seen(value) && !seen(value * scale) && (known.unknown.includes(value) ||
        // The records check reads 2000 as a year; marked as money here, it is an amount.
        value >= 1900 && value < 2100)) refuse(token);
    }
    const person = you.test(said) || namedResult.test(said) || known.people.some(n => sentence.includes(n));
    if (!theirs && (person || resultWords.test(said))) for (const m of said.matchAll(result)) {
      const numbers = m[0].match(/\d+(?:\.\d+)?/g)!.map(Number);
      if (numbers.some(n => !seen(n)) && !advice.test(said)) refuse(m[0]);
    }
    // A bare headcount is the centre's only beside one of its batches.
    for (const m of said.matchAll(headcount)) if ((m[1] || /\bbatch|बैच/i.test(said)) && !seen(Number(m[1] ?? m[2]))) refuse(m[1] ?? m[2]);
    for (const m of sentence.matchAll(honorific)) {
      const name = m[1] ?? m[2];
      if (!greeting.has(name) && !lower.includes(name.toLowerCase())) refuse(m[0]);
    }
    for (const name of known.people) if (sentence.includes(name) && !lower.includes(name.toLowerCase())) refuse(name);
  }
  return out;
}

/** True when a reply with figures in it states none of them as a fact: all are teaching. */
export function onlyTeaching(reply: string) {
  return sentencesWithRole(reply).every(s => s.teaching || !/\d/.test(s.text));
}
