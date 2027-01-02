// Four more ways of asking every type of percentage and profit question (these topics are often ordered in large
// numbers), and two more for simple interest. Every wrong option is what a named mistake gives.
import { inr, mixed, people, rupees, type Maker, type Rand } from "./puzzles";
import { q } from "./ways-work";

const pc = (n: number, d = 1) => mixed(n, d) + "%";
const rs = (n: number) => rupees(Math.round(n * 100) / 100);
const ITEMS = ["a ceiling fan", "a mixer", "a school bag", "a wall clock", "a study table", "a bicycle", "a water filter", "a pair of shoes"];
const item = (r: Rand) => r.pick(ITEMS);
const round = (r: Rand) => 100 * r.int(6, 40);
const whole = (...v: number[]) => v.every((x) => Math.abs(x - Math.round(x)) < 1e-9);

const change: Maker[][] = [
  [
    (r) => {
      const P = round(r),
        p = r.pick([5, 8, 12, 15, 20, 25]),
        Q = (P * (100 + p)) / 100,
        d = Q - P;
      if (!whole(Q)) return null;
      return q(`The price of ${item(r)} rises from ${rs(P)} to ${rs(Q)}. By what percent has it risen?`, pc(p), [pc(d * 100, Q), pc(d), pc(Q * 100, P)], [`Increase = ${rs(Q)} − ${rs(P)} = ${rs(d)}.`, `Percent of the old price = ${d} × 100 ÷ ${P} = ${p}%.`]);
    },
    (r) => {
      const P = round(r),
        p = r.pick([5, 10, 20, 25]),
        N = (P * (100 + p)) / 100;
      if (!whole(N)) return null;
      return q(`After a rise of ${p}%, ${item(r)} costs ${rs(N)}. What did it cost before the rise?`, rs(P), [rs((N * (100 - p)) / 100), rs(N - p), rs((N * (100 + p)) / 100)], [`${rs(N)} is ${100 + p}% of the old price.`, `Old price = ${N} × 100/${100 + p} = ${rs(P)}.`]);
    },
    (r) => {
      const a = round(r),
        b = round(r),
        p = r.pick([10, 20]),
        s = r.pick([5, 30]),
        N = (a * (100 + p) + b * (100 + s)) / 100;
      if (a === b || !whole(N)) return null;
      return q(`The table shows two prices and how much each has risen. What must now be paid for one of each?`, rs(N), [rs(((a + b) * (200 + p + s)) / 200), rs(((a + b) * (100 + p + s)) / 100), rs(((a + b) * (100 + p)) / 100)], [`Fan: ${a} × ${100 + p}/100 = ${rs((a * (100 + p)) / 100)}.`, `Mixer: ${b} × ${100 + s}/100 = ${rs((b * (100 + s)) / 100)}.`, `Together ${rs(N)}.`], ["Item", "Old price", "Rise"], [["Fan", rs(a), p + "%"], ["Mixer", rs(b), s + "%"]]);
    },
    (r) => {
      const P = round(r),
        p = r.pick([5, 8, 12, 15, 25]),
        N = (P * (100 - p)) / 100;
      if (!whole(N)) return null;
      return q(`The price of ${item(r)} is ${rs(P)}. It is reduced by ${p}%. What is the new price?`, rs(N), [rs((P * (100 + p)) / 100), rs(P - p), rs((P * p) / 100)], [`Reduction = ${p}% of ${rs(P)} = ${rs(P - N)}.`, `New price = ${rs(P)} − ${rs(P - N)} = ${rs(N)}.`]);
    },
  ],
  [
    (r) => {
      const P = 100 * r.int(10, 60),
        a = r.pick([10, 20, 25, 40]),
        b = r.pick([10, 15, 20]),
        N = (P * (100 + a) * (100 - b)) / 10000;
      if (!whole(N)) return null;
      return q(`${item(r).replace(/^a/, "A")} priced ${rs(P)} is marked up by ${a}% and then sold at ${b}% off the new price. What is it sold for?`, rs(N), [rs((P * (100 + a - b)) / 100), rs((P * (100 + a)) / 100 - (P * b) / 100), rs((P * (100 + a)) / 100)], [`After the rise: ${rs((P * (100 + a)) / 100)}.`, `${b}% off that: ${rs(N)}.`]);
    },
    (r) => {
      const a = r.pick([10, 20, 25, 30, 40]),
        b = r.pick([10, 20, 30, 50]),
        net = a + b + (a * b) / 100;
      return q(`The price of sugar rises by ${a}% and a month later by another ${b}%. By what percent has it risen in all?`, pc(net * 100, 100), [pc(a + b), pc(a + b - (a * b) / 100), pc((a + b) / 2)], [`Factors: ${100 + a}/100 × ${100 + b}/100.`, `Net rise = ${a} + ${b} + ${a} × ${b}/100 = ${net}%.`]);
    },
    (r) => {
      const [up, d] = r.pick([[25, 20], [50, 20], [25, 12], [40, 25], [60, 25], [20, 10], [50, 30]]),
        g = ((100 + up) * (100 - d)) / 100 - 100;
      return q(`A price is raised by ${up}%. What discount on the raised price leaves it ${pc(g * 100, 100)} above the first price?`, pc(d), [pc(up - g), pc(up), pc(g)], [`Take the first price as 100: raised price ${100 + up}, wanted price ${100 + g}.`, `Discount = ${up - g} on ${100 + up}, which is ${d}%.`]);
    },
    (r) => {
      const P = 1000 * r.int(12, 60),
        a = r.pick([10, 20]),
        b = r.pick([10, 15, 25]),
        N = (P * (100 - a) * (100 + b)) / 10000,
        [x] = people(r, 1);
      return q(`${x}'s changes of pay are shown in the table. The pay to begin with was ${rs(P)}. What is it now?`, rs(N), [rs((P * (100 - a + b)) / 100), rs((P * (100 + b)) / 100 - (P * a) / 100), rs((P * (100 - a)) / 100)], [`After the cut: ${rs((P * (100 - a)) / 100)}.`, `${b}% more of that: ${rs(N)}.`], ["Year", "Change"], [["First", a + "% cut"], ["Second", b + "% rise"]]);
    },
  ],
  [
    (r) => {
      const P = 1000 * r.int(5, 40),
        a = r.pick([10, 20, 25]),
        b = r.pick([5, 10, 20]),
        N = (P * (100 + a) * (100 + b)) / 10000;
      return q(`A salary went up by ${a}% and then by ${b}% of the new amount. It is now ${rs(N)}. What was it at first?`, rs(P), [rs(Math.round((N * (100 - a - b)) / 100)), rs(Math.round((N * 100) / (100 + a + b))), rs(Math.round((N * (100 - a) * (100 - b)) / 10000))], [`Factors: ${100 + a}/100 and ${100 + b}/100.`, `First salary = ${N} × 100/${100 + b} × 100/${100 + a} = ${rs(P)}.`]);
    },
    (r) => {
      const P = 1000 * r.int(4, 30),
        a = r.pick([10, 20, 25]),
        b = r.pick([10, 20]),
        M = (P * (100 + a)) / 100,
        N = (M * (100 - b)) / 100;
      return q(`A rent was raised by ${a}% and later lowered by ${b}% of the raised amount. It is now ${rs(N)}. What was the rent just after the rise?`, rs(M), [rs(P), rs((N * (100 + b)) / 100), rs(Math.round((N * 100) / (100 + a)))], [`${rs(N)} is ${100 - b}% of the raised rent.`, `Raised rent = ${N} × 100/${100 - b} = ${rs(M)}.`]);
    },
    (r) => {
      const P = 400 * r.int(5, 40),
        // Never 20: that would cancel the rise and print the answer in the question.
        b = r.pick([10, 30]),
        N = (P * 125 * (100 - b)) / 10000;
      if (!whole(N)) return null;
      return q(`A price first rose by one fourth and then fell by ${b}%. It is now ${rs(N)}. What was it to begin with?`, rs(P), [rs(Math.round((N * 100) / (125 - b))), rs(Math.round((N * (100 + b) * 3) / 400)), rs(Math.round((N * 4) / 5))], [`A rise of one fourth is a factor of 5/4; a fall of ${b}% is ${100 - b}/100.`, `First price = ${N} ÷ (5/4 × ${100 - b}/100) = ${rs(P)}.`]);
    },
    (r) => {
      const P = 100 * r.int(10, 80),
        a = r.pick([20, 25, 30, 50]),
        b = r.pick([10, 20]),
        N = (P * (100 + a) * (100 - b)) / 10000,
        d = N - P;
      if (d <= 0 || !whole(N)) return null;
      return q(`A price was raised by ${a}% and then lowered by ${b}%. It is now ${rs(d)} more than at first. What was the first price?`, rs(P), [rs(Math.round((d * 100) / (a - b))), rs(Math.round((d * 100) / a)), rs(N)], [`Net factor = ${100 + a}/100 × ${100 - b}/100, a rise of ${(d * 100) / P}%.`, `So ${(d * 100) / P}% of the first price = ${rs(d)}, and the price = ${rs(P)}.`]);
    },
  ],
  [
    (r) => {
      const p = r.pick([10, 20, 25, 30, 40, 50, 60]);
      return q(`The price of tomatoes falls by ${p}%. By what percent must it now rise to return to the old price?`, pc(100 * p, 100 - p), [pc(p), pc(100 * p, 100 + p), pc(100 - p)], [`Take the old price as 100: it is now ${100 - p}.`, `Rise needed = ${p} on ${100 - p} = ${pc(100 * p, 100 - p)}.`]);
    },
    (r) => {
      const p = r.pick([10, 20, 25, 30, 50, 60]);
      return q(`The price of cooking oil rises by ${p}%. By what percent must a family use less of it so that its spending on oil does not change?`, pc(100 * p, 100 + p), [pc(p), pc(100 * p, 100 - p), pc(p, 2)], [`Spending = price × quantity. The price becomes ${100 + p}/100 times.`, `Quantity must become 100/${100 + p} times, a cut of ${pc(100 * p, 100 + p)}.`]);
    },
    (r) => {
      const A = 20 * r.int(4, 30),
        p = r.pick([20, 25, 50, 60]),
        B = (A * (100 + p)) / 100;
      return q(`A ticket that cost ${rs(A)} now costs ${rs(B)}. By what percent must the new fare be cut to bring back the old one?`, pc(100 * p, 100 + p), [pc(p), pc((B - A) * 100, 2 * A), pc(A * 100, B)], [`Cut needed = ${rs(B - A)} on the new fare of ${rs(B)}.`, `= ${B - A} × 100 ÷ ${B} = ${pc(100 * p, 100 + p)}.`]);
    },
    (r) => {
      const P = round(r),
        p = r.pick([10, 20, 25, 50]),
        N = (P * (100 + p)) / 100;
      if (!whole(N)) return null;
      return q(`A price rose by ${p}% and reached ${rs(N)}. By how many rupees must it now fall to return to the old price?`, rs(N - P), [rs((N * p) / 100), rs(P), rs(N - (N * (100 - p)) / 100 + p)], [`Old price = ${N} × 100/${100 + p} = ${rs(P)}.`, `Fall needed = ${rs(N)} − ${rs(P)} = ${rs(N - P)}.`]);
    },
  ],
  [
    (r) => {
      const P = 1000 * r.int(20, 90),
        a = r.pick([5, 10, 20]),
        b = r.pick([5, 10, 25]),
        N = (P * (100 + a) * (100 + b)) / 10000;
      return q(`A town grew by ${a}% in one year and by ${b}% in the next, and now has ${inr(N)} people. How many did it have two years ago?`, inr(P), [inr(Math.round((N * (100 - a - b)) / 100)), inr(Math.round((N * 100) / (100 + a + b))), inr(Math.round((N * (100 - a) * (100 - b)) / 10000))], [`${inr(N)} = first number × ${100 + a}/100 × ${100 + b}/100.`, `First number = ${inr(P)}.`]);
    },
    (r) => {
      const P = 1000 * r.int(20, 90),
        a = r.pick([10, 20, 25]),
        b = r.pick([5, 10, 20]),
        N = (P * (100 + a) * (100 - b)) / 10000;
      return q(`A village had ${inr(P)} people. The number rose by ${a}% in the first year and fell by ${b}% in the second. How many live there now?`, inr(N), [inr((P * (100 + a - b)) / 100), inr((P * (100 + a) * (100 + b)) / 10000), inr((P * (100 + a)) / 100)], [`After year one: ${inr((P * (100 + a)) / 100)}.`, `${b}% less of that: ${inr(N)}.`]);
    },
    (r) => {
      const P = 1000 * r.int(20, 90),
        a = r.pick([5, 10, 20]),
        b = r.pick([5, 10, 25]),
        N = (P * (100 + a) * (100 + b)) / 10000;
      return q(`A library had ${inr(P)} members. The number grew by ${a}% in the first year and ${b}% in the second. How many members were added in the two years together?`, inr(N - P), [inr((P * (a + b)) / 100), inr((P * b) / 100), inr(N)], [`Members after two years = ${inr(N)}.`, `Added = ${inr(N)} − ${inr(P)} = ${inr(N - P)}.`]);
    },
    (r) => {
      const P = 1000 * r.int(20, 90),
        a = r.pick([10, 20, 25]),
        b = r.pick([5, 10, 15, 20]),
        M = (P * (100 + a)) / 100,
        N = (M * (100 + b)) / 100;
      return q(`The table shows a town's population. It grew by ${a}% in the first year. At what percent did it grow in the second year?`, pc(b), [pc((N - M) * 100, P), pc((N - P) * 100, P), pc((N - M) * 100, N)], [`After the first year: ${inr(P)} × ${100 + a}/100 = ${inr(M)}.`, `Second year's growth = ${inr(N - M)} on ${inr(M)} = ${b}%.`], ["Time", "People"], [["At first", inr(P)], ["After two years", inr(N)]]);
    },
  ],
];

