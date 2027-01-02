// Figures written as words (English, Hindi or Hinglish) or in Devanagari, turned into digits so they are checked like any other. Used on file text,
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
  sau: 100, hazar: 1e3, hazaar: 1e3, hajar: 1e3, karod: 1e7, [plain("सौ")]: 100, [plain("हज़ार")]: 1e3, [plain("लाख")]: 1e5, [plain("करोड़")]: 1e7 };
// Hindi in Roman letters, in its usual spellings.
const roman = (list: string) => Object.fromEntries(list.split(" ").flatMap(pair => { const [words, n] = pair.split("="); return words.split("/").map(w => [w, Number(n)]); }));
const hinglish: Record<string, number> = roman("ek=1 paanch/panch=5 chhe=6 saat=7 aath=8 gyarah=11 barah=12 terah=13 chaudah=14 pandrah=15 solah=16 satrah=17 atharah=18 unnis=19 " +
  "ikkis/ikkees/ikis=21 baees/baaees=22 teis/teees/teyis=23 chaubis/chobis/chaubees=24 pachis/pachees/pacchis/pachchis=25 chabbis/chhabbis/chhabbees=26 " +
  "sattais/sattaees/sattaais=27 atthais/atthaais/athais=28 untis/unatis/untees=29 ikattis/ikatees/iktis=31 battis/battees=32 tentis/taintis/taitis/tetis=33 " +
  "chautis/chautees/chauntis=34 paintis/paitis/paintees/paintis=35 chattis/chhattis/chattees=36 saintis/saintees/setis=37 adtis/adtees/artis=38 untalis/untaalis/untalees=39 " +
  "chalis/chaalis/chalees/chaalees=40 iktalis/iktalees/iktaalis=41 bayalis/bayalees=42 tentalis/taintalis/tetalis=43 chawalis/chauvalis/chavalis=44 " +
  "paintalis/paintalees=45 chiyalis/chhiyalis/chiyalees=46 saintalis/saintalees=47 adtalis/adtalees=48 unchas/unanchas/unnchas=49 pachas/pachaas=50 " +
  "ikyavan/ikyawan/ikkyavan=51 bavan/bawan=52 tirpan/tirepan/trepan=53 chauvan/chauwan/chauban=54 pachpan/pachapan=55 chappan/chhappan=56 " +
  "sattavan/satavan/sattawan=57 atthavan/athavan/atthawan=58 unsath/unsaath=59 iksath/iksaath=61 basath/baasath=62 tirsath/tirasath=63 chausath/chaunsath=64 " +
  "painsath/paisath=65 chiyasath/chhiyasath=66 sadsath/sarsath/sadasath=67 adsath/arsath=68 unhattar=69 ikhattar/ikahattar=71 bahattar/bahatar=72 " +
  "tihattar=73 chauhattar=74 pachattar/pachhattar=75 chihattar/chhihattar=76 satattar/sathattar=77 athattar/athhattar=78 unasi/unyasi/unaasi=79 " +
  "ikyasi/ikyaasi=81 bayasi/bayaasi=82 tirasi/tiraasi=83 chaurasi/chauraasi=84 pachasi/pachaasi=85 chiyasi/chhiyasi=86 sattasi/sataasi=87 " +
  "athasi/atthasi/athaasi=88 navasi/nawasi=89 nabbe/nabbay/nabbey=90 ikyanve/ikyanwe=91 banve/baanve/bayanve/banwe=92 tiranve/tiranwe=93 chauranve/chauranwe=94 " +
  "pachanve/pachanwe/pichanve=95 chiyanve/chhiyanve=96 sattanve/sattaanve=97 atthanve/athanve/atthaanve=98 ninyanve/ninyanwe/ninanve/ninnyanve=99");
// Also a surname, a name or a place ("Abdul Sattar", "Assi ghat"): read only before a scale or a thing that is counted.
const alsoNames: Record<string, number> = roman("bais=22 sattar=70 assi/assee=80");
const counted = /^(?:rupaye|rupay|rupaiye|rupees?|students?|bachche|bacche|bachchon|seats?|saal|pratishat|percent|shikshak|teachers?)$/;
// These are also English or other Hindi words ("how do students", "saath" meaning with), so they count only beside a thousand, lakh or crore.
const shared: Record<string, number> = roman("do=2 teen=3 char/chaar=4 che=6 nau=9 das=10 bara=12 bees=20 tees=30 saath=60 so=100");
// Halves and quarters: डेढ़ and ढाई are numbers, सवा, साढ़े and पौने move the number after them.
const halves: Record<string, number> = { [plain("डेढ़")]: 1.5, dedh: 1.5, [plain("ढाई")]: 2.5, dhai: 2.5 };
const moves: Record<string, number> = { [plain("सवा")]: 0.25, sawa: 0.25, [plain("साढ़े")]: 0.5, sadhe: 0.5, saadhe: 0.5, [plain("पौने")]: -0.25, paune: -0.25 };
const numberWord = (w: string) => en[w] ?? hi[w] ?? halves[w] ?? hinglish[w];
const word = /(?<![\p{L}\p{M}\d])[\p{L}\p{M}]+(?![\p{L}\p{M}\d])/gu;

/** The text with digits for number words and Devanagari digits, and "%" for प्रतिशत. `at(i)` is where character i came from. */
export function inDigits(source: string) {
  const text = source.replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966));
  const edits: { from: number; to: number; put: string }[] = [];
  let run: { from: number; to: number; total: number; part: number; move: number; units: boolean; words: string[] } | undefined;
  const close = () => {
    // A lone "one" or "thousand" is ordinary English, not a figure.
    if (run && run.units && !(run.words.length === 1 && ["one", "ek", plain("एक")].includes(run.words[0])))
      edits.push({ from: run.from, to: run.to, put: String(Math.round((run.total + run.part) * 100) / 100) });
    run = undefined;
  };
  const words = Array.from(text.matchAll(word), m => ({ w: plain(m[0].toLowerCase()), from: m.index, to: m.index + m[0].length }));
  const joined = (i: number) => words[i + 1] && /^[\s-]*$/.test(text.slice(words[i].to, words[i + 1].from));
  // A shared word is a number only when a scale follows it, directly or after सौ / sau.
  const beforeScale = (i: number): boolean => joined(i) && (scales[words[i + 1].w] >= 100 || words[i + 1].w in shared && beforeScale(i + 1));
  for (const [i, { w, from, to }] of words.entries()) {
    if (run && !/^[\s-]*$/.test(text.slice(run.to, from))) close();
    const n = numberWord(w) ?? (w in shared && beforeScale(i) ? shared[w] : w in alsoNames && (beforeScale(i) || joined(i) && counted.test(words[i + 1].w)) ? alsoNames[w] : undefined), scale = scales[w];
    const move = joined(i) && (numberWord(words[i + 1].w) !== undefined || scales[words[i + 1].w] !== undefined) ? moves[w] : undefined;
    if (n !== undefined || scale !== undefined || move !== undefined) {
      // "सौ" alone is a hundred; "a thousand thanks" is not a figure.
      run ??= { from, to, total: 0, part: 0, move: 0, units: w === plain("सौ") || w === "sau" || w === "dozen", words: [] };
      if (move !== undefined) run.move = move;
      else if (n !== undefined) { run.part += n + run.move; run.move = 0; run.units = true; }
      else {
        // "sawa lakh" is one and a quarter lakh.
        if (run.move) { run.part = 1 + run.move; run.move = 0; run.units = true; }
        if (scale === 100 || scale === 12) run.part = (run.part || 1) * scale;
        else { run.total += (run.part || 1) * scale; run.part = 0; }
      }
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
