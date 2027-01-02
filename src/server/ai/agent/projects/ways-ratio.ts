// Two more ways of asking every type of ratio and average question, in English and in Hindi.
import { gcd, inr, mixed, people, rupees, HINDI_NAMES, type Maker, type Rand } from "./puzzles";
import { q } from "./ways-work";

const who = (r: Rand, n: number, hi: boolean) => people(r, n).map((p) => (hi ? HINDI_NAMES[p] : p));
const ratio = (...parts: number[]) => {
  const g = parts.reduce((a, b) => gcd(a, b));
  return parts.map((p) => p / g).join(" : ");
};
const coprime = (r: Rand, lo = 2, hi = 5, gap = 4) => {
  for (;;) {
    const a = r.int(lo, hi),
      b = a + r.int(1, gap);
    if (gcd(a, b) === 1) return [a, b];
  }
};

const share: Maker[][] = [
  [
    (r, hi) => {
      const [X, Y] = who(r, 2, hi),
        [a, b] = coprime(r),
        u = r.pick([100, 150, 200, 250, 400]);
      return q(
        hi ? `कुछ रुपये ${X} और ${Y} में ${a} : ${b} के अनुपात में बाँटे गए। ${X} को ${rupees(a * u)} मिले। कुल कितने रुपये बाँटे गए?` : `A sum is divided between ${X} and ${Y} in the ratio ${a} : ${b}. ${X} gets ${rupees(a * u)}. What was the sum?`,
        rupees((a + b) * u),
        [rupees((a * u * (a + b)) / b), rupees(b * u), rupees(2 * a * u)],
        hi ? [`${X} के ${a} भाग = ${rupees(a * u)}, इसलिए एक भाग = ${rupees(u)}।`, `कुल = ${a + b} × ${rupees(u)} = ${rupees((a + b) * u)}।`] : [`${a} parts = ${rupees(a * u)}, so one part = ${rupees(u)}.`, `Sum = ${a + b} × ${rupees(u)} = ${rupees((a + b) * u)}.`],
      );
    },
    (r, hi) => {
      const names = who(r, 3, hi),
        parts = r.pick([[2, 3, 5], [3, 4, 7], [4, 5, 9], [3, 5, 7], [2, 5, 8]]),
        u = r.pick([120, 150, 200, 300]),
        S = parts[0] + parts[1] + parts[2];
      return q(
        hi ? `तालिका के भागों के अनुसार ${rupees(S * u)} बाँटे गए। ${names[2]} को ${names[0]} से कितने रुपये अधिक मिले?` : `${rupees(S * u)} is divided in the parts shown in the table. How much more than ${names[0]} does ${names[2]} get?`,
        rupees((parts[2] - parts[0]) * u),
        [rupees(parts[2] * u), rupees(parts[0] * u), rupees((S * u) / 3)],
        hi ? [`कुल भाग = ${S}; एक भाग = ${rupees(u)}।`, `अंतर = (${parts[2]} − ${parts[0]}) × ${rupees(u)} = ${rupees((parts[2] - parts[0]) * u)}।`] : [`Parts in all = ${S}; one part = ${rupees(u)}.`, `Difference = (${parts[2]} − ${parts[0]}) × ${rupees(u)} = ${rupees((parts[2] - parts[0]) * u)}.`],
        hi ? ["नाम", "भाग"] : ["Name", "Parts"],
        names.map((n, i) => [n, parts[i]]),
      );
    },
  ],
  [
    (r, hi) => {
      const [X, Y] = who(r, 2, hi),
        [a, b] = coprime(r, 3, 7),
        u = r.pick([150, 200, 250, 300]);
      return q(
        hi ? `${rupees((a + b) * u)} को ${X} और ${Y} में ${a} : ${b} के अनुपात में बाँटा गया। ${Y} को ${X} से कितने रुपये अधिक मिले?` : `${rupees((a + b) * u)} is divided between ${X} and ${Y} in the ratio ${a} : ${b}. By how much is ${Y}'s share more than ${X}'s?`,
        rupees((b - a) * u),
        [rupees(b * u), rupees(u), rupees(a * u)],
        hi ? [`एक भाग = ${rupees((a + b) * u)} ÷ ${a + b} = ${rupees(u)}।`, `अंतर = ${b - a} भाग = ${rupees((b - a) * u)}।`] : [`One part = ${rupees((a + b) * u)} ÷ ${a + b} = ${rupees(u)}.`, `Difference = ${b - a} parts = ${rupees((b - a) * u)}.`],
      );
    },
    (r, hi) => {
      const [X, Y] = who(r, 2, hi),
        [a, b] = coprime(r, 3, 7),
        u = r.pick([120, 150, 250, 400]),
        gap = (b - a) * u;
      return q(
        hi ? `${X} और ${Y} की बचत का अनुपात ${a} : ${b} है। ${Y} की बचत ${X} से ${rupees(gap)} अधिक है। ${X} की बचत कितनी है?` : `The savings of ${X} and ${Y} are in the ratio ${a} : ${b}. ${Y} saves ${rupees(gap)} more than ${X}. How much does ${X} save?`,
        rupees(a * u),
        [rupees(b * u), rupees(Math.round((gap * a) / (a + b))), rupees(gap)],
        hi ? [`अंतर ${b - a} भाग = ${rupees(gap)}, इसलिए एक भाग = ${rupees(u)}।`, `${X} = ${a} × ${rupees(u)} = ${rupees(a * u)}।`] : [`${b - a} parts = ${rupees(gap)}, so one part = ${rupees(u)}.`, `${X} saves ${a} × ${rupees(u)} = ${rupees(a * u)}.`],
      );
    },
  ],
  [
    (r, hi) => {
      const [A, B, C] = who(r, 3, hi),
        [a, b] = coprime(r),
        [c, d] = coprime(r);
      if (a === c && b === d) return null;
      return q(
        hi ? `${A} : ${B} = ${a} : ${b} और ${B} : ${C} = ${c} : ${d} है। ${A} : ${C} क्या होगा?` : `${A} : ${B} = ${a} : ${b} and ${B} : ${C} = ${c} : ${d}. What is ${A} : ${C}?`,
        ratio(a * c, b * d),
        [ratio(a, d), ratio(a * d, b * c), ratio(a + c, b + d)],
        hi ? [`${A}/${C} = ${a}/${b} × ${c}/${d} = ${a * c}/${b * d}।`, `अनुपात = ${ratio(a * c, b * d)}।`] : [`${A}/${C} = ${a}/${b} × ${c}/${d} = ${a * c}/${b * d}.`, `So the ratio is ${ratio(a * c, b * d)}.`],
      );
    },
    (r, hi) => {
      const [A, B, C] = who(r, 3, hi),
        [a, b] = coprime(r, 2, 4, 2),
        [c, d] = coprime(r, 2, 5, 3),
        g = gcd(gcd(a * c, b * c), b * d),
        p = [(a * c) / g, (b * c) / g, (b * d) / g],
        u = r.pick([50, 100, 150, 200]),
        S = p[0] + p[1] + p[2];
      return q(
        hi ? `एक रकम ऐसे बाँटी गई कि ${A} : ${B} = ${a} : ${b} और ${B} : ${C} = ${c} : ${d} रहा। ${C} को ${rupees(p[2] * u)} मिले। कुल रकम कितनी थी?` : `A sum is shared so that ${A} : ${B} = ${a} : ${b} and ${B} : ${C} = ${c} : ${d}. ${C} gets ${rupees(p[2] * u)}. What was the whole sum?`,
        rupees(S * u),
        [rupees(Math.round((p[2] * u * (a + b + d)) / d)), rupees(3 * p[2] * u), rupees(Math.round((p[2] * u * S) / p[1]))],
        hi ? [`${B} को बराबर करने पर ${A} : ${B} : ${C} = ${p.join(" : ")}।`, `एक भाग = ${rupees(p[2] * u)} ÷ ${p[2]} = ${rupees(u)}।`, `कुल = ${S} × ${rupees(u)} = ${rupees(S * u)}।`] : [`Making ${B} equal: ${A} : ${B} : ${C} = ${p.join(" : ")}.`, `One part = ${rupees(p[2] * u)} ÷ ${p[2]} = ${rupees(u)}.`, `Sum = ${S} × ${rupees(u)} = ${rupees(S * u)}.`],
      );
    },
  ],
  [
    (r, hi) => {
      const [A, B, C] = who(r, 3, hi),
        k = r.pick([[2, 3, 4], [3, 4, 6], [2, 3, 5], [4, 5, 6], [3, 5, 6], [2, 5, 6]]),
        L = k.reduce((x, y) => (x * y) / gcd(x, y)),
        p = k.map((x) => L / x);
      return q(
        hi ? `यदि ${k[0]} × ${A} का हिस्सा = ${k[1]} × ${B} का हिस्सा = ${k[2]} × ${C} का हिस्सा है, तो ${A} : ${B} : ${C} क्या है?` : `If ${k[0]} × ${A}'s share = ${k[1]} × ${B}'s share = ${k[2]} × ${C}'s share, what is ${A} : ${B} : ${C}?`,
        ratio(...p),
        [ratio(...k), ratio(k[2], k[1], k[0]), ratio(p[0], p[2], p[1])],
        hi ? [`तीनों गुणनफल बराबर हैं, इसलिए हिस्से 1/${k[0]} : 1/${k[1]} : 1/${k[2]} में हैं।`, `${L} से गुणा करने पर ${ratio(...p)}।`] : [`The three products are equal, so the shares are as 1/${k[0]} : 1/${k[1]} : 1/${k[2]}.`, `Multiplying by ${L}: ${ratio(...p)}.`],
      );
    },
    (r, hi) => {
      const names = who(r, 3, hi),
        k = r.pick([[2, 3, 4], [3, 4, 6], [2, 3, 5], [4, 5, 6], [3, 5, 6]]),
        L = k.reduce((x, y) => (x * y) / gcd(x, y)),
        p = k.map((x) => L / x),
        u = r.pick([50, 100, 120, 200]),
        S = p[0] + p[1] + p[2],
        x = p[1] * u;
      return q(
        hi ? `तीन मित्रों में रकम ऐसे बाँटी गई कि ${names[0]} के हिस्से का ${k[0]} गुना, ${names[1]} के हिस्से का ${k[1]} गुना और ${names[2]} के हिस्से का ${k[2]} गुना बराबर है। ${names[1]} को ${rupees(x)} मिले। कुल रकम कितनी थी?` : `A sum is shared among three friends so that ${k[0]} times ${names[0]}'s share, ${k[1]} times ${names[1]}'s share and ${k[2]} times ${names[2]}'s share are equal. ${names[1]} gets ${rupees(x)}. What was the sum?`,
        rupees(S * u),
        [rupees(Math.round((x * (k[0] + k[1] + k[2])) / k[1])), rupees(3 * x), rupees(Math.round((x * S) / p[0]))],
        hi ? [`हिस्से ${ratio(...p)} में हैं।`, `${names[1]} के ${p[1]} भाग = ${rupees(x)}, एक भाग = ${rupees(u)}।`, `कुल = ${S} × ${rupees(u)} = ${rupees(S * u)}।`] : [`The shares are as ${ratio(...p)}.`, `${p[1]} parts = ${rupees(x)}, so one part = ${rupees(u)}.`, `Sum = ${S} × ${rupees(u)} = ${rupees(S * u)}.`],
      );
    },
  ],
  [
    (r, hi) => {
      const [a, b, c] = r.mix([2, 3, 4, 5]).slice(0, 3),
        k = r.pick([10, 12, 15, 20, 25, 30]),
        value = (a + 2 * b + 5 * c) * k;
      return q(
        hi ? `एक गुल्लक में ₹1, ₹2 और ₹5 के सिक्के ${a} : ${b} : ${c} के अनुपात में हैं। ₹5 के सिक्के ${c * k} हैं। गुल्लक में कुल कितने रुपये हैं?` : `A money box holds ₹1, ₹2 and ₹5 coins in the ratio ${a} : ${b} : ${c}. There are ${c * k} coins of ₹5. How much money is in the box?`,
        rupees(value),
        [rupees((a + b + c) * k), rupees((5 * a + 2 * b + c) * k), rupees(8 * c * k)],
        hi ? [`${c} भाग = ${c * k} सिक्के, इसलिए एक भाग = ${k}।`, `सिक्के ${a * k}, ${b * k}, ${c * k} हैं।`, `कुल = ${a * k} + 2 × ${b * k} + 5 × ${c * k} = ${inr(value)} रुपये।`] : [`${c} parts = ${c * k} coins, so one part = ${k}.`, `The coins are ${a * k}, ${b * k} and ${c * k}.`, `Value = ${a * k} + 2 × ${b * k} + 5 × ${c * k} = ${rupees(value)}.`],
      );
    },
    (r, hi) => {
      const [a, b, c] = r.mix([2, 3, 4, 5]).slice(0, 3),
        k = r.pick([10, 12, 15, 20, 25]),
        n = (a + b + c) * k,
        value = (a + 2 * b + 5 * c) * k;
      return q(
        hi ? `एक डिब्बे में कुल ${n} सिक्के हैं, जिनका अनुपात तालिका में है। सिक्कों का कुल मूल्य कितना है?` : `A box holds ${n} coins in all, in the ratio shown in the table. What are the coins worth together?`,
        rupees(value),
        [rupees(Math.round((8 * n) / 3)), rupees((5 * a + 2 * b + c) * k), rupees(n)],
        hi ? [`एक भाग = ${n} ÷ ${a + b + c} = ${k} सिक्के।`, `कुल मूल्य = ${a * k} + 2 × ${b * k} + 5 × ${c * k} = ${inr(value)} रुपये।`] : [`One part = ${n} ÷ ${a + b + c} = ${k} coins.`, `Value = ${a * k} + 2 × ${b * k} + 5 × ${c * k} = ${rupees(value)}.`],
        hi ? ["सिक्का", "अनुपात के भाग"] : ["Coin", "Parts"],
        [["₹1", a], ["₹2", b], ["₹5", c]],
      );
    },
  ],
];