const compare: Maker[][] = [
  [
    (r) => {
      const [x, y] = people(r, 2),
        p = r.pick([10, 20, 25, 40, 50]);
      return q(`${x} earns ${p}% less than ${y}. By what percent does ${y} earn more than ${x}?`, pc(100 * p, 100 - p), [pc(p), pc(100 * p, 100 + p), pc(100 - p)], [`Take ${y} as 100: ${x} is ${100 - p}.`, `${y} is ${p} more on ${100 - p}: ${pc(100 * p, 100 - p)}.`]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        p = r.pick([20, 25, 50]),
        Y = 600 * r.int(20, 60),
        X = (Y * (100 + p)) / 100;
      return q(`${x} earns ${rs(X)} a month, which is ${p}% more than ${y} earns. What does ${y} earn?`, rs(Y), [rs((X * (100 - p)) / 100), rs(X - (Y * p) / 200), rs((X * (100 + p)) / 100)], [`${x}'s pay is ${100 + p}% of ${y}'s.`, `${y} = ${X} × 100/${100 + p} = ${rs(Y)}.`]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = r.pick([[3, 4], [4, 5], [2, 5], [5, 8], [3, 5], [7, 10]]);
      return q(`The incomes of ${x} and ${y} are in the ratio ${a} : ${b}. By what percent is ${x}'s income less than ${y}'s?`, pc((b - a) * 100, b), [pc((b - a) * 100, a), pc(a * 100, b), pc((b - a) * 10)], [`Difference = ${b} − ${a} = ${b - a} parts.`, `Measured on ${y}'s ${b} parts: ${pc((b - a) * 100, b)}.`]);
    },
    (r) => {
      const [x, y, z] = people(r, 3),
        a = r.pick([20, 35, 44, 50]),
        b = r.pick([25, 60, 80]);
      return q(`${x} earns ${a}% more than ${y}, and ${z} earns ${b}% more than ${y}. ${x}'s pay is what percent of ${z}'s?`, pc((100 + a) * 100, 100 + b), [pc(a * 100, b), pc((100 + b) * 100, 100 + a), pc(100 + a - b)], [`Take ${y} as 100: ${x} = ${100 + a}, ${z} = ${100 + b}.`, `${x} as a percent of ${z} = ${100 + a} × 100 ÷ ${100 + b} = ${pc((100 + a) * 100, 100 + b)}.`]);
    },
  ],
  [
    (r) => {
      const M = 100 * r.int(4, 10),
        P = r.pick([33, 35, 36, 40]),
        got = P - r.pick([5, 8, 10]),
        high = P + r.pick([6, 10, 12]),
        s = ((P - got) * M) / 100,
        t = ((high - P) * M) / 100;
      return q(`A candidate who scores ${got}% fails by ${s} marks, while one who scores ${high}% gets ${t} marks more than the pass mark. What are the maximum marks?`, String(M), [String(Math.round((t * 100) / (high - got))), String(Math.round(((s + t) * 100) / P)), String(Math.round(((s + t) * 100) / high))], [`The gap of ${high - got}% is ${s} + ${t} = ${s + t} marks.`, `Maximum = ${s + t} × 100 ÷ ${high - got} = ${M}.`]);
    },
    (r) => {
      const M = 100 * r.int(4, 10),
        P = r.pick([33, 35, 36, 40]),
        got = P - r.pick([5, 8, 10]),
        s = ((P - got) * M) / 100;
      return q(`The maximum marks of a test are ${M}. A student scores ${got}% and fails by ${s} marks. What is the pass percentage?`, pc(P), [pc(got), pc(got + s), pc(got - (s * 100) / M)], [`${s} marks out of ${M} = ${pc(s * 100, M)}.`, `Pass percentage = ${got} + ${(s * 100) / M} = ${P}%.`]);
    },
    (r) => {
      const M = 50 * r.int(6, 16),
        P = r.pick([36, 40, 44, 48]),
        got = (M * (P - r.pick([4, 6, 8]))) / 100,
        need = (M * P) / 100;
      if (!whole(got, need)) return null;
      return q(`To pass a test a student needs ${P}% of ${M} marks. One student got ${got} marks. By how many marks did the student fail?`, String(need - got), [String(need), String(Math.abs(Math.round((got * P) / 100) - need) || P), String(Math.abs(P - got) || P + got)], [`Pass mark = ${P}% of ${M} = ${need}.`, `Short by ${need} − ${got} = ${need - got} marks.`]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        M = 100 * r.int(4, 10),
        P = r.pick([36, 40, 45]),
        a = P - r.pick([6, 10]),
        b = P + r.pick([5, 9]),
        s = ((P - a) * M) / 100,
        t = ((b - P) * M) / 100;
      return q(`The table shows two results in one test. What is the pass mark, in marks?`, String((P * M) / 100), [String(M), String((a * M) / 100), String((b * M) / 100)], [`The gap of ${b - a}% is ${s + t} marks, so the maximum is ${M}.`, `Pass mark = ${(a * M) / 100} + ${s} = ${(P * M) / 100}.`], ["Student", "Score", "Result"], [[x, a + "%", "short by " + s + " marks"], [y, b + "%", t + " marks above the pass mark"]]);
    },
  ],
  [
    (r) => {
      const V = 1000 * r.int(8, 60),
        w = r.pick([52, 54, 55, 58, 60, 65]);
      return q(`In an election with two candidates ${inr(V)} votes were cast and the winner got ${w}% of them. How many votes did the winner get?`, inr((V * w) / 100), [inr((V * (100 - w)) / 100), inr((V * (2 * w - 100)) / 100), inr(V - w * 100)], [`${w}% of ${inr(V)} = ${inr((V * w) / 100)}.`]);
    },
    (r) => {
      const V = 1000 * r.int(8, 60),
        w = r.pick([52, 54, 55, 58, 60, 65]);
      return q(`Two candidates stood in an election and ${inr(V)} votes were cast. The winner got ${w}% of the votes. By how many votes did the winner win?`, inr((V * (2 * w - 100)) / 100), [inr((V * w) / 100), inr((V * (w - 50)) / 100), inr((V * (100 - w)) / 100)], [`The loser got ${100 - w}%.`, `Margin = ${w} − ${100 - w} = ${2 * w - 100}% of ${inr(V)} = ${inr((V * (2 * w - 100)) / 100)}.`]);
    },
    (r) => {
      const E = 1000 * r.int(10, 60),
        t = r.pick([60, 70, 75, 80]),
        w = r.pick([54, 55, 60, 65]),
        cast = (E * t) / 100;
      return q(`There are ${inr(E)} voters on a list and ${t}% of them vote. Of the two candidates the winner gets ${w}% of the votes cast. What is the margin of victory?`, inr((cast * (2 * w - 100)) / 100), [inr((E * (2 * w - 100)) / 100), inr((cast * w) / 100), inr((cast * (w - 50)) / 100)], [`Votes cast = ${t}% of ${inr(E)} = ${inr(cast)}.`, `Margin = ${2 * w - 100}% of ${inr(cast)} = ${inr((cast * (2 * w - 100)) / 100)}.`]);
    },
    (r) => {
      const V = 1000 * r.int(8, 60),
        w = r.pick([55, 60, 65, 70]),
        m = (V * (2 * w - 100)) / 100;
      return q(`In a contest between two candidates the winner got ${w}% of the votes and won by ${inr(m)} votes. How many votes did the loser get?`, inr((V * (100 - w)) / 100), [inr(V), inr((V * w) / 100), inr((m * (100 - w)) / 100)], [`Margin = ${2 * w - 100}% of the votes = ${inr(m)}, so ${inr(V)} were cast.`, `Loser = ${100 - w}% of ${inr(V)} = ${inr((V * (100 - w)) / 100)}.`]);
    },
  ],
];

const profit: Maker[][] = [
  [
    (r) => {
      const C = round(r),
        p = r.pick([5, 10, 15, 20, 25]),
        S = (C * (100 + p)) / 100;
      if (!whole(S)) return null;
      return q(`A shopkeeper buys ${item(r)} for ${rs(C)} and sells it for ${rs(S)}. What is the profit percent?`, pc(p), [pc((S - C) * 100, S), pc(S - C), pc(S * 100, C)], [`Profit = ${rs(S - C)}, measured on the cost.`, `${S - C} × 100 ÷ ${C} = ${p}%.`]);
    },
    (r) => {
      const C = round(r),
        p = r.pick([10, 20, 25]),
        S = (C * (100 + p)) / 100;
      if (!whole(S)) return null;
      return q(`By selling ${item(r)} for ${rs(S)} a shopkeeper gains ${p}%. What did it cost him?`, rs(C), [rs((S * (100 - p)) / 100), rs(S - p), rs((S * (100 + p)) / 100)], [`${rs(S)} is ${100 + p}% of the cost.`, `Cost = ${S} × 100/${100 + p} = ${rs(C)}.`]);
    },
    (r) => {
      const C = round(r),
        p = r.pick([5, 10, 12, 15, 20]),
        S = (C * (100 - p)) / 100;
      if (!whole(S)) return null;
      return q(`${item(r).replace(/^a/, "A")} bought for ${rs(C)} is sold at a loss of ${p}%. What is the selling price?`, rs(S), [rs((C * (100 + p)) / 100), rs(C - p), rs((C * p) / 100)], [`Loss = ${p}% of ${rs(C)} = ${rs(C - S)}.`, `Selling price = ${rs(C)} − ${rs(C - S)} = ${rs(S)}.`]);
    },
    (r) => {
      const a = round(r),
        b = round(r),
        p = r.pick([10, 20]),
        s = r.pick([5, 25]),
        S = (a * (100 + p) + b * (100 + s)) / 100;
      if (a === b || !whole(S)) return null;
      return q(`The table shows what a trader paid for two articles and the profit he wants on each. What is the total of the two selling prices?`, rs(S), [rs(((a + b) * (100 + p + s)) / 100), rs(((a + b) * (200 + p + s)) / 200), rs(a + b)], [`First: ${rs((a * (100 + p)) / 100)}. Second: ${rs((b * (100 + s)) / 100)}.`, `Total = ${rs(S)}.`], ["Article", "Cost", "Profit"], [["Chair", rs(a), p + "%"], ["Table", rs(b), s + "%"]]);
    },
  ],
  [
    (r) => {
      const [m, d] = r.pick([[25, 12], [40, 25], [50, 20], [60, 25], [30, 10], [50, 30], [40, 15]]),
        g = ((100 + m) * (100 - d)) / 100 - 100;
      return q(`A trader marks his goods ${m}% above cost. What discount can he give and still gain ${pc(g * 100, 100)}?`, pc(d), [pc(m - g), pc(m), pc(g)], [`Cost 100, marked price ${100 + m}, selling price ${100 + g}.`, `Discount = ${m - g} on ${100 + m} = ${d}%.`]);
    },
    (r) => {
      const C = 100 * r.int(5, 30),
        d = r.pick([10, 20, 25]),
        g = r.pick([8, 20, 26, 35, 50]),
        M = (C * (100 + g)) / (100 - d);
      if (!whole(M)) return null;
      return q(`${item(r).replace(/^a/, "A")} costs a shopkeeper ${rs(C)}. At what price should he mark it so that after a ${d}% discount he still gains ${g}%?`, rs(M), [rs((C * (100 + g + d)) / 100), rs((C * (100 + g)) / 100), rs((C * (100 + g) * (100 + d)) / 10000)], [`Selling price = ${rs((C * (100 + g)) / 100)}.`, `This is ${100 - d}% of the marked price, which is ${rs(M)}.`]);
    },
    (r) => {
      const C = 100 * r.int(6, 40),
        m = r.pick([25, 40, 50, 60]),
        d = r.pick([10, 15, 20]),
        S = (C * (100 + m) * (100 - d)) / 10000;
      if (!whole(S)) return null;
      return q(`Goods costing ${rs(C)} are marked ${m}% above cost and sold at a discount of ${d}%. What is the profit in rupees?`, rs(S - C), [rs((C * (m - d)) / 100), rs((C * m) / 100), rs(S)], [`Marked price ${rs((C * (100 + m)) / 100)}; selling price ${rs(S)}.`, `Profit = ${rs(S)} − ${rs(C)} = ${rs(S - C)}.`]);
    },
    (r) => {
      const M = 200 * r.int(5, 40),
        a = r.pick([10, 20, 25]),
        b = r.pick([5, 10, 20]),
        S = (M * (100 - a) * (100 - b)) / 10000;
      if (!whole(S)) return null;
      return q(`On ${item(r)} marked ${rs(M)} a shop gives a discount of ${a}% and then a further ${b}% on the reduced price. What does the buyer pay?`, rs(S), [rs((M * (100 - a - b)) / 100), rs((M * (100 - a)) / 100), rs((M * (100 - a)) / 100 - b)], [`After ${a}% off: ${rs((M * (100 - a)) / 100)}.`, `${b}% off that: ${rs(S)}.`]);
    },
  ],
  [
    (r) => {
      const C = 100 * r.int(6, 40),
        g = r.pick([5, 10, 15]),
        h = r.pick([20, 25, 30]),
        A = (C * (100 + g)) / 100,
        B = (C * (100 + h)) / 100;
      return q(`By selling ${item(r)} for ${rs(A)} a dealer gains ${g}%. At what price must it be sold to gain ${h}%?`, rs(B), [rs(Math.round((A * (100 + h)) / 100)), rs(Math.round((A * (100 + h - g)) / 100)), rs(C)], [`Cost = ${A} × 100/${100 + g} = ${rs(C)}.`, `Price for ${h}% gain = ${rs(B)}.`]);
    },
    (r) => {
      const C = 100 * r.int(6, 40),
        l = r.pick([10, 15, 20]),
        g = r.pick([5, 12, 20]),
        A = (C * (100 - l)) / 100,
        B = (C * (100 + g)) / 100;
      return q(`A cycle sold for ${rs(A)} brings a loss of ${l}%. What is the gain percent if it is sold for ${rs(B)}?`, pc(g), [pc((B - A) * 100, A), pc((B - A) * 100, C), pc(g + l)], [`Cost = ${A} × 100/${100 - l} = ${rs(C)}.`, `Gain = ${rs(B - C)} on ${rs(C)} = ${g}%.`]);
    },
    (r) => {
      const C = 100 * r.int(6, 40),
        g = r.pick([5, 8, 10]),
        h = r.pick([15, 20, 25]),
        d = (C * (h - g)) / 100;
      return q(`A shopkeeper who sells an article at a gain of ${g}% would get ${rs(d)} more if he sold it at a gain of ${h}%. What is its cost price?`, rs(C), [rs(Math.round((d * 100) / h)), rs(d * g), rs(Math.round((d * 100) / (h + g)))], [`The extra ${h - g}% of the cost is ${rs(d)}.`, `Cost = ${d} × 100 ÷ ${h - g} = ${rs(C)}.`]);
    },
    (r) => {
      const C = 100 * r.int(6, 40),
        l = r.pick([5, 10, 12]),
        g = r.pick([8, 10, 15]),
        d = (C * (l + g)) / 100;
      return q(`If a trader had sold a table for ${rs(d)} more, a loss of ${l}% would have become a gain of ${g}%. What did the table cost him?`, rs(C), [rs(Math.round((d * 100) / Math.max(1, Math.abs(g - l)))), rs(Math.round((d * 100) / g)), rs(Math.round((d * 100) / l))], [`From ${l}% loss to ${g}% gain is ${l + g}% of the cost.`, `${l + g}% = ${rs(d)}, so the cost = ${rs(C)}.`]);
    },
  ],
  [
    (r) => {
      const [a, b] = r.pick([[20, 10], [25, 20], [10, 20], [50, 25], [25, 10]]),
        k = r.int(2, 12),
        A = 100 * k * r.pick([3, 4, 6]),
        B = 100 * k * r.pick([2, 5]),
        net = (A * a - B * b) / 100;
      if (!net) return null;
      const word = net > 0 ? "gain of " : "loss of ";
      return q(`A dealer sells one article that cost ${rs(A)} at a gain of ${a}% and another that cost ${rs(B)} at a loss of ${b}%. What is his overall result in rupees?`, word + rs(Math.abs(net)), [(net > 0 ? "loss of " : "gain of ") + rs(Math.abs(net)), "gain of " + rs((A * a + B * b) / 100), ((a - b) > 0 ? "gain of " : "loss of ") + rs(Math.abs(((A + B) * (a - b)) / 200))], [`Gain = ${a}% of ${rs(A)} = ${rs((A * a) / 100)}.`, `Loss = ${b}% of ${rs(B)} = ${rs((B * b) / 100)}.`, `Net ${word}${rs(Math.abs(net))}.`]);
    },
    (r) => {
      const [a, b] = r.pick([[20, 10], [30, 10], [25, 15], [10, 20], [15, 25]]),
        C = round(r),
        net = (a - b) / 2,
        word = (v: number) => (v >= 0 ? "gain" : "loss");
      return q(`Two articles are bought for ${rs(C)} each. One is sold at a gain of ${a}% and the other at a loss of ${b}%. What is the result on the whole deal?`, pc(Math.abs(net)) + " " + word(net), [pc(Math.abs(a - b)) + " " + word(a - b), pc(Math.abs(net)) + " " + word(-net), "no gain, no loss"], [`Equal costs: gain ${a}% and loss ${b}% average to (${a} − ${b}) ÷ 2.`, `That is a ${pc(Math.abs(net))} ${word(net)}.`]);
    },
    (r) => {
      const k = r.int(2, 9),
        [a, b] = [400 * k, 600 * k],
        [sa, sb] = r.pick([[500 * k, 690 * k], [480 * k, 720 * k], [360 * k, 750 * k], [440 * k, 600 * k]]),
        net = sa + sb - a - b;
      return q(`The table shows what two articles cost and what they were sold for. What is the profit percent on the whole?`, pc(net * 100, a + b), [pc(net * 100, sa + sb), pc((sa - a) * 100 * b + (sb - b) * 100 * a, 2 * a * b), pc(net, k)], [`Total cost ${rs(a + b)}, total sale ${rs(sa + sb)}.`, `Profit percent = ${net} × 100 ÷ ${a + b} = ${pc(net * 100, a + b)}.`], ["Article", "Cost", "Sold for"], [["First", rs(a), rs(sa)], ["Second", rs(b), rs(sb)]]);
    },
    (r) => {
      const [p, s] = r.pick([[20, 50], [25, 20], [10, 25], [50, 20]]),
        S = 300 * (100 + p) * r.int(1, 3) * (100 + s) / 100,
        A = (S * 100) / (100 + p),
        B = (S * 100) / (100 + s);
      if (!whole(A, B)) return null;
      return q(`Two chairs are sold for ${rs(S)} each, one at a gain of ${p}% and the other at a gain of ${s}%. What did the two chairs cost together?`, rs(A + B), [rs(Math.round((2 * S * 200) / (200 + p + s))), rs((S * (200 - p - s)) / 100), rs(2 * S)], [`First cost = ${S} × 100/${100 + p} = ${rs(A)}.`, `Second cost = ${S} × 100/${100 + s} = ${rs(B)}.`, `Together ${rs(A + B)}.`]);
    },
  ],
  [
    (r) => {
      const C = 100 * r.int(5, 30),
        d = r.pick([10, 20, 25]),
        g = r.pick([8, 20, 26, 35]),
        M = (C * (100 + g)) / (100 - d);
      if (!whole(M)) return null;
      return q(`After a discount of ${d}% on its marked price a shopkeeper still gains ${g}% on ${item(r)} that cost ${rs(C)}. What is the marked price?`, rs(M), [rs((C * (100 + g + d)) / 100), rs((C * (100 + g)) / 100), rs(Math.round((C * (100 + g) * (100 + d)) / 10000))], [`Selling price = ${C} × ${100 + g}/100 = ${rs((C * (100 + g)) / 100)}.`, `Marked price = that × 100/${100 - d} = ${rs(M)}.`]);
    },
    (r) => {
      const C = 100 * r.int(5, 30),
        d = r.pick([10, 20, 25, 30]),
        g = r.pick([8, 12, 20, 26]),
        M = (C * (100 + g)) / (100 - d);
      if (!whole(M)) return null;
      return q(`${item(r).replace(/^a/, "A")} costs ${rs(C)} and is marked ${rs(M)}. What discount percent leaves a gain of ${g}%?`, pc(d), [pc((M - C) * 100, M), pc((M - C) * 100 - g * C, C), pc(g)], [`Selling price needed = ${rs((C * (100 + g)) / 100)}.`, `Discount = ${rs(M - (C * (100 + g)) / 100)} on ${rs(M)} = ${d}%.`]);
    },
    (r) => {
      const d = r.pick([10, 20, 25, 30]),
        g = r.pick([20, 25, 50, 60]);
      return q(`A shopkeeper gives a ${d}% discount on the marked price and still gains ${g}%. The cost price is what percent of the marked price?`, pc((100 - d) * 100, 100 + g), [pc(100 - d - g), pc((100 - d) * (100 - g), 100), pc((100 + g) * 100, 100 + d)], [`Take the marked price as 100: selling price ${100 - d}.`, `Cost = ${100 - d} × 100/${100 + g} = ${pc((100 - d) * 100, 100 + g)}.`]);
    },
    (r) => {
      const M = 100 * r.int(12, 60),
        d = r.pick([10, 20, 25]),
        g = r.pick([20, 25, 50]),
        S = (M * (100 - d)) / 100,
        C = (S * 100) / (100 + g);
      if (!whole(C)) return null;
      return q(`A radio marked ${rs(M)} is sold at ${d}% off, and the dealer still gains ${g}%. How many rupees does he gain?`, rs(S - C), [rs((S * g) / 100), rs(M - S), rs((M * g) / 100)], [`Selling price = ${rs(S)}.`, `Cost = ${S} × 100/${100 + g} = ${rs(C)}.`, `Gain = ${rs(S - C)}.`]);
    },
  ],
];

const interest: Maker[][] = [
  [
    (r) => {
      const P = 500 * r.int(4, 40),
        R = r.pick([4, 5, 6, 8, 10, 12]),
        T = r.int(2, 6),
        I = (P * R * T) / 100;
      return q(`In how many years will ${rs(P)} earn ${rs(I)} as simple interest at ${R}% a year?`, T + " years", [mixed(I, P / 100) + " years", mixed(I * 100, (P + I) * R) + " years", T + 1 + " years"], [`One year's interest = ${rs((P * R) / 100)}.`, `Years = ${I} ÷ ${(P * R) / 100} = ${T}.`]);
    },
    (r) => {
      const P = 500 * r.int(4, 40),
        R = r.pick([4, 5, 6, 8, 10, 12]),
        T = r.int(2, 6),
        I = (P * R * T) / 100;
      return q(`What sum earns ${rs(I)} as simple interest in ${T} years at ${R}% a year?`, rs(P), [rs((I * R * T) / 100), rs(Math.round((I * 100) / R)), rs(Math.round((I * 100) / T))], [`${T} years at ${R}% is ${R * T}% of the sum.`, `Sum = ${I} × 100 ÷ ${R * T} = ${rs(P)}.`]);
    },
  ],
  [
    (r) => {
      const P = 500 * r.int(4, 30),
        R = r.pick([5, 6, 8, 10]),
        [a, b] = r.pick([[2, 4], [2, 5], [3, 5], [3, 7]]),
        A = P + (P * R * a) / 100,
        B = P + (P * R * b) / 100;
      return q(`At simple interest a sum becomes ${rs(A)} in ${a} years and ${rs(B)} in ${b} years. What is the yearly rate of interest?`, pc(R), [pc((B - A) * 100, (b - a) * A), pc((B - A) * 100, P), pc((B - A) * 100, (b - a) * B)], [`One year's interest = (${B} − ${A}) ÷ ${b - a} = ${rs((P * R) / 100)}.`, `Sum = ${rs(A)} − ${a} years' interest = ${rs(P)}.`, `Rate = ${(P * R) / 100} × 100 ÷ ${P} = ${R}%.`]);
    },
    (r) => {
      const P = 500 * r.int(4, 30),
        R = r.pick([5, 6, 8, 10]),
        [a, b, c] = r.pick([[2, 4, 7], [2, 3, 6], [3, 5, 8]]),
        A = P + (P * R * a) / 100,
        B = P + (P * R * b) / 100,
        C = P + (P * R * c) / 100;
      return q(`The table shows what a sum at simple interest has grown to. What will it be after ${c} years?`, rs(C), [rs(Math.round((B * c) / b)), rs(B + (B - A) * (c - b)), rs(C - P)], [`Each year adds (${B} − ${A}) ÷ ${b - a} = ${rs((P * R) / 100)}.`, `After ${c} years: ${rs(B)} + ${c - b} × ${rs((P * R) / 100)} = ${rs(C)}.`], ["Years", "Amount"], [[a, rs(A)], [b, rs(B)]]);
    },
  ],
  [
    (r) => {
      const T = r.pick([5, 8, 10, 16, 20]),
        n = r.pick([2, 3]);
      return q(`At what yearly rate of simple interest does a sum become ${n} times itself in ${T} years?`, pc((n - 1) * 100, T), [pc(n * 100, T), pc((n - 1) * 100, n * T), pc(T, n)], [`The interest must be ${n === 2 ? "equal to" : n - 1 + " times"} the sum.`, `Rate = ${(n - 1) * 100} ÷ ${T} = ${pc((n - 1) * 100, T)}.`]);
    },
    (r) => {
      const P = 1000 * r.int(3, 20),
        R = r.pick([5, 8, 12]),
        T = r.pick([3, 4, 5]),
        I = (P * R * T) / 100,
        [x] = people(r, 1);
      return q(`The table shows ${x}'s loan. What yearly rate of simple interest is being charged?`, pc(R), [pc(I * 100, P), pc((I * 100) / T, P + I), pc(R * T, 2)], [`One year's interest = ${I} ÷ ${T} = ${rs(I / T)}.`, `Rate = ${I / T} × 100 ÷ ${P} = ${R}%.`], ["Borrowed", "Years", "Paid back"], [[rs(P), T, rs(P + I)]]);
    },
  ],
];

export const MONEY = { "percent-change": change, "percent-compare": compare, profit, interest };
