// Figures written as words or in Devanagari, turned into digits so they are checked like any other. Used on file text,
// and on what was typed or read only to find the figures in it.
const en: Record<string, number> = Object.fromEntries("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen"
  .split(" ").map((w, i) => [w, i]));
"twenty thirty forty fifty sixty seventy eighty ninety".split(" ").forEach((w, i) => en[w] = (i + 2) * 10);
const plain = (w: string) => w.normalize("NFD").replaceAll("़", "").replaceAll("ँ", "ं");
const hi: Record<string, number> = Object.fromEntries(("शून्य एक दो तीन चार पांच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस " +
  "बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस " +
  "चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ " +
  "साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी " +
  "अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे")
  .split(" ").map((w, i) => [plain(w), i]));
const scales: Record<string, number> = { hundred: 100, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, million: 1e6, dozen: 12,
  [plain("सौ")]: 100, [plain("हज़ार")]: 1e3, [plain("लाख")]: 1e5, [plain("करोड़")]: 1e7 };
const numberWord = (w: string) => en[w] ?? hi[w];
const word = /(?<![\p{L}\p{M}\d])[\p{L}\p{M}]+(?![\p{L}\p{M}\d])/gu;

/** The text with digits for number words and Devanagari digits, and "%" for प्रतिशत. `at(i)` is where character i came from. */
export function inDigits(source: string) {
  const text = source.replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966));
  const edits: { from: number; to: number; put: string }[] = [];
  let run: { from: number; to: number; total: number; part: number; units: boolean; words: string[] } | undefined;
  const close = () => {
    // A lone "one" or "thousand" is ordinary English, not a figure.
    if (run && run.units && !(run.words.length === 1 && ["one", plain("एक")].includes(run.words[0])))
      edits.push({ from: run.from, to: run.to, put: String(run.total + run.part) });
    run = undefined;
  };
  for (const m of text.matchAll(word)) {
    const w = plain(m[0].toLowerCase()), from = m.index, to = from + m[0].length;
    if (run && !/^[\s-]*$/.test(text.slice(run.to, from))) close();
    const n = numberWord(w), scale = scales[w];
    if (n !== undefined || scale !== undefined) {
      // "सौ" alone is a hundred; "a thousand thanks" is not a figure.
      run ??= { from, to, total: 0, part: 0, units: w === plain("सौ") || w === "dozen", words: [] };
      if (n !== undefined) { run.part += n; run.units = true; }
      else if (scale === 100 || scale === 12) run.part = (run.part || 1) * scale;
      else { run.total += (run.part || 1) * scale; run.part = 0; }
      run.to = to;
      run.words.push(w);
    } else if (!(run && w === "and")) {
      close();
      if (w === plain("प्रतिशत") || w === plain("फीसदी") || w === "pratishat" || w === "feesadi") edits.push({ from, to, put: "%" });
    }
  }
  close();
  let out = "", done = 0;
  const map: number[] = [];
  const keep = (to: number) => { for (; done < to; done++) { map.push(done); out += text[done]; } };
  for (const e of edits) {
    keep(e.from);
    for (let i = 0; i < e.put.length; i++) map.push(i === e.put.length - 1 ? e.to - 1 : e.from);
    out += e.put;
    done = e.to;
  }
  keep(text.length);
  return { text: out, /** the original words behind out.slice(a, b) */ original: (a: number, b: number) => source.slice(map[a], map[b - 1] + 1) };
}