/** a:b becomes c:d when n is taken from each: n = k(ad − bc)/(d − c) */
const LESS = [[3, 4, 2, 3], [5, 6, 4, 5], [4, 5, 3, 4], [5, 7, 2, 3], [7, 9, 3, 4]];
/** a:b becomes c:d when n is added to each: n = k(bc − ad)/(d − c) */
const MORE = [[2, 3, 3, 4], [3, 5, 2, 3], [4, 7, 2, 3], [3, 4, 4, 5], [5, 8, 2, 3]];

const change: Maker[][] = [
  [
    (r, hi) => {
      const [a, b] = coprime(r),
        u = r.int(5, 12),
        G = b * u;
      return q(
        hi ? `एक कक्षा में लड़कों और लड़कियों का अनुपात ${a} : ${b} है और लड़कियाँ ${G} हैं। कक्षा में कुल कितने विद्यार्थी हैं?` : `Boys and girls in a class are in the ratio ${a} : ${b}, and there are ${G} girls. How many students are there in all?`,
        String((a + b) * u),
        [String(Math.round((G * (a + b)) / a)), String(a * u), String(G + a)],
        hi ? [`${b} भाग = ${G}, इसलिए एक भाग = ${u}।`, `कुल = ${a + b} × ${u} = ${(a + b) * u}।`] : [`${b} parts = ${G}, so one part = ${u}.`, `Total = ${a + b} × ${u} = ${(a + b) * u}.`],
      );
    },
    (r, hi) => {
      const [a, b] = coprime(r, 3, 6),
        u = r.int(4, 11),
        x = (b - a) * u;
      return q(
        hi ? `एक विद्यालय की सभा में लड़कों और लड़कियों का अनुपात ${a} : ${b} है। लड़कियाँ लड़कों से ${x} अधिक हैं। लड़कियाँ कितनी हैं?` : `At a school assembly boys and girls are in the ratio ${a} : ${b}. The girls are ${x} more than the boys. How many girls are there?`,
        String(b * u),
        [String(a * u), String(x * b), String((a + b) * u)],
        hi ? [`अंतर ${b - a} भाग = ${x}, इसलिए एक भाग = ${u}।`, `लड़कियाँ = ${b} × ${u} = ${b * u}।`] : [`${b - a} parts = ${x}, so one part = ${u}.`, `Girls = ${b} × ${u} = ${b * u}.`],
      );
    },
  ],
  [
    (r, hi) => {
      const [a, b, c, d] = r.pick(LESS),
        k = (d - c) * r.int(3, 12),
        n = (k * (a * d - b * c)) / (d - c);
      return q(
        hi ? `दो संख्याओं का अनुपात ${a} : ${b} है। दोनों में से ${n} घटाने पर अनुपात ${c} : ${d} हो जाता है। छोटी संख्या क्या है?` : `Two numbers are in the ratio ${a} : ${b}. When ${n} is taken from each, the ratio becomes ${c} : ${d}. What is the smaller number?`,
        String(a * k),
        [String(b * k), String(a * n), String(c * n)],
        hi ? [`संख्याएँ ${a}k और ${b}k मानें: (${a}k − ${n})/(${b}k − ${n}) = ${c}/${d}।`, `तिरछा गुणा करने पर k = ${k}।`, `छोटी संख्या = ${a} × ${k} = ${a * k}।`] : [`Let them be ${a}k and ${b}k: (${a}k − ${n})/(${b}k − ${n}) = ${c}/${d}.`, `Cross multiplying gives k = ${k}.`, `Smaller number = ${a} × ${k} = ${a * k}.`],
      );
    },
    (r, hi) => {
      const [a, b, c, d] = r.pick(MORE),
        k = (d - c) * r.int(3, 12),
        n = (k * (b * c - a * d)) / (d - c);
      return q(
        hi ? `दो संख्याओं का अनुपात ${a} : ${b} है। दोनों में ${n} जोड़ने पर अनुपात ${c} : ${d} हो जाता है। मूल संख्याओं का योग क्या है?` : `Two numbers are in the ratio ${a} : ${b}. Adding ${n} to each makes the ratio ${c} : ${d}. What is the sum of the original numbers?`,
        String((a + b) * k),
        [String((a + b) * n), String((c + d) * k), String(b * k)],
        hi ? [`(${a}k + ${n})/(${b}k + ${n}) = ${c}/${d}, तिरछा गुणा करने पर k = ${k}।`, `योग = (${a} + ${b}) × ${k} = ${(a + b) * k}।`] : [`(${a}k + ${n})/(${b}k + ${n}) = ${c}/${d}; cross multiplying gives k = ${k}.`, `Sum = (${a} + ${b}) × ${k} = ${(a + b) * k}.`],
      );
    },
  ],
  [
    (r, hi) => {
      const [X, Y] = who(r, 2, hi),
        [a, b, c, d] = r.pick(LESS),
        k = (d - c) * r.int(4, 9),
        n = (k * (a * d - b * c)) / (d - c);
      if (a * k - n < 3 || b * k > 60) return null;
      return q(
        hi ? `${X} और ${Y} की वर्तमान आयु का अनुपात ${a} : ${b} है। ${n} वर्ष पहले यह अनुपात ${c} : ${d} था। ${X} की वर्तमान आयु क्या है?` : `The present ages of ${X} and ${Y} are in the ratio ${a} : ${b}. ${n} years ago the ratio was ${c} : ${d}. What is ${X}'s present age?`,
        a * k + (hi ? " वर्ष" : " years"),
        [b * k + (hi ? " वर्ष" : " years"), c * k + (hi ? " वर्ष" : " years"), a * k - n + (hi ? " वर्ष" : " years")],
        hi ? [`आयु ${a}k और ${b}k: (${a}k − ${n})/(${b}k − ${n}) = ${c}/${d}।`, `हल करने पर k = ${k}, इसलिए ${X} = ${a * k} वर्ष।`] : [`Ages ${a}k and ${b}k: (${a}k − ${n})/(${b}k − ${n}) = ${c}/${d}.`, `So k = ${k} and ${X} is ${a * k} years old.`],
      );
    },
    (r, hi) => {
      const [X, Y] = who(r, 2, hi),
        [a, b, c, d] = r.pick(MORE),
        k = (d - c) * r.int(3, 9),
        n = (k * (b * c - a * d)) / (d - c);
      if (n < 2 || b * k > 60) return null;
      const now = (a + b) * k,
        unit = hi ? " वर्ष" : " years";
      return q(
        hi ? `${X} और ${Y} की आयु का अनुपात अभी ${a} : ${b} है और ${n} वर्ष बाद ${c} : ${d} होगा। ${n} वर्ष बाद दोनों की आयु का योग क्या होगा?` : `The ages of ${X} and ${Y} are now in the ratio ${a} : ${b}, and after ${n} years they will be in the ratio ${c} : ${d}. What will their ages add up to after ${n} years?`,
        now + 2 * n + unit,
        [now + unit, now + n + unit, b * k + n + unit],
        hi ? [`(${a}k + ${n})/(${b}k + ${n}) = ${c}/${d} से k = ${k}।`, `अभी योग ${now} वर्ष; ${n} वर्ष बाद ${now} + 2 × ${n} = ${now + 2 * n} वर्ष।`] : [`(${a}k + ${n})/(${b}k + ${n}) = ${c}/${d} gives k = ${k}.`, `Now they add up to ${now}; after ${n} years ${now} + 2 × ${n} = ${now + 2 * n} years.`],
      );
    },
  ],
  [
    (r, hi) => {
      const [a, b, c, d] = r.pick([[4, 1, 3, 2], [3, 1, 2, 1], [5, 1, 3, 1], [7, 2, 7, 5], [5, 2, 5, 4]]),
        u = c * r.int(2, 9),
        x = (u * (a * d - b * c)) / c;
      if (!Number.isInteger(x)) return null;
      const unit = hi ? " लीटर" : " litres";
      return q(
        hi ? `एक मिश्रण में दूध और पानी का अनुपात ${a} : ${b} है। ${x} लीटर पानी मिलाने पर अनुपात ${c} : ${d} हो जाता है। शुरू में मिश्रण कितने लीटर था?` : `Milk and water in a mixture are in the ratio ${a} : ${b}. After ${x} litres of water is added, the ratio becomes ${c} : ${d}. How many litres of mixture were there at first?`,
        (a + b) * u + unit,
        [a * u + unit, (a + b) * x + unit, (c + d) * u + unit],
        hi ? [`दूध ${a}u नहीं बदलता; नया पानी = ${a}u × ${d}/${c}।`, `${b}u + ${x} = ${a}u × ${d}/${c} से u = ${u}।`, `शुरू में ${a + b} × ${u} = ${(a + b) * u} लीटर।`] : [`The milk, ${a}u, does not change, so the new water is ${a}u × ${d}/${c}.`, `${b}u + ${x} = ${a}u × ${d}/${c} gives u = ${u}.`, `At first ${a + b} × ${u} = ${(a + b) * u} litres.`],
      );
    },
    (r, hi) => {
      const [a, b] = r.pick([[4, 1], [3, 1], [5, 2], [7, 3], [5, 1]]),
        u = r.int(4, 12),
        M = a * u,
        W = b * u,
        x = r.int(2, 5) * b;
      return q(
        hi ? `एक बर्तन के मिश्रण की मात्रा तालिका में है। ${x} लीटर पानी और मिलाने पर दूध और पानी का अनुपात क्या होगा?` : `The table shows what is in a can. After ${x} more litres of water is added, what is the ratio of milk to water?`,
        ratio(M, W + x),
        [ratio(M + x, W), ratio(M + x, W + x), ratio(M, x)],
        hi ? [`दूध ${M} लीटर ही रहेगा; पानी ${W} + ${x} = ${W + x} लीटर।`, `अनुपात = ${ratio(M, W + x)}।`] : [`Milk stays ${M} litres; water becomes ${W} + ${x} = ${W + x} litres.`, `Ratio = ${ratio(M, W + x)}.`],
        hi ? ["पदार्थ", "लीटर"] : ["In the can", "Litres"],
        [[hi ? "दूध" : "Milk", M], [hi ? "पानी" : "Water", W]],
      );
    },
  ],
  [
    (r, hi) => {
      const [p, s2] = who(r, 2, hi),
        [a, b, c, d] = r.pick([[5, 4, 3, 2], [7, 5, 3, 2], [4, 3, 3, 2], [6, 5, 4, 3]]),
        s = r.pick([2000, 3000, 4000, 5000, 6000]),
        k = (s * (d - c)) / (a * d - b * c),
        m = (s * (b - a)) / (a * d - b * c);
      return q(
        hi ? `${p} और ${s2} की आय का अनुपात ${a} : ${b} और खर्च का अनुपात ${c} : ${d} है। दोनों ${rupees(s)} बचाते हैं। ${s2} का खर्च कितना है?` : `The incomes of ${p} and ${s2} are in the ratio ${a} : ${b} and their spending in the ratio ${c} : ${d}. Each saves ${rupees(s)}. How much does ${s2} spend?`,
        rupees(d * m),
        [rupees(c * m), rupees(b * k), rupees(d * s)],
        hi ? [`आय ${a}k, ${b}k और खर्च ${c}m, ${d}m मानें।`, `${a}k − ${c}m = ${s} और ${b}k − ${d}m = ${s} से m = ${m}।`, `${s2} का खर्च = ${d} × ${m} = ${rupees(d * m)}।`] : [`Let incomes be ${a}k, ${b}k and spending ${c}m, ${d}m.`, `${a}k − ${c}m = ${s} and ${b}k − ${d}m = ${s} give m = ${m}.`, `${s2} spends ${d} × ${m} = ${rupees(d * m)}.`],
      );
    },
    (r, hi) => {
      const [p, s2] = who(r, 2, hi),
        [a, b, c, d] = r.pick([[5, 4, 3, 2], [7, 5, 3, 2], [4, 3, 3, 2], [6, 5, 4, 3]]),
        s = r.pick([2000, 3000, 4000, 5000, 6000]),
        k = (s * (d - c)) / (a * d - b * c),
        m = (s * (b - a)) / (a * d - b * c);
      return q(
        hi ? `${p} और ${s2} की आय ${a} : ${b} के अनुपात में और खर्च ${c} : ${d} के अनुपात में है। हर एक की बचत ${rupees(s)} है। दोनों की कुल आय कितनी है?` : `${p} and ${s2} earn in the ratio ${a} : ${b} and spend in the ratio ${c} : ${d}, and each of them saves ${rupees(s)}. What do they earn together?`,
        rupees((a + b) * k),
        [rupees((c + d) * m), rupees((a + b) * s), rupees(a * k)],
        hi ? [`${a}k − ${c}m = ${s} और ${b}k − ${d}m = ${s} से k = ${k}।`, `कुल आय = (${a} + ${b}) × ${k} = ${rupees((a + b) * k)}।`] : [`${a}k − ${c}m = ${s} and ${b}k − ${d}m = ${s} give k = ${k}.`, `Together they earn (${a} + ${b}) × ${k} = ${rupees((a + b) * k)}.`],
      );
    },
  ],
];

const sum = (l: number[]) => l.reduce((a, b) => a + b, 0);
const sales = (r: Rand, n: number, mean: number) => {
  const list = Array.from({ length: n - 1 }, () => mean + r.int(-9, 9));
  return [...list, n * mean - sum(list)];
};
const DAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];
const DIN = ["सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार"];
const kg = (hi: boolean) => (hi ? " किग्रा" : " kg");
const yr = (hi: boolean) => (hi ? " वर्ष" : " years");

const basic: Maker[][] = [
  [
    (r, hi) => {
      const mean = r.int(30, 70),
        v = sales(r, 5, mean),
        first = v.slice(0, 4);
      return q(
        hi ? `एक दुकान की पाँच दिनों की औसत बिक्री ${mean} पैकेट है। पहले चार दिनों में ${first.join(", ")} पैकेट बिके। पाँचवें दिन कितने पैकेट बिके?` : `A shop's average sale over five days was ${mean} packets. On the first four days it sold ${first.join(", ")} packets. How many did it sell on the fifth day?`,
        String(v[4]),
        [String(mean), mixed(sum(first), 4), String(Math.abs(sum(first) - 4 * mean) || 4 * mean)],
        hi ? [`पाँच दिनों का कुल = 5 × ${mean} = ${5 * mean}।`, `पाँचवाँ दिन = ${5 * mean} − ${sum(first)} = ${v[4]}।`] : [`Total of five days = 5 × ${mean} = ${5 * mean}.`, `Fifth day = ${5 * mean} − ${sum(first)} = ${v[4]}.`],
      );
    },
    (r, hi) => {
      const mean = r.int(30, 60),
        v = sales(r, 5, mean),
        T = mean + r.int(1, 5),
        need = 6 * T - sum(v);
      return q(
        hi ? `तालिका में पाँच दिनों की बिक्री है। छठे दिन कितने पैकेट बिकें कि छह दिनों का औसत ${T} हो जाए?` : `The table shows five days' sales. How many packets must be sold on the sixth day for the six-day average to be ${T}?`,
        String(need),
        [String(T), mixed(sum(v) + T, 6), String(Math.abs(5 * T - sum(v)))],
        hi ? [`पाँच दिनों का कुल = ${sum(v)}।`, `छह दिनों का कुल चाहिए 6 × ${T} = ${6 * T}।`, `छठे दिन = ${6 * T} − ${sum(v)} = ${need}।`] : [`Five days add up to ${sum(v)}.`, `Six days must add up to 6 × ${T} = ${6 * T}.`, `Sixth day = ${6 * T} − ${sum(v)} = ${need}.`],
        hi ? ["दिन", "पैकेट"] : ["Day", "Packets"],
        v.map((n, i) => [hi ? DIN[i] : DAY[i], n]),
      );
    },
  ],
  [
    (r, hi) => {
      const n = r.int(6, 12),
        m = r.int(25, 60),
        c = r.pick([1, 2, 3]),
        x = m - (n - 1) * c;
      if (x < 2) return null;
      return q(
        hi ? `${n} संख्याओं का औसत ${m} है। इनमें से संख्या ${x} हटा दी जाती है। बाकी संख्याओं का औसत क्या होगा?` : `The average of ${n} numbers is ${m}. The number ${x} is removed from them. What is the average of the rest?`,
        String(m + c),
        [String(m), mixed(n * m - x, n), mixed(n * m + x, n + 1)],
        hi ? [`पुराना कुल = ${n} × ${m} = ${n * m}।`, `बाकी का कुल = ${n * m} − ${x} = ${n * m - x}।`, `औसत = ${n * m - x} ÷ ${n - 1} = ${m + c}।`] : [`Old total = ${n} × ${m} = ${n * m}.`, `Total of the rest = ${n * m} − ${x} = ${n * m - x}.`, `Average = ${n * m - x} ÷ ${n - 1} = ${m + c}.`],
      );
    },
    (r, hi) => {
      const n = r.int(6, 12),
        m = r.int(30, 60),
        c = r.pick([1, 2, 3]),
        x = m - (n - 1) * c;
      if (x < 2) return null;
      return q(
        hi ? `${n} संख्याओं का औसत ${m} है। एक संख्या हटाने पर बाकी का औसत ${m + c} हो जाता है। हटाई गई संख्या मूल औसत से कितनी कम थी?` : `The average of ${n} numbers is ${m}. When one of them is removed the average of the rest is ${m + c}. By how much was the removed number below the first average?`,
        String((n - 1) * c),
        [String(c), String(n * c), String(x)],
        hi ? [`हटाई गई संख्या = ${n} × ${m} − ${n - 1} × ${m + c} = ${x}।`, `अंतर = ${m} − ${x} = ${(n - 1) * c}।`] : [`Removed number = ${n} × ${m} − ${n - 1} × ${m + c} = ${x}.`, `Below the average by ${m} − ${x} = ${(n - 1) * c}.`],
      );
    },
  ],
  [
    (r, hi) => {
      const a = r.pick([20, 24, 30, 36]),
        b = r.pick([12, 18, 24, 30]),
        x = r.int(40, 60),
        gap = (a + b) / gcd(a, b),
        y = x + gap * r.pick([1, 2]),
        z = (a * x + b * y) / (a + b);
      if (a === b || !Number.isInteger(z)) return null;
      return q(
        hi ? `एक वर्ग के ${a} विद्यार्थियों का औसत अंक ${x} है और दूसरे वर्ग का ${y}। दोनों वर्गों का मिला हुआ औसत ${z} है। दूसरे वर्ग में कितने विद्यार्थी हैं?` : `${a} students of one section average ${x} marks and the students of another average ${y}. All of them together average ${z}. How many students are in the second section?`,
        String(b),
        [mixed(a * (y - z), z - x), String(a + b), String(z - x)],
        hi ? [`पहले वर्ग की कमी = ${a} × (${z} − ${x}) = ${a * (z - x)}।`, `यही दूसरे की बढ़त है: संख्या × (${y} − ${z}) = ${a * (z - x)}।`, `संख्या = ${b}।`] : [`The first section is short by ${a} × (${z} − ${x}) = ${a * (z - x)}.`, `The second makes it up: number × (${y} − ${z}) = ${a * (z - x)}.`, `So the number is ${b}.`],
      );
    },
    (r, hi) => {
      const n = r.pick([[20, 30, 10], [30, 20, 10], [25, 15, 10], [40, 25, 15]]),
        base = r.int(45, 65),
        avg = [base, base + r.pick([5, 10]), base + r.pick([12, 15, 20])],
        total = sum(n.map((v, i) => v * avg[i]));
      return q(
        hi ? `तीन वर्गों के विद्यार्थी और औसत अंक तालिका में हैं। तीनों वर्गों का मिला हुआ औसत क्या है?` : `The table shows three sections of a class. What is the average mark of all the students together?`,
        mixed(total, sum(n)),
        [mixed(sum(avg), 3), mixed(total, 100), mixed(sum(n.map((v, i) => v * avg[2 - i])), sum(n))],
        hi ? [`अंकों का कुल = ${n.map((v, i) => v + " × " + avg[i]).join(" + ")} = ${total}।`, `औसत = ${total} ÷ ${sum(n)} = ${mixed(total, sum(n))}।`] : [`Total marks = ${n.map((v, i) => v + " × " + avg[i]).join(" + ")} = ${total}.`, `Average = ${total} ÷ ${sum(n)} = ${mixed(total, sum(n))}.`],
        hi ? ["वर्ग", "विद्यार्थी", "औसत अंक"] : ["Section", "Students", "Average"],
        n.map((v, i) => [["A", "B", "C"][i], v, avg[i]]),
      );
    },
  ],
  [
    (r, hi) => {
      const k = r.int(4, 7),
        n = 2 * k - 1,
        all = r.int(30, 60),
        first = all + r.int(-4, 4),
        last = all + r.int(-4, 6),
        mid = k * (first + last) - n * all;
      if (mid < 5 || mid > 99 || first === last) return null;
      return q(
        hi ? `${n} संख्याओं में पहली ${k} का औसत ${first} और आखिरी ${k} का औसत ${last} है। ${k}वीं संख्या ${mid} है। सभी संख्याओं का औसत क्या है?` : `There are ${n} numbers. The first ${k} average ${first}, the last ${k} average ${last}, and number ${k} in the list is ${mid}. What is the average of all of them?`,
        String(all),
        [mixed(first + last, 2), mixed(k * (first + last), n), mixed(k * (first + last) + mid, n)],
        hi ? [`दोनों कुल = ${k} × ${first} + ${k} × ${last} = ${k * (first + last)}।`, `${k}वीं संख्या दो बार गिनी गई: कुल = ${k * (first + last)} − ${mid} = ${n * all}।`, `औसत = ${n * all} ÷ ${n} = ${all}।`] : [`The two totals add up to ${k * (first + last)}.`, `Number ${k} is counted twice: total of all = ${k * (first + last)} − ${mid} = ${n * all}.`, `Average = ${n * all} ÷ ${n} = ${all}.`],
      );
    },
    (r, hi) => {
      const k = r.int(4, 7),
        n = 2 * k - 1,
        all = r.int(30, 60),
        first = all + r.int(-4, 4),
        last = all + r.int(-4, 6),
        mid = k * (first + last) - n * all;
      if (mid < 5 || mid > 99 || first === last || first === all) return null;
      return q(
        hi ? `${n} संख्याओं का औसत ${all} है। पहली ${k} संख्याओं का औसत ${first} है और ${k}वीं संख्या ${mid} है। आखिरी ${k} संख्याओं का औसत क्या है?` : `The average of ${n} numbers is ${all}. The first ${k} of them average ${first}, and number ${k} in the list is ${mid}. What do the last ${k} average?`,
        String(last),
        [String(2 * all - first), String(all), mixed(n * all - k * first, k)],
        hi ? [`कुल = ${n} × ${all} = ${n * all}।`, `आखिरी ${k} का कुल = ${n * all} − ${k} × ${first} + ${mid} = ${k * last}।`, `औसत = ${k * last} ÷ ${k} = ${last}।`] : [`Total = ${n} × ${all} = ${n * all}.`, `Last ${k} = ${n * all} − ${k} × ${first} + ${mid} = ${k * last}.`, `Their average = ${k * last} ÷ ${k} = ${last}.`],
      );
    },
  ],
  [
    (r, hi) => {
      const n = r.int(19, 39),
        m = r.int(12, 17),
        rise = r.pick([1, 2]),
        T = m + (n + 1) * rise;
      // A teacher is of working age.
      if (T > 58) return null;
      return q(
        hi ? `${n} विद्यार्थियों की औसत आयु ${m} वर्ष है। ${T} वर्ष के शिक्षक को जोड़ने पर औसत आयु कितनी होगी?` : `The average age of ${n} students is ${m} years. What is the average when their teacher, aged ${T}, is included?`,
        m + rise + yr(hi),
        [mixed(m + T, 2) + yr(hi), mixed(m * n + T - m, n) + yr(hi), m + yr(hi)],
        hi ? [`नया कुल = ${n} × ${m} + ${T} = ${n * m + T}।`, `औसत = ${n * m + T} ÷ ${n + 1} = ${m + rise} वर्ष।`] : [`New total = ${n} × ${m} + ${T} = ${n * m + T}.`, `Average = ${n * m + T} ÷ ${n + 1} = ${m + rise} years.`],
      );
    },
    (r, hi) => {
      const n = r.int(19, 39),
        m = r.int(12, 17),
        rise = r.pick([1, 2]),
        T = m + (n + 1) * rise;
      // A teacher is of working age.
      if (T > 58) return null;
      return q(
        hi ? `एक कक्षा के विद्यार्थियों की औसत आयु ${m} वर्ष है। ${T} वर्ष के शिक्षक को जोड़ने पर औसत ${rise} वर्ष बढ़ जाता है। कक्षा में कितने विद्यार्थी हैं?` : `The students of a class average ${m} years of age. Including their teacher, aged ${T}, raises the average by ${rise} year${rise > 1 ? "s" : ""}. How many students are there?`,
        String(n),
        [String(n + 1), String(T - m), String(mixed(T, rise))],
        hi ? [`शिक्षक की आयु = नया औसत + विद्यार्थियों की संख्या × वृद्धि।`, `${T} = ${m + rise} + संख्या × ${rise}, इसलिए संख्या = ${n}।`] : [`Teacher's age = new average + number of students × rise.`, `${T} = ${m + rise} + number × ${rise}, so the number is ${n}.`],
      );
    },
  ],
];

const moved: Maker[][] = [
  [
    (r, hi) => {
      const n = r.int(6, 12),
        rise = r.pick([1, 2, 3]),
        old = r.int(45, 70),
        W = old + n * rise;
      return q(
        hi ? `${n} लोगों के समूह में एक व्यक्ति की जगह ${W} किग्रा का नया व्यक्ति आता है और औसत वज़न ${rise} किग्रा बढ़ जाता है। जाने वाले का वज़न कितना था?` : `In a group of ${n} people one person is replaced by a newcomer weighing ${W} kg, and the average weight rises by ${rise} kg. What did the person who left weigh?`,
        old + kg(hi),
        [W - rise + kg(hi), W + n * rise + kg(hi), W - (n - 1) * rise + kg(hi)],
        hi ? [`कुल वज़न ${n} × ${rise} = ${n * rise} किग्रा बढ़ा।`, `जाने वाला = ${W} − ${n * rise} = ${old} किग्रा।`] : [`The total rose by ${n} × ${rise} = ${n * rise} kg.`, `The person who left weighed ${W} − ${n * rise} = ${old} kg.`],
      );
    },
    (r, hi) => {
      const n = r.int(6, 12),
        old = r.int(45, 65),
        W = old + r.int(7, 30);
      return q(
        hi ? `${n} लोगों के समूह में ${old} किग्रा के व्यक्ति की जगह ${W} किग्रा का व्यक्ति आता है। औसत वज़न कितना बढ़ेगा?` : `In a group of ${n} people, a person of ${old} kg is replaced by one of ${W} kg. By how much does the average weight rise?`,
        mixed(W - old, n) + kg(hi),
        [W - old + kg(hi), mixed(W - old, n - 1) + kg(hi), mixed(W + old, 2 * n) + kg(hi)],
        hi ? [`कुल में वृद्धि = ${W} − ${old} = ${W - old} किग्रा।`, `औसत में वृद्धि = ${W - old} ÷ ${n} = ${mixed(W - old, n)} किग्रा।`] : [`The total rises by ${W} − ${old} = ${W - old} kg.`, `The average rises by ${W - old} ÷ ${n} = ${mixed(W - old, n)} kg.`],
      );
    },
  ],
  [
    (r, hi) => {
      const [X] = who(r, 1, hi),
        n = r.int(8, 20),
        x = r.int(25, 45),
        rise = r.pick([2, 3, 4]),
        S = x + n * rise;
      return q(
        hi ? `${n - 1} पारियों के बाद ${X} का औसत ${x} रन है। ${n}वीं पारी में ${X} ने ${S} रन बनाए। अब औसत कितना है?` : `After ${n - 1} innings ${X}'s average is ${x} runs. In innings number ${n}, ${X} scores ${S}. What is the average now?`,
        String(x + rise),
        [mixed(x + S, 2), mixed(x * n + S, n), mixed((n - 1) * x + S, n - 1)],
        hi ? [`कुल रन = ${n - 1} × ${x} + ${S} = ${(n - 1) * x + S}।`, `औसत = ${(n - 1) * x + S} ÷ ${n} = ${x + rise}।`] : [`Runs in all = ${n - 1} × ${x} + ${S} = ${(n - 1) * x + S}.`, `Average = ${(n - 1) * x + S} ÷ ${n} = ${x + rise}.`],
      );
    },
    (r, hi) => {
      const [X] = who(r, 1, hi),
        n = r.int(8, 20),
        x = r.int(25, 45),
        rise = r.pick([2, 3, 4]),
        S = x + n * rise;
      return q(
        hi ? `${n - 1} पारियों के बाद ${X} का औसत ${x} रन है। औसत ${rise} रन बढ़ाने के लिए ${n}वीं पारी में कितने रन चाहिए?` : `${X} averages ${x} runs after ${n - 1} innings. How many runs are needed in innings number ${n} to raise the average by ${rise}?`,
        String(S),
        [String(x + rise), String(x + (n - 1) * rise), String(n * rise)],
        hi ? [`नया कुल = ${n} × ${x + rise} = ${n * (x + rise)}।`, `चाहिए = ${n * (x + rise)} − ${(n - 1) * x} = ${S}।`] : [`New total = ${n} × ${x + rise} = ${n * (x + rise)}.`, `Runs needed = ${n * (x + rise)} − ${(n - 1) * x} = ${S}.`],
      );
    },
  ],
  [
    (r, hi) => {
      const n = r.pick([20, 25, 30, 40]),
        m = r.int(45, 70),
        wrong = r.int(30, 60),
        right = wrong + r.pick([5, 10, 15, 20, 25]);
      return q(
        hi ? `${n} विद्यार्थियों का औसत अंक ${m} निकाला गया, पर एक विद्यार्थी के ${right} अंक गलती से ${wrong} लिख दिए गए थे। अंकों का सही कुल कितना है?` : `The average mark of ${n} students was worked out as ${m}, but one student's ${right} had been entered as ${wrong}. What is the correct total of the marks?`,
        String(n * m + right - wrong),
        [String(n * m), String(n * m + wrong - right), String(n * m + right)],
        hi ? [`गलत कुल = ${n} × ${m} = ${n * m}।`, `सही कुल = ${n * m} − ${wrong} + ${right} = ${n * m + right - wrong}।`] : [`Wrong total = ${n} × ${m} = ${n * m}.`, `Correct total = ${n * m} − ${wrong} + ${right} = ${n * m + right - wrong}.`],
      );
    },
    (r, hi) => {
      const [A, B] = who(r, 2, hi),
        n = r.pick([20, 25, 30, 40]),
        m = r.int(45, 70),
        w1 = r.int(30, 50),
        w2 = r.int(51, 70),
        d1 = r.pick([10, 15, 20]),
        d2 = r.pick([5, 10, 25]),
        total = n * m + d1 + d2;
      return q(
        hi ? `${n} विद्यार्थियों का औसत अंक ${m} निकाला गया। बाद में तालिका की दो गलतियाँ मिलीं। सही औसत क्या है?` : `The average mark of ${n} students came to ${m}. The two mistakes in the table were found later. What is the correct average?`,
        mixed(total, n),
        [String(m + d1 + d2), mixed(n * m + d1, n), mixed(n * m - d1 - d2, n)],
        hi ? [`कुल में कुल सुधार = ${d1} + ${d2} = ${d1 + d2}।`, `सही औसत = ${m} + ${d1 + d2} ÷ ${n} = ${mixed(total, n)}।`] : [`The total is short by ${d1} + ${d2} = ${d1 + d2}.`, `Correct average = ${m} + ${d1 + d2} ÷ ${n} = ${mixed(total, n)}.`],
        hi ? ["विद्यार्थी", "लिखा गया", "सही अंक"] : ["Student", "Entered", "Correct"],
        [[A, w1, w1 + d1], [B, w2, w2 + d2]],
      );
    },
  ],
  [
    (r, hi) => {
      const n = r.int(9, 15),
        m = r.int(24, 30),
        fall = r.pick([1]),
        A = m - (n + 1) * fall;
      if (A < 8) return null;
      return q(
        hi ? `${n} खिलाड़ियों की औसत आयु ${m} वर्ष है। ${A} वर्ष का एक नया खिलाड़ी आता है। औसत आयु कितनी घटेगी?` : `${n} players average ${m} years of age. A new player aged ${A} joins them. By how much does the average age fall?`,
        fall + (hi ? " वर्ष" : " year"),
        [mixed(m - A, n) + yr(hi), m - A + yr(hi), mixed(m - A, 2) + yr(hi)],
        hi ? [`नया कुल = ${n} × ${m} + ${A} = ${n * m + A}।`, `नया औसत = ${n * m + A} ÷ ${n + 1} = ${m - fall}, यानी ${fall} वर्ष कम।`] : [`New total = ${n} × ${m} + ${A} = ${n * m + A}.`, `New average = ${n * m + A} ÷ ${n + 1} = ${m - fall}, so it falls by ${fall}.`],
      );
    },
    (r, hi) => {
      const n = r.int(8, 14),
        m = r.int(40, 55),
        fall = r.pick([1, 2]),
        A = m - (n + 1) * fall;
      if (A < 8) return null;
      return q(
        hi ? `एक समूह की औसत आयु ${m} वर्ष थी। ${A} वर्ष के एक नए सदस्य के आने पर औसत ${m - fall} वर्ष रह गया। पहले समूह में कितने सदस्य थे?` : `A group averaged ${m} years of age. When a new member aged ${A} joined, the average became ${m - fall} years. How many members were there before?`,
        String(n),
        [String(n + 1), mixed(m, fall), String(m - A)],
        hi ? [`पुराना कुल ${m}n, नया कुल ${m - fall} × (n + 1)।`, `${m}n + ${A} = ${m - fall} × (n + 1) से n = ${n}।`] : [`Old total ${m}n, new total ${m - fall} × (n + 1).`, `${m}n + ${A} = ${m - fall} × (n + 1) gives n = ${n}.`],
      );
    },
  ],
  [
    (r, hi) => {
      const m = r.pick([5, 6, 8, 10]),
        n = r.pick([20, 24, 30, 40]),
        a = r.int(12, 18),
        b = a + r.pick([10, 12, 15, 20]),
        total = (m * b + n * a) * 1000;
      if (total % (m + n)) return null;
      return q(
        hi ? `एक दफ़्तर के ${m} अधिकारियों का औसत वेतन ${rupees(b * 1000)} और बाकी ${n} कर्मचारियों का ${rupees(a * 1000)} है। सबका औसत वेतन कितना है?` : `In an office ${m} officers average ${rupees(b * 1000)} and the other ${n} workers average ${rupees(a * 1000)}. What does everyone average together?`,
        rupees(total / (m + n)),
        [rupees(((a + b) * 1000) / 2), rupees(Math.round(((m * a + n * b) * 1000) / (m + n))), rupees(Math.round(total / n))],
        hi ? [`कुल वेतन = ${m} × ${b * 1000} + ${n} × ${a * 1000} = ${inr(total)} रुपये।`, `औसत = ${inr(total)} ÷ ${m + n} = ${rupees(total / (m + n))}।`] : [`Total pay = ${m} × ${b * 1000} + ${n} × ${a * 1000} = ${rupees(total)}.`, `Average = ${rupees(total)} ÷ ${m + n} = ${rupees(total / (m + n))}.`],
      );
    },
    (r, hi) => {
      const m = r.pick([5, 6, 8, 10]),
        n = r.pick([20, 24, 30, 40]),
        a = r.int(12, 18),
        b = a + r.pick([10, 12, 15, 20]),
        total = m * b + n * a;
      if (total % (m + n)) return null;
      const o = total / (m + n);
      return q(
        hi ? `एक दफ़्तर के सब लोगों का औसत वेतन ${rupees(o * 1000)} है। ${n} कर्मचारियों का औसत ${rupees(a * 1000)} है। बाकी ${m} अधिकारियों का औसत वेतन कितना है?` : `Everyone in an office averages ${rupees(o * 1000)}. The ${n} workers average ${rupees(a * 1000)}. What do the other ${m} people, the officers, average?`,
        rupees(b * 1000),
        [rupees((2 * o - a) * 1000), rupees((o + m) * 1000), rupees(Math.round((o * (m + n) - a * n) * 1000 / n))],
        hi ? [`कुल = ${m + n} × ${o * 1000} = ${inr((m + n) * o * 1000)} रुपये।`, `अधिकारी = ${inr((m + n) * o * 1000)} − ${n} × ${a * 1000} = ${inr(m * b * 1000)} रुपये।`, `औसत = ${inr(m * b * 1000)} ÷ ${m} = ${rupees(b * 1000)}।`] : [`Total pay = ${m + n} × ${o * 1000} = ${rupees((m + n) * o * 1000)}.`, `Officers together = ${rupees((m + n) * o * 1000)} − ${n} × ${a * 1000} = ${rupees(m * b * 1000)}.`, `Their average = ${rupees(m * b * 1000)} ÷ ${m} = ${rupees(b * 1000)}.`],
      );
    },
  ],
];

export const RATIO = { "ratio-share": share, "ratio-change": change, "average-basic": basic, "average-change": moved };
