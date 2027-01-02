// Questions the program writes, solves and marks itself. kinds.ts names each type, its rule and what makes it easy,
// exam level or a challenge; the makers of a skill here stand in the same order as its kinds there.
import type { Figure } from "./figures";
import { KINDS, levelOf } from "./kinds";

export type Level = 1 | 2 | 3;
/** traps: how many of the wrong options are the result of a named mistake, not a near miss */
export type Puzzle = { level: Level; body: string; options: string[]; answer: number; steps: string[]; figures?: Figure[]; data?: Figure; traps: number };
export type Draft = { body: string; right: string; wrong: string[]; steps: string[]; figures?: Figure[]; data?: Figure };
export type Rand = { int: (a: number, b: number) => number; pick: <T>(list: T[]) => T; mix: <T>(list: T[]) => T[] };

export function random(seed: number): Rand {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1));
  const mix = <T>(list: T[]) => {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = int(0, i);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };
  return { int, mix, pick: <T>(list: T[]) => list[int(0, list.length - 1)] };
}

export const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : Math.abs(a));
/** n/d as a school answer: "6", "4 4/5" or "3/4". */
export function mixed(n: number, d = 1) {
  const g = gcd(n, d) || 1;
  [n, d] = [n / g, d / g];
  if (d === 1) return String(n);
  return n > d ? Math.floor(n / d) + " " + (n % d) + "/" + d : n + "/" + d;
}
/** Indian grouping: 1,20,000. */
export const inr = (n: number) => (Number.isInteger(n) ? n : Number(n.toFixed(2))).toLocaleString("en-IN");
export const rupees = (n: number) => "₹" + inr(n);

export const MEN = ["Aarav", "Kabir", "Rohan", "Imran", "Vikram", "Manish", "Deepak", "Sameer", "Harpreet", "Joseph"];
export const WOMEN = ["Meera", "Neha", "Farida", "Lakshmi", "Pooja", "Anjali", "Kavya", "Simran", "Ritu", "Sana"];
export const HINDI_NAMES: Record<string, string> = {
  Aarav: "आरव", Kabir: "कबीर", Rohan: "रोहन", Imran: "इमरान", Vikram: "विक्रम", Manish: "मनीष", Deepak: "दीपक",
  Sameer: "समीर", Harpreet: "हरप्रीत", Joseph: "जोसफ़", Meera: "मीरा", Neha: "नेहा", Farida: "फ़रीदा",
  Lakshmi: "लक्ष्मी", Pooja: "पूजा", Anjali: "अंजलि", Kavya: "काव्या", Simran: "सिमरन", Ritu: "रितु", Sana: "सना",
};
const CITIES = ["Jaipur", "Lucknow", "Indore", "Nagpur", "Patna", "Bhopal", "Surat", "Kochi", "Ranchi", "Mysuru", "Guwahati", "Amritsar"];
const HINDI_CITIES = ["जयपुर", "लखनऊ", "इंदौर", "नागपुर", "पटना", "भोपाल", "सूरत", "कोटा", "राँची", "उदयपुर", "आगरा", "मेरठ"];
export const people = (r: Rand, n: number) => r.mix([...MEN, ...WOMEN]).slice(0, n);

/** Four options: the answer, then the mistakes, then near misses of the answer's own form if a mistake repeated it. */
function options(r: Rand, d: Draft) {
  const list = [d.right];
  for (const w of d.wrong) if (list.length < 4 && !list.includes(w) && !/NaN|Infinity|(^|\s|₹)[-−]\d|^₹?0(\D|$)/.test(w)) list.push(w);
  for (let step = 1; list.length < 4 && step < 40; step++) {
    const near = d.right.replace(/\d[\d,]*/, (m) => {
      const n = Number(m.replaceAll(",", ""));
      const v = n + (step % 2 ? 1 : -1) * Math.ceil(step / 2) * (n >= 100 ? 10 ** (String(n).length - 2) : 1);
      return v > 0 ? (m.includes(",") ? inr(v) : String(v)) : m;
    });
    // 2/2 or 4/8 is no distractor: it is not how a fraction is written.
    const f = near.match(/^(\d+)\/(\d+)/);
    if (!list.includes(near) && !(f && (Number(f[1]) >= Number(f[2]) || gcd(Number(f[1]), Number(f[2])) > 1))) list.push(near);
  }
  if (list.length < 4) return null;
  return r.mix(list);
}

export type Maker = (r: Rand, hindi: boolean) => Draft | null;

/* ---------- Time and work ---------- */

export const JOBS = [
  ["paint a school wall", "the wall"],
  ["type a set of notes", "the notes"],
  ["pack the orders of a sweet shop", "the orders"],
  ["stitch a batch of uniforms", "the batch"],
  ["sort the books of a library", "the books"],
  ["plough a field", "the field"],
  ["lay the floor of a hall", "the floor"],
  ["label the jars of a pickle unit", "the jars"],
];
export const pair = (r: Rand) => {
  // Days whose combined time is a clean number.
  const list = [[10, 15], [12, 24], [20, 30], [15, 30], [18, 36], [24, 48], [30, 45], [40, 60], [12, 36], [21, 28], [28, 70], [36, 45]];
  const [a, b] = r.pick(list);
  return r.int(0, 1) ? [a, b] : [b, a];
};

const workTogether: Maker[] = [
  (r) => {
    const [x, y] = people(r, 2),
      [a, b] = pair(r),
      [job] = r.pick(JOBS);
    return {
      body: `${x} can ${job} in ${a} days and ${y} can do it in ${b} days. Working together, in how many days will they finish?`,
      right: mixed(a * b, a + b) + " days",
      wrong: [(a + b) / 2 + " days", a + b + " days", Math.abs(a - b) + " days"],
      steps: [`One day's work together = 1/${a} + 1/${b} = ${mixed(a + b, a * b)}.`, `Days = 1 ÷ ${mixed(a + b, a * b)} = ${mixed(a * b, a + b)}.`],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      [a, b] = pair(r),
      t = (a * b) / (a + b),
      [job] = r.pick(JOBS);
    if (!Number.isInteger(t)) return null;
    return {
      body: `${x} and ${y} together can ${job} in ${t} days. ${x} alone needs ${a} days. How many days would ${y} alone need?`,
      right: b + " days",
      wrong: [a - t + " days", a + t + " days", mixed(a * t, a + t) + " days"],
      steps: [
        `Together they do 1/${t} a day; ${x} does 1/${a} a day.`,
        `${y}'s one day = 1/${t} − 1/${a} = 1/${b}.`,
        `So ${y} needs ${b} days.`,
      ],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      [a, b] = pair(r),
      [job, it] = r.pick(JOBS),
      t = (a * b) / (a + b),
      k = r.int(2, Math.max(2, Math.floor(t) - 1));
    const left = a * b - k * (a + b);
    if (left <= 0) return null;
    return {
      body: `${x} can ${job} in ${a} days and ${y} in ${b} days. They work together for ${k} days. What part of ${it} is still left?`,
      right: mixed(left, a * b),
      wrong: [mixed(k * (a + b), a * b), mixed(a - k, a), mixed(Math.max(1, b - 2 * k), b)],
      steps: [
        `One day together = 1/${a} + 1/${b} = ${mixed(a + b, a * b)}.`,
        `In ${k} days they do ${mixed(k * (a + b), a * b)}.`,
        `Left = 1 − ${mixed(k * (a + b), a * b)} = ${mixed(left, a * b)}.`,
      ],
    };
  },
  (r) => {
    const names = people(r, 3),
      [job] = r.pick(JOBS);
    // Pair times in days; the answer is for all three together.
    const [x, y, z] = r.pick([[12, 15, 20], [10, 12, 15], [15, 20, 30], [18, 24, 36], [20, 24, 30], [24, 30, 40]]);
    const L = (x * y * z) / (gcd(x, y) * gcd((x * y) / gcd(x, y), z));
    const sum = L / x + L / y + L / z;
    return {
      body: `${names[0]} and ${names[1]} can ${job} in ${x} days, ${names[1]} and ${names[2]} in ${y} days, and ${names[2]} and ${names[0]} in ${z} days. In how many days can all three finish it together?`,
      right: mixed(2 * L, sum) + " days",
      wrong: [mixed(L, sum) + " days", mixed(x + y + z, 3) + " days", mixed(x + y + z, 2) + " days"],
      steps: [
        `Adding the pairs counts every worker twice: 1/${x} + 1/${y} + 1/${z} = ${mixed(sum, L)}.`,
        `All three in one day = half of that = ${mixed(sum, 2 * L)}.`,
        `Days = ${mixed(2 * L, sum)}.`,
      ],
    };
  },
  (r) => {
    const names = people(r, 2),
      [a, b] = pair(r),
      [job] = r.pick(JOBS),
      wage = (a + b) * r.pick([50, 100, 150, 200]);
    const share = (wage * b) / (a + b);
    return {
      body: `${names[0]} can ${job} in ${a} days and ${names[1]} in ${b} days. They do it together and are paid ${rupees(wage)} for the whole job. What is ${names[0]}'s share?`,
      right: rupees(share),
      wrong: [rupees((wage * a) / (a + b)), rupees(wage / 2), rupees((wage * Math.min(a, b)) / Math.max(a, b))],
      steps: [
        `Pay is shared in the ratio of one day's work: 1/${a} : 1/${b} = ${b / gcd(a, b)} : ${a / gcd(a, b)}.`,
        `${names[0]}'s share = ${rupees(wage)} × ${b / gcd(a, b)}/${(a + b) / gcd(a, b)} = ${rupees(share)}.`,
      ],
    };
  },
];

const workLeave: Maker[] = [
  (r) => {
    const [x] = people(r, 1),
      a = r.pick([12, 15, 18, 20, 24, 30]),
      k = r.int(3, a - 4),
      [job, it] = r.pick(JOBS);
    return {
      body: `${x} can ${job} in ${a} days. After ${x} has worked for ${k} days, what part of ${it} remains?`,
      right: mixed(a - k, a),
      wrong: [mixed(k, a), mixed(a - k - 1, a), mixed(a - k, k + a)],
      steps: [`In ${k} days ${x} does ${mixed(k, a)}.`, `Remaining = 1 − ${mixed(k, a)} = ${mixed(a - k, a)}.`],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      [a, b] = pair(r),
      [job] = r.pick(JOBS),
      k = r.int(2, 8);
    const more = (a * b - k * (a + b)) / b;
    if (more <= 0) return null;
    return {
      body: `${x} can ${job} in ${a} days and ${y} in ${b} days. Both start together, but ${y} leaves after ${k} days. In how many more days will ${x} finish the work?`,
      right: mixed(a * b - k * (a + b), b) + " days",
      wrong: [a - k + " days", mixed(a * b - k * (a + b), a) + " days", mixed(a * b, a + b) + " days"],
      steps: [
        `In ${k} days together they do ${k} × (1/${a} + 1/${b}) = ${mixed(k * (a + b), a * b)}.`,
        `Left = ${mixed(a * b - k * (a + b), a * b)}.`,
        `${x} does 1/${a} a day, so days = ${mixed(a * b - k * (a + b), a * b)} × ${a} = ${mixed(a * b - k * (a + b), b)}.`,
      ],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      [a, b] = pair(r),
      [job] = r.pick(JOBS),
      k = r.int(2, 8);
    const rest = ((a - k) * b) / (a + b);
    if (rest <= 0) return null;
    return {
      body: `${x} can ${job} in ${a} days and ${y} in ${b} days. ${x} works alone for ${k} days and then ${y} joins. For how many days in all does the work go on?`,
      right: mixed(k * (a + b) + (a - k) * b, a + b) + " days",
      wrong: [mixed((a - k) * b, a + b) + " days", mixed(a * b, a + b) + " days", mixed(k * (a + b) + a * b, a + b) + " days"],
      steps: [
        `In ${k} days ${x} does ${k} × 1/${a} = ${mixed(k, a)} of the work, leaving ${mixed(a - k, a)}.`,
        `Together they do ${mixed(a + b, a * b)} a day, so the rest takes ${mixed((a - k) * b, a + b)} days.`,
        `Total = ${k} + ${mixed((a - k) * b, a + b)} = ${mixed(k * (a + b) + (a - k) * b, a + b)} days.`,
      ],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      [a, b] = pair(r),
      [job] = r.pick(JOBS),
      d = r.int(2, 9);
    const top = b * (a + d),
      t = top / (a + b);
    if (!Number.isInteger(t) || t <= d) return null;
    return {
      body: `${x} can ${job} in ${a} days and ${y} in ${b} days. They start together, but ${x} leaves ${d} days before the work is finished. In how many days is the work finished?`,
      right: t + " days",
      wrong: [mixed(b * (a - d), a + b) + " days", mixed(a * b, a + b) + " days", mixed(a * b + d * (a + b), a + b) + " days"],
      steps: [
        `Let the work take t days. ${y} works t days and ${x} works t − ${d} days.`,
        `(t − ${d})/${a} + t/${b} = 1.`,
        `Multiply by ${a * b}: ${b}t − ${b * d} + ${a}t = ${a * b}, so t = ${t}.`,
      ],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      // Pairs whose last day is only partly needed, in at least one order of starting.
      [p, q] = r.pick([[12, 18], [10, 12], [8, 12], [9, 12], [12, 15], [18, 24], [8, 10], [10, 14], [15, 18]]),
      [a, b] = r.int(0, 1) ? [p, q] : [q, p],
      [job] = r.pick(JOBS);
    // Alternate days, the first named starts; work counted in units of the common multiple.
    const L = (a * b) / gcd(a, b),
      ea = L / a,
      eb = L / b;
    const cycles = Math.floor((L - 1) / (ea + eb)),
      rest = L - cycles * (ea + eb),
      day = 2 * cycles + 1;
    // The last day is only partly used: that is what this question is about.
    if (rest === ea || rest === ea + eb) return null;
    const [num, den] = rest < ea ? [(day - 1) * ea + rest, ea] : [day * eb + rest - ea, eb];
    const units = (n: number) => (n === 1 ? "1 unit" : n + " units");
    return {
      body: `${x} can ${job} in ${a} days and ${y} in ${b} days. They work on alternate days, ${x} starting. In how many days is the work finished?`,
      right: mixed(num, den) + " days",
      wrong: [mixed(2 * a * b, a + b) + " days", mixed(a * b, a + b) + " days", 2 * cycles + 2 + " days"],
      steps: [
        `Take the work as ${L} units: ${x} does ${units(ea)} a day and ${y} does ${units(eb)}.`,
        `One pair of days gives ${units(ea + eb)}. ${cycles} pairs (${2 * cycles} days) give ${cycles * (ea + eb)}, leaving ${units(rest)}.`,
        ...(rest < ea
          ? [`Day ${day} is ${x}'s turn. Only ${rest} of ${units(ea)} are needed: ${mixed(rest, ea)} of a day.`]
          : [`Day ${day}: ${x} does ${units(ea)}, leaving ${units(rest - ea)}.`, `Day ${day + 1} is ${y}'s turn. Only ${rest - ea} of ${units(eb)} are needed: ${mixed(rest - ea, eb)} of a day.`]),
        `In all: ${mixed(num, den)} days.`,
      ],
    };
  },
];

const workPipes: Maker[] = [
  (r) => {
    const [a, b] = pair(r);
    return {
      body: `Two pipes can fill a water tank in ${a} minutes and ${b} minutes. If both are opened together, in how many minutes will the empty tank be full?`,
      right: mixed(a * b, a + b) + " minutes",
      wrong: [(a + b) / 2 + " minutes", a + b + " minutes", Math.abs(a - b) + " minutes"],
      steps: [`Part filled in a minute = 1/${a} + 1/${b} = ${mixed(a + b, a * b)}.`, `Time = ${mixed(a * b, a + b)} minutes.`],
    };
  },
  (r) => {
    const [p, q] = pair(r),
      a = Math.min(p, q),
      b = Math.max(p, q);
    return {
      body: `A pipe fills a tank in ${a} minutes and a drain empties the full tank in ${b} minutes. Both are opened when the tank is empty. How long does it take to fill?`,
      right: mixed(a * b, b - a) + " minutes",
      wrong: [mixed(a * b, a + b) + " minutes", b - a + " minutes", a + b + " minutes"],
      steps: [`The drain takes water out, so subtract: 1/${a} − 1/${b} = ${mixed(b - a, a * b)}.`, `Time = ${mixed(a * b, b - a)} minutes.`],
    };
  },
  (r) => {
    const [p, q] = pair(r),
      a = Math.min(p, q),
      b = Math.max(p, q),
      together = (a * b) / (b - a);
    if (!Number.isInteger(together)) return null;
    return {
      body: `A pipe fills a tank in ${a} hours. Because of a leak in the bottom, it now takes ${together} hours. In how many hours would the leak alone empty the full tank?`,
      right: b + " hours",
      wrong: [together - a + " hours", together + a + " hours", mixed(a * together, a + together) + " hours"],
      steps: [`Filling alone: 1/${a} an hour. With the leak: 1/${together}.`, `Leak = 1/${a} − 1/${together} = 1/${b}, so it needs ${b} hours.`],
    };
  },
  (r) => {
    const [a, b] = pair(r),
      k = r.int(2, 8);
    const rest = ((a * b - k * (a + b)) * a) / (a * b);
    if (rest <= 0) return null;
    return {
      body: `Pipes A and B fill a tank in ${a} minutes and ${b} minutes. Both are opened together, and B is closed after ${k} minutes. In how many minutes in all is the tank full?`,
      right: mixed(k * b + a * b - k * (a + b), b) + " minutes",
      wrong: [mixed(a * b - k * (a + b), b) + " minutes", mixed(a * b, a + b) + " minutes", a + k + " minutes"],
      steps: [
        `In ${k} minutes both fill ${mixed(k * (a + b), a * b)}.`,
        `A fills the remaining ${mixed(a * b - k * (a + b), a * b)} in ${mixed(a * b - k * (a + b), b)} minutes.`,
        `Total = ${k} + ${mixed(a * b - k * (a + b), b)} = ${mixed(k * b + a * b - k * (a + b), b)} minutes.`,
      ],
    };
  },
  (r) => {
    const [a, b] = pair(r),
      t = Math.floor((a * b) / (a + b)),
      c = r.pick([2, 3, 4]) * Math.max(a, b);
    // Two inlets and an outlet.
    const num = a * b * c,
      den = b * c + a * c - a * b;
    return {
      body: `Two pipes fill a cistern in ${a} hours and ${b} hours, and a third pipe empties it in ${c} hours. If all three are open, in how many hours does the empty cistern fill?`,
      right: mixed(num, den) + " hours",
      wrong: [mixed(a * b * c, b * c + a * c + a * b) + " hours", mixed(a * b, a + b) + " hours", mixed(a + b + c, 3) + " hours"],
      steps: [
        `Add the inlets and subtract the outlet: 1/${a} + 1/${b} − 1/${c}.`,
        `Net part filled in one hour = ${mixed(den, num)}.`,
        `Time = ${mixed(num, den)} hours.`,
      ],
    };
  },
];

const workDays: Maker[] = [
  (r) => {
    const m = r.pick([6, 8, 9, 10, 12]),
      d = r.pick([12, 15, 18, 20]),
      n = r.pick([4, 5, 15, 18, 24, 30].filter((n) => n !== m && (m * d) % n === 0));
    if (!n) return null;
    return {
      body: `${m} workers can finish a job in ${d} days. Working at the same rate, how many days will ${n} workers take?`,
      right: (m * d) / n + " days",
      wrong: [mixed(d * n, m) + " days", d + (m - n) + " days", d + " days"],
      steps: [`Work = ${m} × ${d} = ${m * d} worker-days.`, `Days for ${n} workers = ${m * d} ÷ ${n} = ${(m * d) / n}.`],
    };
  },
  (r) => {
    const m = r.pick([8, 10, 12, 15]),
      d = r.pick([10, 12, 18, 20]),
      h = r.pick([6, 8]),
      n = r.pick([6, 9, 16, 18, 20]),
      k = r.pick([5, 9, 10].filter((k) => k !== h));
    const total = m * d * h;
    if (total % (n * k)) return null;
    return {
      body: `${m} workers, working ${h} hours a day, finish a job in ${d} days. In how many days will ${n} workers finish it working ${k} hours a day?`,
      right: total / (n * k) + " days",
      wrong: [mixed(m * d * k, n * h) + " days", mixed(m * d, n) + " days", mixed(n * d * k, m * h) + " days"],
      steps: [`Total work = ${m} × ${d} × ${h} = ${total} worker-hours.`, `The new team gives ${n} × ${k} = ${n * k} worker-hours a day.`, `Days = ${total} ÷ ${n * k} = ${total / (n * k)}.`],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      p = r.pick([20, 25, 50, 60]),
      b = r.pick([24, 30, 36, 40, 48, 60, 75].filter((b) => (b * 100) % (100 + p) === 0));
    const [job] = r.pick(JOBS);
    return {
      body: `${y} can ${job} in ${b} days. ${x} is ${p}% more efficient than ${y}. How many days does ${x} need?`,
      right: (b * 100) / (100 + p) + " days",
      wrong: [mixed(b * (100 - p), 100) + " days", mixed(b * (100 + p), 100) + " days", b - Math.round(p / 5) + " days"],
      steps: [`Efficiency ${x} : ${y} = ${100 + p} : 100.`, `Days are the other way round: ${x} needs ${b} × 100/${100 + p} = ${(b * 100) / (100 + p)} days.`],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      k = r.pick([2, 3, 4]),
      t = r.pick([6, 9, 12, 15, 18]);
    const [job] = r.pick(JOBS);
    return {
      body: `${x} works ${k} times as fast as ${y}. Together they ${job} in ${t} days. How many days would ${y} take alone?`,
      right: t * (k + 1) + " days",
      wrong: [t * k + " days", mixed(t * (k + 1), k) + " days", t * (k + 2) + " days"],
      steps: [`If ${y} does 1 unit a day, ${x} does ${k}; together ${k + 1}.`, `Work = ${k + 1} × ${t} = ${t * (k + 1)} units.`, `${y} alone takes ${t * (k + 1)} days.`],
    };
  },
  (r) => {
    const m = r.pick([20, 24, 30, 36, 40]),
      d = r.pick([20, 24, 30]),
      k = r.int(5, 10),
      more = r.pick([6, 8, 10, 12, 20]);
    const left = m * (d - k);
    if (left % (m + more)) return null;
    return {
      body: `A contractor has ${m} workers who can finish a road in ${d} days. After ${k} days, ${more} more workers join. In how many more days is the road finished?`,
      right: left / (m + more) + " days",
      wrong: [mixed(m * d, m + more) + " days", d - k + " days", mixed(m * d, m + more) + " days", mixed(left, more) + " days"],
      steps: [`Work left = ${m} × (${d} − ${k}) = ${left} worker-days.`, `Team now = ${m} + ${more} = ${m + more}.`, `Days = ${left} ÷ ${m + more} = ${left / (m + more)}.`],
    };
  },
];

/* ---------- Ratio ---------- */

const ratioShare: Maker[] = [
  (r, hi) => {
    const [x, y] = people(r, 2),
      a = r.int(2, 5),
      b = a + r.int(1, 4),
      unit = r.pick([100, 150, 200, 250, 400, 500]),
      total = (a + b) * unit;
    if (gcd(a, b) > 1) return null;
    const X = hi ? HINDI_NAMES[x] : x,
      Y = hi ? HINDI_NAMES[y] : y;
    return {
      body: hi
        ? `${rupees(total)} को ${X} और ${Y} में ${a} : ${b} के अनुपात में बाँटा गया। ${X} को कितने रुपये मिले?`
        : `${rupees(total)} is divided between ${X} and ${Y} in the ratio ${a} : ${b}. How much does ${X} get?`,
      right: rupees(a * unit),
      wrong: [rupees(b * unit), rupees(unit), rupees((b - a) * unit)],
      steps: hi
        ? [`कुल भाग = ${a} + ${b} = ${a + b}; एक भाग = ${rupees(unit)}।`, `${X} का हिस्सा = ${a} × ${rupees(unit)} = ${rupees(a * unit)}।`]
        : [`Parts = ${a} + ${b} = ${a + b}; one part = ${rupees(unit)}.`, `${X} gets ${a} × ${rupees(unit)} = ${rupees(a * unit)}.`],
    };
  },
  (r, hi) => {
    const [x, y] = people(r, 2),
      a = r.int(3, 6),
      b = a + r.int(2, 4),
      unit = r.pick([120, 150, 250, 300, 400]),
      gap = (b - a) * unit;
    if (gcd(a, b) > 1) return null;
    const X = hi ? HINDI_NAMES[x] : x,
      Y = hi ? HINDI_NAMES[y] : y;
    return {
      body: hi
        ? `${X} और ${Y} की मासिक बचत का अनुपात ${a} : ${b} है। ${Y} की बचत ${X} से ${rupees(gap)} अधिक है। दोनों की कुल बचत कितनी है?`
        : `The monthly savings of ${X} and ${Y} are in the ratio ${a} : ${b}. ${Y} saves ${rupees(gap)} more than ${X}. What do they save together?`,
      right: rupees((a + b) * unit),
      wrong: [rupees(b * unit), rupees(gap * 2), rupees(gap * (a + b))],
      steps: hi
        ? [`अंतर = ${b} − ${a} = ${b - a} भाग = ${rupees(gap)}, इसलिए एक भाग = ${rupees(unit)}।`, `कुल = ${a + b} × ${rupees(unit)} = ${rupees((a + b) * unit)}।`]
        : [`The difference is ${b} − ${a} = ${b - a} parts = ${rupees(gap)}, so one part = ${rupees(unit)}.`, `Total = ${a + b} × ${rupees(unit)} = ${rupees((a + b) * unit)}.`],
    };
  },
  (r, hi) => {
    const names = people(r, 3).map((n) => (hi ? HINDI_NAMES[n] : n));
    const [a, b, c, d] = r.pick([[2, 3, 4, 5], [3, 4, 5, 6], [4, 5, 3, 4], [5, 6, 4, 7], [2, 5, 3, 4], [3, 5, 2, 3]]);
    const parts = [a * c, b * c, b * d],
      sum = parts[0] + parts[1] + parts[2],
      unit = r.pick([20, 50, 100]),
      total = sum * unit;
    return {
      body: hi
        ? `${names[0]} : ${names[1]} = ${a} : ${b} और ${names[1]} : ${names[2]} = ${c} : ${d} के अनुपात में ${rupees(total)} बाँटे गए। ${names[2]} को कितने रुपये मिले?`
        : `${rupees(total)} is shared so that ${names[0]} : ${names[1]} = ${a} : ${b} and ${names[1]} : ${names[2]} = ${c} : ${d}. How much does ${names[2]} get?`,
      right: rupees(parts[2] * unit),
      wrong: [rupees(d * unit), rupees(parts[1] * unit), rupees(parts[0] * unit)],
      steps: hi
        ? [`${names[1]} को दोनों में बराबर करें: अनुपात = ${parts[0]} : ${parts[1]} : ${parts[2]}।`, `कुल भाग = ${sum}; एक भाग = ${rupees(unit)}।`, `${names[2]} = ${parts[2]} × ${rupees(unit)} = ${rupees(parts[2] * unit)}।`]
        : [`Make ${names[1]} the same in both: ${parts[0]} : ${parts[1]} : ${parts[2]}.`, `Total parts = ${sum}; one part = ${rupees(unit)}.`, `${names[2]} = ${parts[2]} × ${rupees(unit)} = ${rupees(parts[2] * unit)}.`],
    };
  },
  (r, hi) => {
    const names = people(r, 3).map((n) => (hi ? HINDI_NAMES[n] : n));
    const [a, b, c] = r.pick([[2, 3, 4], [3, 4, 5], [4, 5, 6], [2, 3, 5], [3, 4, 6]]);
    // a×P = b×Q = c×R
    const L = (a * b * c) / (gcd(a, b) * gcd((a * b) / gcd(a, b), c)),
      parts = [L / a, L / b, L / c],
      sum = parts[0] + parts[1] + parts[2],
      unit = r.pick([50, 100, 150]),
      total = sum * unit;
    return {
      body: hi
        ? `${rupees(total)} को तीन मित्रों में ऐसे बाँटा गया कि ${names[0]} के हिस्से का ${a} गुना, ${names[1]} के हिस्से का ${b} गुना और ${names[2]} के हिस्से का ${c} गुना आपस में बराबर हों। ${names[0]} का हिस्सा कितना है?`
        : `${rupees(total)} is shared among three friends so that ${a} times ${names[0]}'s share, ${b} times ${names[1]}'s share and ${c} times ${names[2]}'s share are equal. What is ${names[0]}'s share?`,
      right: rupees(parts[0] * unit),
      wrong: [rupees(a * unit), rupees(parts[1] * unit), rupees(parts[2] * unit)],
      steps: hi
        ? [`तीनों गुणनफल = ${L} मानें: हिस्से ${parts[0]} : ${parts[1]} : ${parts[2]}।`, `एक भाग = ${rupees(total)} ÷ ${sum} = ${rupees(unit)}।`, `${names[0]} = ${parts[0]} × ${rupees(unit)} = ${rupees(parts[0] * unit)}।`]
        : [`Call each product ${L}: the shares are ${parts[0]} : ${parts[1]} : ${parts[2]}.`, `One part = ${rupees(total)} ÷ ${sum} = ${rupees(unit)}.`, `${names[0]} = ${parts[0]} × ${rupees(unit)} = ${rupees(parts[0] * unit)}.`],
    };
  },
  (r, hi) => {
    const k = r.int(8, 30),
      [a, b, c] = r.pick([[2, 3, 4], [5, 3, 2], [4, 5, 1], [3, 2, 5], [6, 3, 2]]),
      value = (a + 2 * b + 5 * c) * k;
    return {
      body: hi
        ? `एक गुल्लक में ₹1, ₹2 और ₹5 के सिक्के ${a} : ${b} : ${c} के अनुपात में हैं और उनका कुल मूल्य ${rupees(value)} है। ₹5 के सिक्के कितने हैं?`
        : `A money box holds ₹1, ₹2 and ₹5 coins in the ratio ${a} : ${b} : ${c}, worth ${rupees(value)} in all. How many ₹5 coins are there?`,
      right: String(c * k),
      wrong: [String(k), String(b * k), String(a * k)],
      steps: hi
        ? [`सिक्के ${a}k, ${b}k, ${c}k मानें।`, `मूल्य = ${a}k + ${2 * b}k + ${5 * c}k = ${a + 2 * b + 5 * c}k = ${rupees(value)}, इसलिए k = ${k}।`, `₹5 के सिक्के = ${c} × ${k} = ${c * k}।`]
        : [`Let the coins be ${a}k, ${b}k and ${c}k.`, `Value = ${a}k + ${2 * b}k + ${5 * c}k = ${a + 2 * b + 5 * c}k = ${rupees(value)}, so k = ${k}.`, `₹5 coins = ${c} × ${k} = ${c * k}.`],
    };
  },
];

const ratioChange: Maker[] = [
  (r, hi) => {
    const a = r.int(3, 7),
      b = a + r.int(1, 3),
      k = r.int(4, 15),
      total = (a + b) * k,
      city = hi ? r.pick(HINDI_CITIES) : r.pick(CITIES);
    if (gcd(a, b) > 1) return null;
    return {
      body: hi
        ? `${city} के एक स्कूल की कक्षा में लड़कों और लड़कियों का अनुपात ${a} : ${b} है और कुल ${total} विद्यार्थी हैं। लड़कियाँ कितनी हैं?`
        : `In a class at a school in ${city}, boys and girls are in the ratio ${a} : ${b} and there are ${total} students. How many are girls?`,
      right: String(b * k),
      wrong: [String(a * k), String(k), String((b - a) * k)],
      steps: hi ? [`एक भाग = ${total} ÷ ${a + b} = ${k}।`, `लड़कियाँ = ${b} × ${k} = ${b * k}।`] : [`One part = ${total} ÷ ${a + b} = ${k}.`, `Girls = ${b} × ${k} = ${b * k}.`],
    };
  },
  (r, hi) => {
    const a = r.int(2, 5),
      b = a + r.int(1, 3),
      k = r.int(4, 12),
      add = r.int(3, 12);
    const p = a * k + add,
      q = b * k + add,
      g = gcd(p, q),
      c = p / g,
      d = q / g;
    if (c > 15 || d > 15 || gcd(a, b) > 1) return null;
    return {
      body: hi
        ? `दो संख्याओं का अनुपात ${a} : ${b} है। दोनों में ${add} जोड़ने पर अनुपात ${c} : ${d} हो जाता है। बड़ी संख्या क्या है?`
        : `Two numbers are in the ratio ${a} : ${b}. When ${add} is added to each, the ratio becomes ${c} : ${d}. What is the larger number?`,
      right: String(b * k),
      wrong: [String(a * k), String(q), String(b * add)],
      steps: hi
        ? [`संख्याएँ ${a}k और ${b}k मानें।`, `(${a}k + ${add}) × ${d} = (${b}k + ${add}) × ${c}, इसलिए k = ${k}।`, `बड़ी संख्या = ${b} × ${k} = ${b * k}।`]
        : [`Let the numbers be ${a}k and ${b}k.`, `(${a}k + ${add}) × ${d} = (${b}k + ${add}) × ${c}, so k = ${k}.`, `Larger number = ${b} × ${k} = ${b * k}.`],
    };
  },
  (r, hi) => {
    const [x, y] = people(r, 2),
      a = r.int(3, 7),
      b = a + r.int(1, 3),
      k = r.int(3, 6),
      n = r.int(4, 12);
    const p = a * k + n,
      q = b * k + n,
      g = gcd(p, q),
      c = p / g,
      d = q / g;
    if (c > 15 || d > 15 || gcd(a, b) > 1) return null;
    const X = hi ? HINDI_NAMES[x] : x,
      Y = hi ? HINDI_NAMES[y] : y;
    return {
      body: hi
        ? `${X} और ${Y} की वर्तमान आयु का अनुपात ${a} : ${b} है। ${n} वर्ष बाद यह अनुपात ${c} : ${d} होगा। ${Y} की वर्तमान आयु क्या है?`
        : `The present ages of ${X} and ${Y} are in the ratio ${a} : ${b}. After ${n} years the ratio will be ${c} : ${d}. What is ${Y}'s present age?`,
      right: b * k + (hi ? " वर्ष" : " years"),
      wrong: [a * k, q, b * n].map((v) => v + (hi ? " वर्ष" : " years")),
      steps: hi
        ? [`आयु ${a}k और ${b}k मानें।`, `(${a}k + ${n}) : (${b}k + ${n}) = ${c} : ${d}, इसलिए k = ${k}।`, `${Y} की आयु = ${b * k} वर्ष।`]
        : [`Let the ages be ${a}k and ${b}k.`, `(${a}k + ${n}) : (${b}k + ${n}) = ${c} : ${d}, so k = ${k}.`, `${Y} is ${b * k} years old.`],
    };
  },
  (r, hi) => {
    const [a, b, c, d] = r.pick([[4, 1, 2, 1], [5, 1, 5, 3], [3, 1, 3, 2], [7, 2, 7, 4], [5, 2, 5, 4], [7, 3, 7, 5]]),
      k = r.int(4, 12),
      total = (a + b) * k,
      milk = a * k,
      water = b * k;
    const add = (milk * d) / c - water;
    if (!Number.isInteger(add) || add <= 0) return null;
    const unit = hi ? " लीटर" : " litres";
    return {
      body: hi
        ? `${total} लीटर के मिश्रण में दूध और पानी का अनुपात ${a} : ${b} है। कितना पानी मिलाने पर यह अनुपात ${c} : ${d} हो जाएगा?`
        : `${total} litres of a mixture has milk and water in the ratio ${a} : ${b}. How much water must be added to make the ratio ${c} : ${d}?`,
      right: add + unit,
      wrong: [water + add, Math.round((total * d) / (c + d)), Math.abs(d - b) * k].map((v) => v + unit),
      steps: hi
        ? [`दूध = ${milk} लीटर, पानी = ${water} लीटर; दूध बदलता नहीं।`, `${c} : ${d} के लिए पानी = ${milk} × ${d}/${c} = ${(milk * d) / c} लीटर।`, `मिलाना है = ${(milk * d) / c} − ${water} = ${add} लीटर।`]
        : [`Milk = ${milk} litres, water = ${water} litres; the milk does not change.`, `For ${c} : ${d} the water must be ${milk} × ${d}/${c} = ${(milk * d) / c} litres.`, `Add ${(milk * d) / c} − ${water} = ${add} litres.`],
    };
  },
  (r, hi) => {
    // Income and expenditure in ratios with equal savings.
    const [a, b, c, d] = r.pick([[5, 4, 3, 2], [4, 3, 3, 2], [7, 5, 3, 2], [5, 3, 7, 4], [8, 7, 6, 5]]),
      unit = r.pick([1000, 2000, 3000, 4000]);
    // incomes a x, b x; spending c y, d y; each saves s
    const s = unit,
      x = (s * (c - d)) / (b * c - a * d),
      y = (a * x - s) / c;
    if (!(x > 0) || !(y > 0) || !Number.isInteger(x) || !Number.isInteger(y)) return null;
    const [p, q] = people(r, 2).map((n) => (hi ? HINDI_NAMES[n] : n));
    return {
      body: hi
        ? `${p} और ${q} की आय का अनुपात ${a} : ${b} और खर्च का अनुपात ${c} : ${d} है। दोनों में से प्रत्येक ${rupees(s)} बचाता है। ${p} की आय कितनी है?`
        : `The incomes of ${p} and ${q} are in the ratio ${a} : ${b} and their spending in the ratio ${c} : ${d}. Each saves ${rupees(s)}. What is ${p}'s income?`,
      right: rupees(a * x),
      wrong: [rupees(b * x), rupees(c * y), rupees(a * s), rupees(x), rupees(a * x + s)],
      steps: hi
        ? [`आय ${a}x, ${b}x और खर्च ${c}y, ${d}y मानें।`, `${a}x − ${c}y = ${s} और ${b}x − ${d}y = ${s}।`, `हल करने पर x = ${x}, इसलिए ${p} की आय = ${rupees(a * x)}।`]
        : [`Let incomes be ${a}x, ${b}x and spending ${c}y, ${d}y.`, `${a}x − ${c}y = ${s} and ${b}x − ${d}y = ${s}.`, `Solving, x = ${x}, so ${p}'s income is ${rupees(a * x)}.`],
    };
  },
];

/* ---------- Average ---------- */

const averageBasic: Maker[] = [
  (r, hi) => {
    const mean = r.int(20, 80),
      offsets = r.pick([[-6, -2, 1, 3, 4], [-9, 0, 2, 3, 4], [-5, -4, -1, 3, 7], [-8, 1, 1, 2, 4]]),
      values = r.mix(offsets.map((o) => o + mean)),
      city = hi ? r.pick(HINDI_CITIES) : r.pick(CITIES);
    return {
      body: hi
        ? `${city} की एक दुकान में पाँच दिनों में ${values.join(", ")} पैकेट बिके। प्रतिदिन औसत बिक्री कितनी रही?`
        : `A shop in ${city} sold ${values.join(", ")} packets on five days. What was the average daily sale?`,
      right: String(mean),
      wrong: [String(values.reduce((a, b) => a + b, 0) / 4).slice(0, 5), String(mean + 2), String(values[2])],
      steps: hi ? [`कुल = ${5 * mean}।`, `औसत = ${5 * mean} ÷ 5 = ${mean}।`] : [`Total = ${5 * mean}.`, `Average = ${5 * mean} ÷ 5 = ${mean}.`],
    };
  },
  (r, hi) => {
    const n = r.pick([5, 6, 8, 9, 11]),
      mean = r.int(24, 60),
      change = r.pick([-3, -2, 2, 3]),
      removed = n * mean - (n - 1) * (mean + change);
    if (removed <= 0) return null;
    return {
      body: hi
        ? `${n} संख्याओं का औसत ${mean} है। एक संख्या हटाने पर बाकी संख्याओं का औसत ${mean + change} हो जाता है। हटाई गई संख्या क्या है?`
        : `The average of ${n} numbers is ${mean}. When one number is removed, the average of the rest is ${mean + change}. Which number was removed?`,
      right: String(removed),
      wrong: [String(mean - change), String(mean + change), String(removed + mean)],
      steps: hi
        ? [`पहले कुल = ${n} × ${mean} = ${n * mean}।`, `बाद में कुल = ${n - 1} × ${mean + change} = ${(n - 1) * (mean + change)}।`, `हटाई गई = ${n * mean} − ${(n - 1) * (mean + change)} = ${removed}।`]
        : [`Old total = ${n} × ${mean} = ${n * mean}.`, `New total = ${n - 1} × ${mean + change} = ${(n - 1) * (mean + change)}.`, `Removed = ${n * mean} − ${(n - 1) * (mean + change)} = ${removed}.`],
    };
  },
  (r, hi) => {
    const a = r.pick([20, 24, 30, 36]),
      b = r.pick([12, 16, 18, 40]),
      x = r.int(40, 60),
      y = x + r.pick([5, 10, 15, 20]);
    const top = a * x + b * y;
    if (top % (a + b)) return null;
    return {
      body: hi
        ? `एक कक्षा के ${a} विद्यार्थियों का औसत अंक ${x} और दूसरी कक्षा के ${b} विद्यार्थियों का औसत अंक ${y} है। सभी विद्यार्थियों का औसत अंक क्या है?`
        : `${a} students of one section average ${x} marks and ${b} students of another average ${y} marks. What is the average of all of them?`,
      right: String(top / (a + b)),
      wrong: [mixed(x + y, 2), mixed(a * y + b * x, a + b), String(y)],
      steps: hi
        ? [`कुल अंक = ${a} × ${x} + ${b} × ${y} = ${top}।`, `कुल विद्यार्थी = ${a + b}।`, `औसत = ${top} ÷ ${a + b} = ${top / (a + b)}।`]
        : [`Total marks = ${a} × ${x} + ${b} × ${y} = ${top}.`, `Students = ${a + b}.`, `Average = ${top} ÷ ${a + b} = ${top / (a + b)}.`],
    };
  },
  (r, hi) => {
    const k = r.pick([5, 6, 7]),
      n = 2 * k - 1,
      all = r.int(40, 60),
      first = all + r.int(-4, 4),
      last = all + r.int(-4, 4);
    const middle = k * first + k * last - n * all;
    if (middle <= 0 || middle === all) return null;
    return {
      body: hi
        ? `${n} संख्याओं का औसत ${all} है। पहली ${k} संख्याओं का औसत ${first} और आखिरी ${k} संख्याओं का औसत ${last} है। ${k}वीं संख्या क्या है?`
        : `The average of ${n} numbers is ${all}. The first ${k} average ${first} and the last ${k} average ${last}. What is number ${k} in the list?`,
      right: String(middle),
      wrong: [mixed(first + last, 2), String(n * all - (k - 1) * (first + last)), String(2 * all - first)],
      steps: hi
        ? [`पहली और आखिरी ${k} का कुल = ${k * first} + ${k * last} = ${k * (first + last)}; बीच की संख्या दो बार गिनी गई।`, `सभी का कुल = ${n} × ${all} = ${n * all}।`, `बीच की संख्या = ${k * (first + last)} − ${n * all} = ${middle}।`]
        : [`First ${k} plus last ${k} = ${k * first} + ${k * last} = ${k * (first + last)}; the middle one is counted twice.`, `Total of all = ${n} × ${all} = ${n * all}.`, `Middle number = ${k * (first + last)} − ${n * all} = ${middle}.`],
    };
  },
  (r, hi) => {
    const n = r.pick([24, 29, 35, 39]),
      mean = r.int(12, 16),
      rise = 1,
      teacher = mean + rise * (n + 1);
    const unit = hi ? " वर्ष" : " years";
    return {
      body: hi
        ? `${n} विद्यार्थियों की औसत आयु ${mean} वर्ष है। शिक्षक की आयु जोड़ने पर औसत ${rise} वर्ष बढ़ जाता है। शिक्षक की आयु क्या है?`
        : `The average age of ${n} students is ${mean} years. With the teacher's age included, the average rises by ${rise} year. How old is the teacher?`,
      right: teacher + unit,
      wrong: [mean + rise, mean + n, teacher + rise * n].map((v) => v + unit),
      steps: hi
        ? [`विद्यार्थियों का कुल = ${n} × ${mean} = ${n * mean}।`, `शिक्षक सहित कुल = ${n + 1} × ${mean + rise} = ${(n + 1) * (mean + rise)}।`, `शिक्षक की आयु = ${(n + 1) * (mean + rise)} − ${n * mean} = ${teacher} वर्ष।`]
        : [`Students total = ${n} × ${mean} = ${n * mean}.`, `With the teacher = ${n + 1} × ${mean + rise} = ${(n + 1) * (mean + rise)}.`, `The teacher's age = ${(n + 1) * (mean + rise)} − ${n * mean} = ${teacher} years.`],
    };
  },
];

const averageChange: Maker[] = [
  (r, hi) => {
    const n = r.pick([8, 10, 12]),
      rise = r.pick([1.5, 2, 2.5, 3]),
      old = r.int(45, 60),
      now = old + n * rise;
    if (!Number.isInteger(now)) return null;
    const unit = hi ? " किग्रा" : " kg";
    return {
      body: hi
        ? `${n} लोगों के समूह में ${old} किग्रा वाले एक व्यक्ति की जगह नया व्यक्ति आता है और औसत वज़न ${rise} किग्रा बढ़ जाता है। नए व्यक्ति का वज़न क्या है?`
        : `In a group of ${n} people, a person weighing ${old} kg is replaced by a newcomer and the average weight rises by ${rise} kg. What does the newcomer weigh?`,
      right: now + unit,
      wrong: [old + rise, old - n * rise, n * rise].map((v) => v + unit),
      steps: hi
        ? [`कुल वज़न ${n} × ${rise} = ${n * rise} किग्रा बढ़ा।`, `नया वज़न = ${old} + ${n * rise} = ${now} किग्रा।`]
        : [`The total weight rose by ${n} × ${rise} = ${n * rise} kg.`, `Newcomer = ${old} + ${n * rise} = ${now} kg.`],
    };
  },
  (r, hi) => {
    const [x] = people(r, 1),
      n = r.pick([10, 12, 15, 17, 20]),
      rise = r.pick([2, 3, 4]),
      before = r.int(28, 42),
      score = before + rise * n;
    const X = hi ? HINDI_NAMES[x] : x;
    return {
      body: hi
        ? `${n}वीं पारी में ${score} रन बनाने से ${X} का औसत ${rise} रन बढ़ जाता है। ${n}वीं पारी के बाद औसत क्या है?`
        : `${X} scores ${score} runs in innings number ${n}, and the average goes up by ${rise} runs. What is the average after that innings?`,
      right: String(before + rise),
      wrong: [String(before), String(score - rise * n - rise), String(Math.round(score / n) + rise)],
      steps: hi
        ? [`पहले का औसत x मानें: ${n - 1}x + ${score} = ${n}(x + ${rise})।`, `x = ${score} − ${n * rise} = ${before}।`, `नया औसत = ${before} + ${rise} = ${before + rise}।`]
        : [`Let the old average be x: ${n - 1}x + ${score} = ${n}(x + ${rise}).`, `x = ${score} − ${n * rise} = ${before}.`, `New average = ${before} + ${rise} = ${before + rise}.`],
    };
  },
  (r, hi) => {
    const n = r.pick([10, 20, 25, 40, 50]),
      mean = r.int(40, 70),
      right = r.int(50, 95),
      wrong = right - r.pick([20, 30, -20, -30, 40]);
    const fixed = mean + (right - wrong) / n;
    if (wrong <= 0 || !Number.isInteger(fixed * 2)) return null;
    return {
      body: hi
        ? `${n} विद्यार्थियों का औसत अंक ${mean} निकाला गया। बाद में पता चला कि एक विद्यार्थी के ${right} की जगह ${wrong} अंक लिख दिए गए थे। सही औसत क्या है?`
        : `The average marks of ${n} students came to ${mean}. It was then found that one student's ${right} had been entered as ${wrong}. What is the correct average?`,
      right: String(fixed),
      wrong: [String(mean - (right - wrong) / n), String(mean + right - wrong), String(fixed + (right - wrong) / n)],
      steps: hi
        ? [`कुल में अंतर = ${right} − ${wrong} = ${right - wrong}।`, `औसत में अंतर = ${right - wrong} ÷ ${n} = ${(right - wrong) / n}।`, `सही औसत = ${fixed}।`]
        : [`The total is off by ${right} − ${wrong} = ${right - wrong}.`, `The average is off by ${right - wrong} ÷ ${n} = ${(right - wrong) / n}.`, `Correct average = ${fixed}.`],
    };
  },
  (r, hi) => {
    const n = r.pick([5, 6, 7, 8]),
      mean = r.int(24, 30),
      fall = 1,
      joins = mean - fall * (n + 1);
    // A player of a team is not a child of seven.
    if (joins < 17) return null;
    const unit = hi ? " वर्ष" : " years";
    return {
      body: hi
        ? `एक टीम के ${n} खिलाड़ियों की औसत आयु ${mean} वर्ष है। नए खिलाड़ी के आने पर औसत आयु ${fall} वर्ष घट जाती है। नए खिलाड़ी की आयु क्या है?`
        : `The average age of ${n} players in a team is ${mean} years. When one more player joins, the average falls by ${fall} year${fall > 1 ? "s" : ""}. How old is the new player?`,
      right: joins + unit,
      wrong: [mean - fall, mean - fall * n, mean + fall * (n + 1)].map((v) => v + unit),
      steps: hi
        ? [`पहले कुल = ${n} × ${mean} = ${n * mean}।`, `अब कुल = ${n + 1} × ${mean - fall} = ${(n + 1) * (mean - fall)}।`, `नए खिलाड़ी की आयु = ${(n + 1) * (mean - fall)} − ${n * mean} = ${joins} वर्ष।`]
        : [`Old total = ${n} × ${mean} = ${n * mean}.`, `New total = ${n + 1} × ${mean - fall} = ${(n + 1) * (mean - fall)}.`, `The new player's age = ${(n + 1) * (mean - fall)} − ${n * mean} = ${joins} years.`],
    };
  },
  (r, hi) => {
    const m = r.pick([3, 4, 5]),
      a = r.int(30, 50),
      b = a + r.int(4, 10),
      overall = a + r.int(1, 3);
    const top = m * (b - overall),
      others = top / (overall - a);
    if (b <= overall || !Number.isInteger(others) || others === m) return null;
    return {
      body: hi
        ? `एक दफ़्तर के ${m} अधिकारियों का औसत वेतन ${rupees(b * 1000)}, बाकी कर्मचारियों का ${rupees(a * 1000)} और सभी का ${rupees(overall * 1000)} है। बाकी कर्मचारी कितने हैं?`
        : `In an office the ${m} officers average ${rupees(b * 1000)}, the other workers average ${rupees(a * 1000)}, and everyone together averages ${rupees(overall * 1000)}. How many other workers are there?`,
      right: String(others),
      wrong: [String(Math.round((m * (overall - a)) / (b - overall)) || others + 1), String(others + m), String(m * (b - a))],
      steps: hi
        ? [`अधिकारी औसत से ${rupees((b - overall) * 1000)} ऊपर, बाकी ${rupees((overall - a) * 1000)} नीचे हैं।`, `ऊपर का कुल = नीचे का कुल: ${m} × ${b - overall} = n × ${overall - a}।`, `n = ${others}।`]
        : [`Officers are ${rupees((b - overall) * 1000)} above the overall average; others are ${rupees((overall - a) * 1000)} below it.`, `Excess equals shortfall: ${m} × ${b - overall} = n × ${overall - a}.`, `n = ${others}.`],
    };
  },
];

/* ---------- Percentages, profit and interest ---------- */

const percentChange: Maker[] = [
  (r) => {
    const price = r.int(4, 40) * 100,
      p = r.pick([5, 10, 15, 20, 25]);
    return {
      body: `The price of a ceiling fan in ${r.pick(CITIES)} is ${rupees(price)}. It rises by ${p}%. What is the new price?`,
      right: rupees((price * (100 + p)) / 100),
      wrong: [rupees(price + p), rupees((price * (100 - p)) / 100), rupees((price * p) / 100)],
      steps: [`Increase = ${p}% of ${rupees(price)} = ${rupees((price * p) / 100)}.`, `New price = ${rupees((price * (100 + p)) / 100)}.`],
    };
  },
  (r) => {
    const up = r.pick([10, 20, 25, 30, 40]),
      down = r.pick([10, 20, 25, 30]),
      net = ((100 + up) * (100 - down)) / 100 - 100;
    if (!Number.isInteger(net) || net === 0) return null;
    const word = (v: number) => Math.abs(v) + "% " + (v > 0 ? "increase" : "decrease");
    return {
      body: `A shop in ${r.pick(CITIES)} raises the price of a mixer by ${up}% and later offers ${down}% off the new price. What is the net change?`,
      right: word(net),
      wrong: [word(up - down || 5), word(-net), word(net + (up * down) / 100)],
      steps: [`Take ₹100. After the rise: ₹${100 + up}.`, `After ${down}% off: ₹${100 + up} × ${(100 - down) / 100} = ₹${100 + net}.`, `Net: ${word(net)}.`],
    };
  },
  (r) => {
    const price = r.int(6, 60) * 100,
      up = r.pick([20, 25, 50]),
      down = r.pick([10, 20]),
      final = (price * (100 + up) * (100 - down)) / 10000;
    if (!Number.isInteger(final)) return null;
    return {
      body: `A rent was raised by ${up}% and then lowered by ${down}% of the raised amount. It is now ${rupees(final)}. What was it at first?`,
      right: rupees(price),
      wrong: [rupees(Math.round((final * (100 - up + down)) / 100)), rupees(Math.round((final * 100) / (100 + up - down))), rupees(Math.round((final * (100 + down) * (100 - up)) / 10000))],
      steps: [`Let the first rent be x.`, `x × ${(100 + up) / 100} × ${(100 - down) / 100} = ${rupees(final)}.`, `x = ${rupees(price)}.`],
    };
  },
  (r) => {
    const p = r.pick([20, 25, 50, 60]),
      back = (p * 100) / (100 + p),
      fraction = mixed(100 * p, 100 + p) + "%";
    return {
      body: `The price of onions at a market in ${r.pick(CITIES)} rises by ${p}%. By what percent must it now fall to return to the old price?`,
      right: fraction,
      wrong: [p + "%", mixed(100 * p, 100 - p) + "%", Math.round(back) + 5 + "%"],
      steps: [`Take ₹100: the new price is ₹${100 + p}.`, `Fall needed = ₹${p} on ₹${100 + p}.`, `Fall percent = ${p}/${100 + p} × 100 = ${fraction}.`],
    };
  },
  (r) => {
    const base = r.int(2, 20) * 4000,
      a = r.pick([5, 10, 20]),
      b = r.pick([5, 10, 25]),
      after = (base * (100 + a) * (100 + b)) / 10000;
    if (!Number.isInteger(after)) return null;
    return {
      body: `A town had ${inr(base)} people. The number rose by ${a}% in the first year and by ${b}% in the second. How many live there now?`,
      right: inr(after),
      wrong: [inr((base * (100 + a + b)) / 100), inr((base * (100 + a)) / 100), inr((base * (100 + b)) / 100)],
      steps: [`After year one: ${inr(base)} × ${(100 + a) / 100} = ${inr((base * (100 + a)) / 100)}.`, `After year two: × ${(100 + b) / 100} = ${inr(after)}.`],
    };
  },
];

const percentCompare: Maker[] = [
  (r) => {
    const [x, y] = people(r, 2),
      p = r.pick([20, 25, 50, 60]),
      less = mixed(100 * p, 100 + p) + "%";
    return {
      body: `${x} earns ${p}% more than ${y}. By what percent does ${y} earn less than ${x}?`,
      right: less,
      wrong: [p + "%", mixed(100 * p, 100 - p) + "%", 100 - p + "%"],
      steps: [`If ${y} earns 100, ${x} earns ${100 + p}.`, `${y} is ${p} short of ${x}'s ${100 + p}.`, `${p}/${100 + p} × 100 = ${less}.`],
    };
  },
  (r) => {
    const max = r.int(3, 12) * 100,
      pass = r.pick([33, 35, 40, 45]),
      got = pass - r.pick([5, 8, 10]),
      short = ((pass - got) * max) / 100,
      high = pass + r.pick([7, 12, 15, 20]),
      over = ((high - pass) * max) / 100;
    const [x, y] = people(r, 2);
    return {
      body: `${x} scores ${got}% in a test and misses the pass mark by ${short} marks. The pass mark is ${pass}%. ${y} scores ${high}% in the same test. By how many marks does ${y} clear the pass mark?`,
      right: String(over),
      wrong: [String((high * max) / 100), String(((high - got) * max) / 100), String(high - pass)],
      steps: [`The gap ${pass}% − ${got}% = ${pass - got}% is ${short} marks.`, `Maximum = ${short} × 100 ÷ ${pass - got} = ${max}.`, `${y} is ${high}% − ${pass}% = ${high - pass}% above the pass mark: ${over} marks.`],
    };
  },
  (r) => {
    const win = r.pick([54, 55, 56, 60, 65]),
      total = r.int(4, 30) * 500,
      margin = ((2 * win - 100) * total) / 100;
    return {
      body: `In an election with two candidates, the winner got ${win}% of the votes and won by ${inr(margin)} votes. How many votes were cast in all?`,
      right: inr(total),
      wrong: [inr(Math.round((margin * 100) / win)), inr(Math.round((margin * 100) / (100 - win))), inr(Math.round((margin * 100) / (win - 50)))],
      steps: [`The loser got ${100 - win}%.`, `Margin = ${win}% − ${100 - win}% = ${2 * win - 100}% = ${inr(margin)}.`, `Total = ${inr(margin)} × 100 ÷ ${2 * win - 100} = ${inr(total)}.`],
    };
  },
];

const profit: Maker[] = [
  (r) => {
    const cp = r.int(4, 40) * 50,
      p = r.pick([10, 12, 20, 25, 30]);
    return {
      body: `A shopkeeper in ${r.pick(CITIES)} buys a school bag for ${rupees(cp)} and sells it at a profit of ${p}%. What is the selling price?`,
      right: rupees((cp * (100 + p)) / 100),
      wrong: [rupees(cp + p), rupees((cp * (100 - p)) / 100), rupees((cp * p) / 100)],
      steps: [`Profit = ${p}% of ${rupees(cp)} = ${rupees((cp * p) / 100)}.`, `Selling price = ${rupees((cp * (100 + p)) / 100)}.`],
    };
  },
  (r) => {
    const cp = r.int(4, 40) * 100,
      mark = r.pick([25, 40, 50, 60]),
      off = r.pick([10, 15, 20, 25]),
      net = ((100 + mark) * (100 - off)) / 100 - 100;
    if (!Number.isInteger(net) || net <= 0) return null;
    return {
      body: `A trader marks goods that cost ${rupees(cp)} at ${mark}% above cost and then allows a ${off}% discount. What is the profit percent?`,
      right: net + "%",
      wrong: [mark - off + "%", mark + "%", net + (mark * off) / 100 + "%"],
      steps: [`Marked price = ${rupees((cp * (100 + mark)) / 100)}.`, `Selling price = ${rupees((cp * (100 + net)) / 100)}.`, `Profit on cost = ${net}%.`],
    };
  },
  (r) => {
    const cp = r.int(4, 40) * 100,
      loss = r.pick([10, 20]),
      gain = r.pick([10, 20, 25]),
      sp = (cp * (100 - loss)) / 100,
      want = (cp * (100 + gain)) / 100;
    return {
      body: `By selling a cycle for ${rupees(sp)}, a dealer loses ${loss}%. At what price must it be sold to gain ${gain}%?`,
      right: rupees(want),
      wrong: [rupees((sp * (100 + gain)) / 100), rupees((sp * (100 + gain + loss)) / 100), rupees(cp)],
      steps: [`${100 - loss}% of cost = ${rupees(sp)}, so cost = ${rupees(cp)}.`, `For ${gain}% gain, price = ${rupees(cp)} × ${(100 + gain) / 100} = ${rupees(want)}.`],
    };
  },
  (r) => {
    const p = r.pick([10, 20, 25]),
      sp = r.pick([1980, 2376, 4950, 3960, 7920].filter((v) => (v * 100) % (100 + p) === 0 && (v * 100) % (100 - p) === 0));
    if (!sp) return null;
    const c1 = (sp * 100) / (100 + p),
      c2 = (sp * 100) / (100 - p),
      loss = c1 + c2 - 2 * sp;
    return {
      body: `Two chairs are sold for ${rupees(sp)} each, one at a ${p}% gain and the other at a ${p}% loss. What is the overall result?`,
      right: "Loss of " + rupees(loss),
      wrong: ["No profit, no loss", "Profit of " + rupees(loss), "Loss of " + rupees((sp * 2 * p) / 100)],
      steps: [`Costs: ${rupees(sp)} × 100/${100 + p} = ${rupees(c1)} and ${rupees(sp)} × 100/${100 - p} = ${rupees(c2)}.`, `Total cost ${rupees(c1 + c2)}, total sale ${rupees(2 * sp)}.`, `Loss = ${rupees(loss)}.`],
    };
  },
  (r) => {
    const mp = r.int(5, 50) * 100,
      off = r.pick([10, 20, 25]),
      gain = r.pick([20, 25, 50]),
      sp = (mp * (100 - off)) / 100,
      cp = (sp * 100) / (100 + gain);
    if (!Number.isInteger(cp)) return null;
    return {
      body: `After a ${off}% discount on the marked price of ${rupees(mp)}, a shopkeeper still gains ${gain}%. What did the article cost him?`,
      right: rupees(cp),
      wrong: [rupees((sp * (100 - gain)) / 100), rupees((mp * (100 - off - gain)) / 100), rupees(Math.round((mp * 100) / (100 + gain)))],
      steps: [`Selling price = ${rupees(mp)} × ${(100 - off) / 100} = ${rupees(sp)}.`, `This is ${100 + gain}% of cost.`, `Cost = ${rupees(sp)} × 100/${100 + gain} = ${rupees(cp)}.`],
    };
  },
];

const interest: Maker[] = [
  (r) => {
    const p = r.int(2, 30) * 1000,
      rate = r.pick([5, 6, 8, 10, 12]),
      t = r.int(2, 5);
    return {
      body: `What is the simple interest on ${rupees(p)} at ${rate}% a year for ${t} years?`,
      right: rupees((p * rate * t) / 100),
      wrong: [rupees((p * rate) / 100), rupees(p + (p * rate * t) / 100), rupees((p * t) / 100)],
      steps: [`SI = P × R × T ÷ 100.`, `SI = ${rupees(p)} × ${rate} × ${t} ÷ 100 = ${rupees((p * rate * t) / 100)}.`],
    };
  },
  (r) => {
    const p = r.int(4, 40) * 500,
      rate = r.pick([5, 6, 8, 10, 12]),
      a = 3,
      b = 5,
      A = p + (p * rate * a) / 100,
      B = p + (p * rate * b) / 100;
    return {
      body: `A sum at simple interest becomes ${rupees(A)} in ${a} years and ${rupees(B)} in ${b} years. What is the sum?`,
      right: rupees(p),
      wrong: [rupees(B - A), rupees(A - (B - A)), rupees(A - ((B - A) / 2) * 2)],
      steps: [`Interest for ${b - a} years = ${rupees(B)} − ${rupees(A)} = ${rupees(B - A)}.`, `One year = ${rupees((B - A) / 2)}.`, `Sum = ${rupees(A)} − ${a} × ${rupees((B - A) / 2)} = ${rupees(p)}.`],
    };
  },
  (r) => {
    const p = r.int(2, 20) * 1000,
      rate = r.pick([5, 8, 10, 12]),
      t = r.int(2, 4),
      A = p + (p * rate * t) / 100;
    return {
      body: `At what yearly rate of simple interest will ${rupees(p)} grow to ${rupees(A)} in ${t} years?`,
      right: rate + "%",
      wrong: [mixed(A * 100, p * t) + "%", (A - p) / t / 100 + "%", rate * t + "%"],
      steps: [`Interest = ${rupees(A - p)}.`, `Rate = ${rupees(A - p)} × 100 ÷ (${rupees(p)} × ${t}) = ${rate}%.`],
    };
  },
];

/* ---------- Number series ---------- */

const series: Maker[] = [
  (r) => {
    const a = r.int(3, 30),
      d = r.int(4, 13),
      t = Array.from({ length: 6 }, (_, i) => a + i * d);
    return {
      body: `Find the next number: ${t.slice(0, 5).join(", ")}, ?`,
      right: String(t[5]),
      wrong: [String(t[5] + 2), String(t[5] - 1), String(t[4] + d + d)],
      steps: [`Each number is ${d} more than the one before.`, `${t[4]} + ${d} = ${t[5]}.`],
    };
  },
  (r) => {
    const t = [r.int(2, 20)],
      first = r.int(2, 7),
      grow = r.int(2, 5);
    for (let i = 0; i < 5; i++) t.push(t[i] + first + grow * i);
    return {
      body: `Find the next number: ${t.slice(0, 5).join(", ")}, ?`,
      right: String(t[5]),
      wrong: [String(t[4] + first + grow * 3), String(t[5] + grow), String(t[4] + t[3] - t[2])],
      steps: [`Differences: ${t.slice(1, 5).map((v, i) => v - t[i]).join(", ")}; they rise by ${grow}.`, `Next difference ${first + grow * 4}, so ${t[4]} + ${first + grow * 4} = ${t[5]}.`],
    };
  },
  (r) => {
    const k = r.pick([2, 3]),
      c = r.pick([-2, -1, 1, 2, 3]),
      t = [r.int(3, 7)];
    for (let i = 0; i < 5; i++) t.push(t[i] * k + c);
    const sign = c < 0 ? "− " + -c : "+ " + c;
    return {
      body: `Find the next number: ${t.slice(0, 5).join(", ")}, ?`,
      right: String(t[5]),
      wrong: [String(t[4] * k), String(t[5] - 2 * c), String(2 * t[4] - t[3])],
      steps: [`Each number is the previous one × ${k} ${sign}.`, `${t[4]} × ${k} ${sign} = ${t[5]}.`],
    };
  },
  (r) => {
    const a = r.int(2, 9),
      d = r.int(3, 6),
      b = r.int(40, 70),
      e = r.int(4, 8);
    const t = [a, b, a + d, b - e, a + 2 * d, b - 2 * e, a + 3 * d, b - 3 * e];
    return {
      body: `Find the next number: ${t.slice(0, 7).join(", ")}, ?`,
      right: String(t[7]),
      wrong: [String(a + 4 * d), String(t[6] + d), String(b - 4 * e)],
      steps: [`Two series take turns. The 1st, 3rd, 5th… numbers rise by ${d}.`, `The 2nd, 4th, 6th… numbers fall by ${e}.`, `The 8th number is ${b - 2 * e} − ${e} = ${t[7]}.`],
    };
  },
];

/* ---------- Coding ---------- */

export const pos = (c: string) => c.charCodeAt(0) - 64;
const chr = (n: number) => String.fromCharCode(65 + ((((n - 1) % 26) + 26) % 26));
export const places = (k: number) => (k === 1 ? "1 place" : k + " places");
export const WORDS = ["TABLE", "CHAIR", "PLANT", "MANGO", "RIVER", "CLOCK", "BREAD", "TIGER", "HOUSE", "LIGHT", "PAPER", "STONE", "CLOUD", "TRAIN", "SPOON", "BRUSH", "GRAPE", "SHIRT", "WATER", "MUSIC", "OCEAN", "PEARL", "CAMEL", "HORSE", "LEMON", "SUGAR", "FLOUR", "GLASS", "PAINT", "QUILT", "BENCH", "FRUIT", "SHEEP", "WHEAT", "CANDLE", "GARDEN", "MARKET", "SILVER", "PENCIL", "BOTTLE", "BASKET", "WINDOW"];
export const shift = (w: string, k: (i: number) => number) => [...w].map((c, i) => chr(pos(c) + k(i))).join("");

const coding: Maker[] = [
  (r) => {
    const [a, b] = r.mix(WORDS),
      k = r.int(1, 5);
    return {
      body: `In a certain code ${a} is written as ${shift(a, () => k)}. How is ${b} written in that code?`,
      right: shift(b, () => k),
      wrong: [shift(b, () => -k), shift(b, () => k + 1), shift(b, (i) => (i ? k : k + 1))],
      steps: [`Each letter moves ${places(k)} forward.`, `${b} becomes ${shift(b, () => k)}.`],
    };
  },
  (r) => {
    const [a, b] = r.mix(WORDS),
      k = r.int(1, 4),
      code = (w: string) => shift([...w].reverse().join(""), () => k);
    return {
      body: `In a certain code ${a} is written as ${code(a)}. How is ${b} written in that code?`,
      right: code(b),
      wrong: [shift(b, () => k), [...b].reverse().join(""), shift([...b].reverse().join(""), () => -k)],
      steps: [`The word is reversed: ${[...b].reverse().join("")}.`, `Then each letter moves ${places(k)} forward: ${code(b)}.`],
    };
  },
  (r) => {
    const [a, b] = r.mix(WORDS),
      k = r.int(1, 3),
      code = (w: string) => shift(w, (i) => (i % 2 ? -k : k));
    return {
      body: `In a certain code ${a} is written as ${code(a)}. How is ${b} written in that code?`,
      right: code(b),
      wrong: [shift(b, () => k), shift(b, (i) => (i % 2 ? k : -k)), shift(b, (i) => i + 1)],
      steps: [`Letters in odd places move ${k} forward; letters in even places move ${k} back.`, `Applying this to ${b} gives ${code(b)}.`],
    };
  },
  (r) => {
    const [a, c, b] = r.mix(WORDS),
      sum = (w: string) => [...w].reduce((n, c) => n + pos(c), 0);
    // The two examples must not carry one code.
    if (sum(a) === sum(c)) return null;
    return {
      // One example fits many rules; two fix it.
      body: `In a certain code ${a} is written as ${sum(a) * 2} and ${c} as ${sum(c) * 2}. How is ${b} written in that code?`,
      right: String(sum(b) * 2),
      wrong: [String(sum(b)), String(sum(b) + sum(a)), String(sum(b) * 2 + 2)],
      steps: [`The letter positions of ${a} add to ${sum(a)} and those of ${c} to ${sum(c)}: each code is double the sum.`, `${b}: ${[...b].map(pos).join(" + ")} = ${sum(b)}; double is ${sum(b) * 2}.`],
    };
  },
  (r) => {
    const [a, b] = r.mix(WORDS),
      code = (w: string) => [...w].map((c) => chr(27 - pos(c))).join("");
    return {
      body: `In a certain code ${a} is written as ${code(a)}. How is ${b} written in that code?`,
      right: code(b),
      wrong: [shift(b, () => 13), [...code(b)].reverse().join(""), shift(code(b), (i) => (i === 4 ? 1 : 0))],
      steps: [`Each letter is replaced by its opposite: A with Z, B with Y (positions add to 27).`, `${b} becomes ${code(b)}.`],
    };
  },
];

/* ---------- Direction sense ---------- */

export const COMPASS = ["North", "East", "South", "West"];
const STEP = [[0, 1], [1, 0], [0, -1], [-1, 0]];
export type Move = { turn: 0 | 1 | 3 | 2; length: number };
/** Where a walk ends: position and heading after each move is "turn, then walk". */
export function walk(start: number, moves: Move[]) {
  let heading = start,
    x = 0,
    y = 0;
  const path = [[0, 0]],
    headings: number[] = [];
  for (const m of moves) {
    heading = (heading + m.turn) % 4;
    headings.push(heading);
    x += STEP[heading][0] * m.length;
    y += STEP[heading][1] * m.length;
    path.push([x, y]);
  }
  return { x, y, heading, path, headings };
}
export function bearing(x: number, y: number) {
  const ns = y > 0 ? "North" : y < 0 ? "South" : "",
    ew = x > 0 ? "East" : x < 0 ? "West" : "";
  return ns && ew ? ns + "-" + ew.toLowerCase() : ns || ew;
}
export const ALL_BEARINGS = ["North", "East", "South", "West", "North-east", "South-east", "South-west", "North-west"];
export const turnWord = (t: number) => (t === 1 ? "turns right" : t === 3 ? "turns left" : t === 2 ? "turns back (half a circle)" : "goes on");
export const story = (name: string, start: number, moves: Move[]) =>
  moves
    .map((m, i) =>
      i === 0 ? `${name} walks ${m.length} m towards the ${COMPASS[(start + m.turn) % 4].toLowerCase()}` : `${i === moves.length - 1 ? "then " : ""}${turnWord(m.turn)} and walks ${m.length} m`,
    )
    .join(", ") + ".";

/** A walk that ends off the starting lines at a whole-number distance. */
export function triangle(r: Rand, legs: number) {
  for (let tries = 0; tries < 500; tries++) {
    const [p, q] = r.pick([[3, 4], [6, 8], [5, 12], [9, 12], [8, 15], [12, 16], [7, 24], [15, 20]]);
    const dx = r.int(0, 1) ? p : q,
      dy = dx === p ? q : p;
    const start = r.int(0, 3);
    const moves: Move[] = [{ turn: 0, length: r.int(2, 20) }];
    for (let i = 1; i < legs; i++) moves.push({ turn: r.pick<1 | 3>([1, 3]), length: r.int(2, 20) });
    const end = walk(start, moves);
    // Bend the last two legs so the end lands dx, dy away.
    const h = end.headings,
      fix = (index: number) => {
        const axis = h[index] % 2 === 1 ? 0 : 1,
          want = axis === 0 ? Math.sign(end.x || 1) * dx : Math.sign(end.y || 1) * dy,
          have = axis === 0 ? end.x : end.y;
        const length = moves[index].length + (want - have) * (axis === 0 ? STEP[h[index]][0] : STEP[h[index]][1]);
        return length > 1 && length <= 40 ? length : 0;
      };
    const a = legs - 1,
      b = legs - 2,
      la = fix(a),
      lb = fix(b);
    if (!la || !lb || h[a] % 2 === h[b] % 2) continue;
    moves[a] = { ...moves[a], length: la };
    moves[b] = { ...moves[b], length: lb };
    const final = walk(start, moves);
    if (Math.abs(final.x) * Math.abs(final.y) !== p * q) continue;
    return { start, moves, ...final, distance: Math.hypot(final.x, final.y) };
  }
  return null;
}

export const drawn = (caption: string, walks: number[][][], legs = true): Figure => ({ type: "path", caption, walks, legs });
export const net = (x: number, y: number, unit = "m") =>
  `Net movement: ${Math.abs(x)} ${unit} ${x > 0 ? "east" : "west"} and ${Math.abs(y)} ${unit} ${y > 0 ? "north" : "south"}.`;
/** The walk in words, one leg to a line, with the way the walker faces on each. */
export const legs = (w: { moves: Move[]; headings: number[] }) => "Legs in order: " + w.moves.map((m, i) => `${m.length} m ${COMPASS[w.headings[i]].toLowerCase()}`).join(", ") + ".";

const direction: Maker[] = [
  (r) => {
    const [x] = people(r, 1),
      start = r.int(0, 3),
      turns = r.mix<1 | 3 | 2>([r.pick<1 | 3>([1, 3]), r.pick<1 | 3>([1, 3]), 2]);
    const end = turns.reduce((h, t) => (h + t) % 4, start);
    return {
      body: `${x} stands facing ${COMPASS[start].toLowerCase()}. ${x} ${turns.map(turnWord).join(", then ")}. Which way is ${x} facing now?`,
      right: COMPASS[end],
      wrong: r.mix(COMPASS.filter((c) => c !== COMPASS[end])),
      steps: [`Take the turns one at a time: ${[start, ...turns.map((_, i) => turns.slice(0, i + 1).reduce((h, t) => (h + t) % 4, start))].map((h) => COMPASS[h]).join(" → ")}.`],
    };
  },
  (r) => {
    const [x] = people(r, 1),
      w = triangle(r, 3);
    if (!w) return null;
    const total = w.moves.reduce((n, m) => n + m.length, 0);
    return {
      body: `${story(x, w.start, w.moves)} How far is ${x} from the starting point, in a straight line?`,
      right: w.distance + " m",
      wrong: [total + " m", Math.abs(w.x) + Math.abs(w.y) + " m", Math.max(Math.abs(w.x), Math.abs(w.y)) + " m"],
      steps: [legs(w), net(w.x, w.y), `Distance = √(${Math.abs(w.x)}² + ${Math.abs(w.y)}²) = ${w.distance} m.`],
      figures: [drawn("The path walked, north at the top", [w.path])],
    };
  },
  (r) => {
    const [x] = people(r, 1),
      w = triangle(r, 4);
    if (!w) return null;
    const where = bearing(w.x, w.y);
    return {
      body: `${story(x, w.start, w.moves)} How far and in which direction is ${x} now from the starting point?`,
      right: w.distance + " m, " + where,
      wrong: [w.distance + " m, " + bearing(-w.x, -w.y), Math.abs(w.x) + Math.abs(w.y) + " m, " + where, w.distance + " m, " + bearing(-w.x, w.y)],
      steps: [legs(w), net(w.x, w.y), `Distance = √(${Math.abs(w.x)}² + ${Math.abs(w.y)}²) = ${w.distance} m.`, `Seen from the start, the end is to the ${where}.`],
      figures: [drawn("The path walked, north at the top", [w.path])],
    };
  },
  (r) => {
    // Backwards: where the start lies, seen from the end.
    const [x] = people(r, 1),
      w = triangle(r, 3);
    if (!w) return null;
    const back = bearing(-w.x, -w.y);
    return {
      body: `${story(x, w.start, w.moves)} In which direction is the starting point from where ${x} now stands?`,
      right: back,
      wrong: [bearing(w.x, w.y), bearing(-w.x, w.y), bearing(w.x, -w.y), ...r.mix(ALL_BEARINGS)],
      steps: [legs(w), `So the end is ${Math.abs(w.x)} m ${w.x > 0 ? "east" : "west"} and ${Math.abs(w.y)} m ${w.y > 0 ? "north" : "south"} of the start.`, `Seen from the end, the start is the opposite way: ${back}.`],
      figures: [drawn("The path walked, north at the top", [w.path])],
    };
  },
  (r) => {
    const [x] = people(r, 1),
      morning = r.int(0, 1) === 1,
      side = r.pick(["left", "right"]);
    // Morning shadows point west, evening shadows east.
    const shadow = morning ? 3 : 1,
      facing = (shadow + (side === "left" ? 1 : 3)) % 4;
    return {
      body: `One ${morning ? "morning just after sunrise" : "evening just before sunset"}, ${x} notices that the shadow of a pole falls to ${x}'s ${side}. Which direction is ${x} facing?`,
      right: COMPASS[facing],
      wrong: [COMPASS[(facing + 2) % 4], COMPASS[shadow], COMPASS[(shadow + 2) % 4]],
      steps: [
        `In the ${morning ? "morning the sun is in the east, so shadows fall to the west" : "evening the sun is in the west, so shadows fall to the east"}.`,
        `If ${COMPASS[shadow].toLowerCase()} is on the ${side}, the person faces ${COMPASS[facing].toLowerCase()}.`,
      ],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      [p, q] = r.pick([[12, 5], [8, 6], [15, 8], [12, 9], [16, 12], [24, 7]]),
      up = r.int(2, p - 2),
      other = r.int(2, 9);
    const east = q + other;
    return {
      body: `${x} and ${y} start from the same point. ${x} walks ${up} m towards the north, turns right and walks ${east} m. ${y} walks ${p - up} m towards the south, turns left and walks ${other} m. How far apart are they now?`,
      right: Math.hypot(p, q) + " m",
      wrong: [p + q + " m", up + east + p - up + other + " m", p + " m", east + other + " m"],
      steps: [
        `${x} is ${up} m north and ${east} m east of the start.`,
        `${y} is ${p - up} m south and ${other} m east of the start.`,
        `Between them: north-south ${up} + ${p - up} = ${p} m, east-west ${east} − ${other} = ${q} m.`,
        `Distance = √(${p}² + ${q}²) = ${Math.hypot(p, q)} m.`,
      ],
      figures: [drawn("Both walks from the same start", [[[0, 0], [0, up], [east, up]], [[0, 0], [0, up - p], [other, up - p]]])],
    };
  },
  (r) => {
    const towns = r.mix(["Rampur", "Sitapur", "Madhavpur", "Kheri", "Barwa", "Nandgaon", "Deori", "Salon"]).slice(0, 4),
      [a, b, c, d] = towns,
      north = r.int(6, 15),
      east = r.int(3, 12),
      south = r.int(2, 20),
      west = r.int(2, 14);
    const x = east - west,
      y = north - south;
    if (!x || !y) return null;
    const back = bearing(-x, -y);
    return {
      body: `${b} is ${north} km north of ${a}. ${c} is ${east} km east of ${b}. ${d} is ${south} km south of ${c}, and a school stands ${west} km west of ${d}. In which direction is ${a} from the school?`,
      right: back,
      wrong: [bearing(x, y), bearing(-x, y), bearing(x, -y), ...r.mix(ALL_BEARINGS)],
      steps: [
        `Start at ${a} and mark each place in turn.`,
        `East-west: ${east} east − ${west} west = ${Math.abs(x)} km ${x > 0 ? "east" : "west"}. North-south: ${north} north − ${south} south = ${Math.abs(y)} km ${y > 0 ? "north" : "south"}.`,
        `So the school is to the ${bearing(x, y)} of ${a}, and ${a} is to the ${back} of the school.`,
      ],
      figures: [drawn(`From ${a} (start) to the school (end)`, [[[0, 0], [0, north], [east, north], [east, north - south], [x, y]]], false)],
    };
  },
  (r) => {
    const [x] = people(r, 1),
      start = r.int(0, 7),
      turns = [r.pick([90, 135, 180, 225]), -r.pick([45, 90, 270, 315]), r.pick([45, 90, 135])];
    const names = ["North", "North-east", "East", "South-east", "South", "South-west", "West", "North-west"];
    const at = (deg: number) => names[(((start * 45 + deg) % 360) + 360) % 360 / 45];
    const total = turns[0] + turns[1] + turns[2],
      said = turns.map((t) => `${Math.abs(t)} degrees ${t > 0 ? "clockwise" : "anticlockwise"}`);
    return {
      body: `${x} is facing ${names[start].toLowerCase()}. ${x} turns ${said[0]}, then ${said[1]}, and then ${said[2]}. Which way is ${x} facing now?`,
      right: at(total),
      wrong: [at(turns.reduce((n, t) => n + Math.abs(t), 0)), at(-total), at(total + 180), at(turns[0] + turns[1])],
      steps: [
        `Clockwise: ${turns[0]} + ${turns[2]} = ${turns[0] + turns[2]} degrees. Anticlockwise: ${-turns[1]} degrees.`,
        `Net turn: ${Math.abs(total)} degrees ${total < 0 ? "anticlockwise" : "clockwise"} from ${names[start].toLowerCase()}.`,
        `Each 45 degrees is one step on the eight-point compass, so ${x} faces ${at(total).toLowerCase()}.`,
      ],
    };
  },
];

/* ---------- Seating ---------- */

export type Clue =
  | { kind: "end"; a: number; side: "left" | "right" }
  | { kind: "place"; a: number; n: number }
  | { kind: "right" | "left"; a: number; b: number; gap: number }
  | { kind: "next" | "apart" | "opposite"; a: number; b: number };
export type Table = { circle: boolean; outward: boolean; size: number };

/** seats[i] is the person on seat i: left to right in a row, clockwise round a table. */
export function fits(t: Table, seats: number[], c: Clue) {
  const at = (p: number) => seats.indexOf(p),
    n = t.size;
  // Facing the centre, a person's right is anticlockwise; facing outwards or in a row it is the higher seat.
  const toRight = t.circle && !t.outward ? -1 : 1;
  if (c.kind === "end") return at(c.a) === (c.side === "left" ? 0 : n - 1);
  if (c.kind === "place") return at(c.a) === c.n - 1;
  const d = at(c.a) - at(c.b),
    round = (v: number) => ((v % n) + n) % n;
  if (c.kind === "right" || c.kind === "left") {
    const want = (c.kind === "right" ? 1 : -1) * toRight * c.gap;
    return t.circle ? round(d) === round(want) : d === want;
  }
  const near = t.circle ? round(d) === 1 || round(d) === n - 1 : Math.abs(d) === 1;
  if (c.kind === "next") return near;
  if (c.kind === "apart") return !near;
  return round(d) === n / 2;
}

/** Every seating the clues allow. Round a table, turning everyone together is the same seating. */
export function arrangements(t: Table, clues: Clue[]) {
  const out: number[][] = [],
    seats: number[] = t.circle ? [0] : [];
  const used = new Set(seats);
  const place = () => {
    if (seats.length === t.size) {
      if (clues.every((c) => fits(t, seats, c))) out.push([...seats]);
      return;
    }
    for (let p = 0; p < t.size; p++) {
      if (used.has(p)) continue;
      used.add(p);
      seats.push(p);
      place();
      seats.pop();
      used.delete(p);
    }
  };
  place();
  return out;
}

const ORDINAL = ["", "immediately", "second", "third"];
export function clueText(names: string[], c: Clue) {
  const a = names[c.a];
  if (c.kind === "end") return `${a} sits at the ${c.side} end.`;
  if (c.kind === "place") return `${a} sits ${["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh"][c.n]} from the left end.`;
  const b = names[c.b];
  if (c.kind === "right" || c.kind === "left") return c.gap === 1 ? `${a} sits immediately to the ${c.kind} of ${b}.` : `${a} sits ${ORDINAL[c.gap]} to the ${c.kind} of ${b}.`;
  if (c.kind === "next") return `${a} is a neighbour of ${b}.`;
  if (c.kind === "apart") return `${a} is not a neighbour of ${b}.`;
  return `${a} sits opposite ${b}.`;
}

export type Seating = { table: Table; clues: Clue[]; asked: { of: number; side: "right" | "left" | "opposite" | "end" }; answer: number; names: string[] };

/** The seat asked about, in one finished seating. */
function asked(t: Table, seats: number[], q: Seating["asked"]) {
  if (q.side === "end") return seats[0];
  for (let p = 0; p < t.size; p++) {
    const c: Clue = q.side === "opposite" ? { kind: "opposite", a: p, b: q.of } : { kind: q.side, a: p, b: q.of, gap: 1 };
    if (p !== q.of && fits(t, seats, c)) return p;
  }
  return -1;
}

export function seatingPuzzle(r: Rand, table: Table, level: Level): Seating | null {
  const n = table.size;
  const truth = table.circle ? [0, ...r.mix(Array.from({ length: n - 1 }, (_, i) => i + 1))] : r.mix(Array.from({ length: n }, (_, i) => i));
  const names = people(r, n);
  const pool: Clue[] = [];
  for (let a = 0; a < n; a++) {
    if (!table.circle) {
      pool.push({ kind: "end", a, side: "left" }, { kind: "end", a, side: "right" });
      for (let k = 2; k < n; k++) pool.push({ kind: "place", a, n: k });
    }
    for (let b = 0; b < n; b++) {
      if (a === b) continue;
      for (let gap = 1; gap <= 2; gap++) pool.push({ kind: "right", a, b, gap }, { kind: "left", a, b, gap });
      pool.push({ kind: "next", a, b }, { kind: "apart", a, b });
      if (table.circle && n % 2 === 0) pool.push({ kind: "opposite", a, b });
    }
  }
  const sides: Seating["asked"]["side"][] = table.circle ? (n % 2 ? ["right", "left"] : ["right", "left", "opposite"]) : ["right", "left", "end"];
  const side = r.pick(sides),
    of = truth[r.int(0, n - 1)],
    question = { of, side };
  const answer = asked(table, truth, question);
  if (answer < 0 || (side !== "end" && answer === of)) return null;
  const chosen: Clue[] = [];
  let left = arrangements(table, []);
  for (const clue of r.mix(pool.filter((c) => fits(table, truth, c)))) {
    // A clue that names the asked pair would hand over the answer.
    if ("b" in clue && ((clue.a === of && clue.b === answer) || (clue.a === answer && clue.b === of))) continue;
    if (side === "end" && "side" in clue && clue.a === answer) continue;
    const next = left.filter((s) => fits(table, s, clue));
    if (next.length === left.length) continue;
    chosen.push(clue);
    left = next;
    if (left.length === 1) break;
  }
  if (left.length !== 1) return null;
  // Drop every clue the others already imply.
  for (let i = chosen.length - 1; i >= 0; i--) {
    const without = chosen.filter((_, j) => j !== i);
    if (arrangements(table, without).length === 1) chosen.splice(i, 1);
  }
  // No single clue may settle the answer, and the level is the number of clues that must be joined.
  const settles = (c: Clue) => new Set(arrangements(table, [c]).map((s) => asked(table, s, question))).size === 1;
  if (chosen.some(settles)) return null;
  if (level === 1 && chosen.length > 3) return null;
  if (level === 2 && (chosen.length < 3 || chosen.length > 4)) return null;
  if (level === 3 && chosen.length < 4) return null;
  return { table, clues: r.mix(chosen), asked: question, answer, names };
}

function seating(circle: boolean): Maker[] {
  return ([1, 2, 3] as Level[]).map((level) => (r) => {
    const outward = circle && level === 3 && r.int(0, 1) === 1;
    const size = level === 1 || (level === 2 && !circle) ? 5 : 6;
    let p: Seating | null = null;
    for (let tries = 0; tries < 60 && !p; tries++) p = seatingPuzzle(r, { circle, outward, size }, level);
    if (!p) return null;
    const { names, asked: q } = p;
    const list = names.slice(0, -1).join(", ") + " and " + names.at(-1);
    const setting = circle
      ? `${["", "", "", "", "Four", "Five", "Six"][size]} friends, ${list}, sit round a table, all facing ${outward ? "outwards" : "the centre"}.`
      : `${["", "", "", "", "Four", "Five", "Six"][size]} friends, ${list}, sit in a row, all facing north.`;
    const question =
      q.side === "end" ? "Who sits at the left end?" : q.side === "opposite" ? `Who sits opposite ${names[q.of]}?` : `Who sits immediately to the ${q.side} of ${names[q.of]}?`;
    const seats = arrangements(p.table, p.clues)[0];
    return {
      body: [setting, ...p.clues.map((c) => clueText(names, c)), question].join(" "),
      right: names[p.answer],
      // The person asked about is offered only when there are too few others.
      wrong: [...r.mix(names.filter((_, i) => i !== p!.answer && (q.side === "end" || i !== q.of))), names[q.of]].filter((n) => n !== names[p!.answer]),
      steps: [...seatingSteps(p), q.side === "end" ? `So ${names[p.answer]} is at the left end.` : `So the answer is ${names[p.answer]}.`],
      figures: [{ type: circle ? "circle" : "row", people: seats.map((i) => names[i]) }],
    };
  });
}

/** The way a teacher works it on the board: the clue that settles most first, and what is certain after each. */
export function seatingSteps(p: Seating) {
  const { table, names } = p;
  const shown = (seats: number[]) => seats.map((i) => names[i]).join(", ");
  const steps = [
    table.circle
      ? `Draw ${table.size} places round a table. Seat ${names[0]} first and read the others clockwise from ${names[0]}. Facing ${table.outward ? "outwards, right is clockwise" : "the centre, right is anticlockwise"}.`
      : `Draw ${table.size} places in a row, numbered from the left. All face north, so right is towards the right end.`,
  ];
  let left = arrangements(table, []);
  const rest = [...p.clues];
  while (rest.length && left.length > 1) {
    const after = rest.map((c) => left.filter((s) => fits(table, s, c)));
    const best = after.reduce((b, list, i) => (list.length < after[b].length ? i : b), 0);
    const [clue] = rest.splice(best, 1);
    left = after[best];
    const sure = left[0].map((who, seat) => (left.every((s) => s[seat] === who) ? who : -1));
    const known = sure.filter((who) => who >= 0).length > (table.circle ? 1 : 0);
    steps.push(
      clueText(names, clue) +
        (left.length === 1
          ? ` Only one order is left: ${shown(left[0])}.`
          : left.length <= 3
            ? ` Possible orders now: ${left.map(shown).join(" or ")}.`
            : known
              ? ` Certain so far: ${sure.map((who) => (who < 0 ? "__" : names[who])).join(", ")}.`
              : ` ${left.length} orders still fit, so take the next clue.`),
    );
  }
  return steps;
}

/* ---------- Blood relations ---------- */

type Person = { name: string; male: boolean; father?: number; mother?: number; spouse?: number };
/** Three generations of one family, drawn from which the statements are true by construction. */
export function family(r: Rand) {
  const men = r.mix(MEN),
    women = r.mix(WOMEN),
    p: Person[] = [];
  const add = (male: boolean, father?: number) => {
    const mother = father === undefined ? undefined : p[father].spouse;
    return p.push({ name: (male ? men : women).pop()!, male, father, mother }) - 1;
  };
  const marry = (a: number, b: number) => ((p[a].spouse = b), (p[b].spouse = a));
  const gf = add(true),
    gm = add(false);
  marry(gf, gm);
  const son = add(true, gf),
    daughter = add(false, gf),
    other = add(r.int(0, 1) === 1, gf);
  const wife = add(false),
    husband = add(true);
  marry(son, wife);
  marry(husband, daughter);
  add(true, son);
  add(false, son);
  // The daughter's children take her husband as father.
  add(r.int(0, 1) === 1, husband);
  void other;
  return p;
}
/** What x is to y, or "" where the family gives no everyday word. */
export function relation(p: Person[], x: number, y: number): string {
  const a = p[x],
    b = p[y],
    m = a.male;
  const parents = (i: number) => [p[i].father, p[i].mother].filter((v): v is number => v !== undefined);
  const siblings = (i: number, j: number) => i !== j && p[i].father !== undefined && p[i].father === p[j].father;
  if (a.spouse === y) return m ? "Husband" : "Wife";
  if (parents(y).includes(x)) return m ? "Father" : "Mother";
  if (parents(x).includes(y)) return m ? "Son" : "Daughter";
  if (siblings(x, y)) return m ? "Brother" : "Sister";
  if (parents(y).some((q) => parents(q).includes(x))) return m ? "Grandfather" : "Grandmother";
  if (parents(x).some((q) => parents(q).includes(y))) return m ? "Grandson" : "Granddaughter";
  if (parents(y).some((q) => siblings(x, q) || (a.spouse !== undefined && siblings(a.spouse, q)))) return m ? "Uncle" : "Aunt";
  if (parents(x).some((q) => siblings(y, q) || (b.spouse !== undefined && siblings(b.spouse, q)))) return m ? "Nephew" : "Niece";
  if (parents(x).some((q) => parents(y).some((s) => siblings(q, s)))) return "Cousin";
  if (a.spouse !== undefined && parents(y).includes(a.spouse)) return "";
  if (b.spouse !== undefined && parents(b.spouse).includes(x)) return m ? "Father-in-law" : "Mother-in-law";
  if (a.spouse !== undefined && parents(a.spouse).includes(y)) return m ? "Son-in-law" : "Daughter-in-law";
  if ((b.spouse !== undefined && siblings(x, b.spouse)) || (a.spouse !== undefined && siblings(a.spouse, y))) return m ? "Brother-in-law" : "Sister-in-law";
  return "";
}
const DIRECT = ["Husband", "Wife", "Father", "Mother", "Son", "Daughter", "Brother", "Sister"];
const blood: Maker[] = ([1, 2, 3] as Level[]).map((level) => (r) => {
  const p = family(r);
  // A chain of direct statements from one person to another: two links at level 1, three at 2, four at 3.
  const chain = [r.int(0, p.length - 1)];
  while (chain.length <= level + 1) {
    const from = chain.at(-1)!;
    const next = p.map((_, i) => i).filter((i) => !chain.includes(i) && DIRECT.includes(relation(p, from, i)));
    if (!next.length) return null;
    chain.push(r.pick(next));
  }
  const first = chain[0],
    last = chain.at(-1)!;
  const answer = relation(p, first, last);
  // The question must end in a relation that none of the sentences states.
  if (!answer || chain.slice(0, -1).some((a, i) => relation(p, a, chain[i + 1]) === answer)) return null;
  const said = chain.slice(0, -1).map((a, i) => `${p[a].name} is the ${relation(p, a, chain[i + 1]).toLowerCase()} of ${p[chain[i + 1]].name}.`);
  const male = p[first].male;
  const terms = male
    ? ["Father", "Son", "Brother", "Husband", "Uncle", "Nephew", "Grandfather", "Grandson", "Cousin", "Brother-in-law", "Father-in-law", "Son-in-law"]
    : ["Mother", "Daughter", "Sister", "Wife", "Aunt", "Niece", "Grandmother", "Granddaughter", "Cousin", "Sister-in-law", "Mother-in-law", "Daughter-in-law"];
  return {
    body: `${said.join(" ")} How is ${p[first].name} related to ${p[last].name}?`,
    right: answer,
    wrong: r.mix(terms.filter((t) => t !== answer)),
    steps: [
      ...chain.slice(0, -1).map((a, i) => `${p[a].name} → ${relation(p, a, chain[i + 1]).toLowerCase()} of ${p[chain[i + 1]].name}.`),
      `Joining the links, ${p[first].name} is the ${answer.toLowerCase()} of ${p[last].name}.`,
    ],
  };
});

/* ---------- Syllogism ---------- */

export type Statement = { q: "all" | "some" | "no" | "not"; a: number; b: number };
export const say = (names: string[], s: Statement) =>
  s.q === "all" ? `All ${names[s.a]} are ${names[s.b]}.` : s.q === "some" ? `Some ${names[s.a]} are ${names[s.b]}.` : s.q === "no" ? `No ${aOne(names[s.a]).replace(/^a /, "")} is ${aOne(names[s.b])}.` : `Some ${names[s.a]} are not ${names[s.b]}.`;
export const ONES: Record<string, string> = { pens: "a pen", books: "a book", chairs: "a chair", tables: "a table", cups: "a cup", keys: "a key", roads: "a road", rivers: "a river", trees: "a tree", boxes: "a box", lamps: "a lamp", clocks: "a clock", shoes: "a shoe", bags: "a bag", kites: "a kite", drums: "a drum" };
const aOne = (plural: string) => ONES[plural] ?? plural;

const WORLDS = new Map<number, number[]>();
/** Every possible world: which of the 2^n kinds of thing exist. Each named group has at least one member. */
export function worlds(terms: number) {
  const known = WORLDS.get(terms);
  if (known) return known;
  const kinds = 1 << terms,
    out: number[] = [];
  for (let w = 1; w < 1 << kinds; w++) {
    let ok = true;
    for (let t = 0; t < terms && ok; t++) {
      let any = false;
      for (let k = 0; k < kinds; k++) if (w & (1 << k) && k & (1 << t)) any = true;
      ok = any;
    }
    if (ok) out.push(w);
  }
  WORLDS.set(terms, out);
  return out;
}
/** The statement as a test on a world: two bit sets of kinds, made once. */
function test(terms: number, s: Statement) {
  let both = 0,
    only = 0;
  for (let k = 0; k < 1 << terms; k++) {
    if (!(k & (1 << s.a))) continue;
    if (k & (1 << s.b)) both |= 1 << k;
    else only |= 1 << k;
  }
  if (s.q === "all") return (w: number) => (w & only) === 0;
  if (s.q === "some") return (w: number) => (w & both) !== 0;
  if (s.q === "no") return (w: number) => (w & both) === 0;
  return (w: number) => (w & only) !== 0;
}
export type Verdict = "I" | "II" | "both" | "neither" | "either";
export function judgeSyllogism(terms: number, given: Statement[], one: Statement, two: Statement): Verdict | null {
  const tests = given.map((s) => test(terms, s)),
    first = test(terms, one),
    second = test(terms, two);
  const possible = worlds(terms).filter((w) => tests.every((t) => t(w)));
  if (!possible.length) return null;
  const a = possible.every(first),
    b = possible.every(second);
  if (a && b) return "both";
  if (a) return "I";
  if (b) return "II";
  return denies(one, two) && possible.every((w) => first(w) || second(w)) ? "either" : "neither";
}
/** "Either or": all / some not on the same subject, or no / some / some not on the same two groups ("some" and "no" read both ways). */
export function denies(a: Statement, b: Statement) {
  const kinds = [a.q, b.q].sort().join(),
    same = a.a === b.a && a.b === b.b;
  return kinds === "all,not" ? same : (kinds === "no,some" || kinds === "not,some") && (same || (a.a === b.b && a.b === b.a));
}
const VERDICTS: Record<Verdict, string> = {
  I: "Only I follows",
  II: "Only II follows",
  both: "Both I and II follow",
  neither: "Neither I nor II follows",
  either: "Either I or II follows",
};

/** A statement that must be true, with what it was read from: the reason a student is given. */
export type Fact = Statement & { from: Fact[]; rule: "given" | "some" | "turn" | "chain" | "none" };
export const key = (s: Statement) => s.q + s.a + s.b;
/**
 * The classical rules applied until nothing new comes out. Each rule is sound when every group has a member, so a
 * derived statement is a proof in words; a question is kept only when these words reach every conclusion that follows.
 */
export function derive(given: Statement[]) {
  const facts = new Map<string, Fact>();
  const add = (q: Statement["q"], a: number, b: number, rule: Fact["rule"], from: Fact[]) => {
    if (a === b || facts.has(q + a + b)) return false;
    facts.set(q + a + b, { q, a, b, rule, from });
    return true;
  };
  for (const g of given) add(g.q, g.a, g.b, "given", []);
  for (let grew = true; grew; ) {
    grew = false;
    for (const x of [...facts.values()]) {
      if (x.q === "all") grew = add("some", x.a, x.b, "some", [x]) || grew;
      if (x.q === "some") grew = add("some", x.b, x.a, "turn", [x]) || grew;
      if (x.q === "no") grew = add("no", x.b, x.a, "turn", [x]) || grew;
      if (x.q === "no") grew = add("not", x.a, x.b, "none", [x]) || grew;
      for (const y of [...facts.values()]) {
        if (y.q === "all" && x.b === y.a && x.q === "all") grew = add("all", x.a, y.b, "chain", [x, y]) || grew;
        if (y.q === "all" && x.b === y.a && x.q === "some") grew = add("some", x.a, y.b, "chain", [x, y]) || grew;
        if (y.q === "no" && x.b === y.a && x.q === "some") grew = add("not", x.a, y.b, "chain", [x, y]) || grew;
        if (y.q === "no" && x.b === y.a && x.q === "all") grew = add("no", x.a, y.b, "chain", [x, y]) || grew;
        // Some A are not B, and every C is a B: those A are not C either.
        if (x.q === "not" && y.q === "all" && y.b === x.b) grew = add("not", x.a, y.a, "chain", [x, y]) || grew;
        // Some A are not B, and every A is a C: those C are not B.
        if (x.q === "not" && y.q === "all" && y.a === x.a) grew = add("not", y.b, x.b, "chain", [y, x]) || grew;
      }
    }
  }
  return facts;
}
export const plain = (names: string[], s: Statement) => say(names, s).replace(/\.$/, "");
export const small = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** The lines that lead to one statement, each read from statements already on the page. */
export function reasons(names: string[], fact: Fact, seen = new Set<string>()): string[] {
  if (fact.rule === "given" || seen.has(key(fact))) return [];
  seen.add(key(fact));
  const before = fact.from.flatMap((f) => reasons(names, f, seen));
  const said = (f: Fact) => small(plain(names, f));
  const line =
    fact.rule === "chain"
      ? `We know ${said(fact.from[0])}, and ${said(fact.from[1])}. So ${said(fact)}.`
      : fact.rule === "some"
        ? `We know ${said(fact.from[0])}, and there is at least one ${aOne(names[fact.a]).replace(/^an? /, "")}. So ${said(fact)}.`
        : fact.rule === "turn"
          ? `"${plain(names, fact.from[0])}" can be read the other way round: ${said(fact)}.`
          : `We know ${said(fact.from[0])}, so certainly ${said(fact)}.`;
  return [...before, line];
}

/** What is true in every picture when this statement is false. */
export const opposite = (s: Statement): Statement => ({ ...s, q: ({ all: "not", not: "all", some: "no", no: "some" } as const)[s.q] });

const bits = (w: number) => w.toString(2).replaceAll("0", "").length;
const BY_SIZE = new Map<number, number[]>();
const permutations = <T>(list: T[]): T[][] =>
  list.length < 2 ? [list] : list.flatMap((x, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((p) => [x, ...p]));
/** The things in an order in which each group stands together, so that it can be drawn as one closed loop. */
export function inOneLine(things: number[], groups: number) {
  return permutations(things).find((order) =>
    Array.from({ length: groups }, (_, g) => order.map((k) => (k >> g) & 1).join("")).every((run) => /^0*1*0*$/.test(run)),
  );
}
/**
 * The smallest picture that keeps the statements, makes `holds` true and `fails` false: the things that exist,
 * each as the set of groups it belongs to, in drawing order. Null when no picture can be drawn.
 */
export function picture(terms: number, given: Statement[], fails: Statement[] = [], holds: Statement[] = []) {
  const all = BY_SIZE.get(terms) ?? BY_SIZE.set(terms, [...worlds(terms)].sort((a, b) => bits(a) - bits(b))).get(terms)!;
  const must = [...given, ...holds].map((s) => test(terms, s)),
    mustNot = fails.map((s) => test(terms, s));
  for (const w of all) {
    // Bit 0 is a thing in no group at all: it is never drawn and never needed.
    if (w & 1 || bits(w) > 6) continue;
    if (!must.every((t) => t(w)) || mustNot.some((t) => t(w))) continue;
    const things = Array.from({ length: 1 << terms }, (_, k) => k).filter((k) => w & (1 << k));
    const order = inOneLine(things, terms);
    if (order) return order;
  }
  return null;
}
export const sets = (names: string[], cols: number[], caption: string): Figure => ({ type: "sets", names, cols, caption });

export type Syllogism = { names: string[]; given: Statement[]; terms: number };
/** A chain of statements over fresh group names, so that every one of them is needed somewhere. */
export function chain(r: Rand, terms: number): Syllogism {
  const names = r.mix(Object.keys(ONES)).slice(0, terms);
  const quant = () => r.pick<Statement["q"]>(["all", "all", "some", "some", "no"]);
  const given: Statement[] = Array.from({ length: terms - 1 }, (_, i) => (r.int(0, 3) ? { q: quant(), a: i, b: i + 1 } : { q: quant(), a: i + 1, b: i }));
  return { names, given, terms };
}
const conclusion = (r: Rand, terms: number): Statement => {
  const [a, b] = r.mix(Array.from({ length: terms }, (_, i) => i));
  return { q: r.pick<Statement["q"]>(["all", "some", "no", "not"]), a, b };
};
// A conclusion that only repeats or turns round one statement needs no reasoning.
export const direct = (s: Syllogism, c: Statement) => s.given.some((g) => (g.a === c.a && g.b === c.b) || (g.a === c.b && g.b === c.a));
export const stated = (s: Syllogism) => `Statements: ${s.given.map((g) => say(s.names, g)).join(" ")}`;
export const follows = (s: Syllogism, c: Statement) => worlds(s.terms).every((w) => !s.given.every((g) => test(s.terms, g)(w)) || test(s.terms, c)(w));
export const consistent = (s: Syllogism) => worlds(s.terms).some((w) => s.given.every((g) => test(s.terms, g)(w)));

/** The reasons for a conclusion that follows, or null when the rules in words do not reach it. */
function shown(s: Syllogism, c: Statement, label: string) {
  const fact = derive(s.given).get(key(c));
  return fact ? [...reasons(s.names, fact), `So ${label} follows.`] : null;
}

function twoConclusions(terms: number, wanted: Verdict[]): Maker {
  return (r) => {
    for (let tries = 0; tries < 600; tries++) {
      const s = chain(r, terms);
      if (!consistent(s)) continue;
      let one = conclusion(r, terms),
        two = conclusion(r, terms);
      const want = r.pick(wanted);
      if (want === "either") {
        const q = r.pick<Statement["q"]>(["all", "no"]);
        two = { ...one, q: q === "all" ? "not" : "some" };
        one = { ...one, q };
        if (r.int(0, 1)) [one, two] = [two, one];
      }
      if (direct(s, one) || direct(s, two) || key(one) === key(two)) continue;
      const verdict = judgeSyllogism(terms, s.given, one, two);
      if (verdict !== want) continue;
      const steps: string[] = [],
        figures: Figure[] = [];
      const no = [
        { c: one, label: "I", holds: verdict === "I" || verdict === "both" },
        { c: two, label: "II", holds: verdict === "II" || verdict === "both" },
      ];
      let proved = true;
      for (const x of no.filter((x) => x.holds)) {
        const why = shown(s, x.c, x.label);
        if (why) steps.push(...why);
        else proved = false;
      }
      if (!proved) continue;
      const failed = no.filter((x) => !x.holds);
      const both = failed.length === 2 ? picture(terms, s.given, [one, two]) : null;
      if (both) {
        steps.push("Neither conclusion is forced: one picture keeps every statement and makes I and II both false.");
        figures.push(sets(s.names, both, "Keeps the statements; I and II are false"));
      } else
        for (const x of failed) {
          const cols = picture(terms, s.given, [x.c]);
          if (!cols) {
            proved = false;
            break;
          }
          steps.push(`${x.label} is not forced: its picture keeps every statement, yet "${plain(s.names, x.c)}" is false there.`);
          figures.push(sets(s.names, cols, `Keeps the statements; ${x.label} is false`));
        }
      if (!proved) continue;
      if (verdict === "either")
        steps.push(
          `But "${plain(s.names, one)}" and "${plain(s.names, two)}" are about the same two groups, and one of them is always true when the other is false. So either I or II follows.`,
        );
      return {
        body: `${stated(s)} Conclusions: I. ${say(s.names, one)} II. ${say(s.names, two)}`,
        right: VERDICTS[verdict],
        wrong: r.mix((Object.keys(VERDICTS) as Verdict[]).filter((v) => v !== verdict)).map((v) => VERDICTS[v]),
        steps,
        figures,
      };
    }
    return null;
  };
}

/** Every statement about two of the groups. */
export const everything = (terms: number) =>
  Array.from({ length: terms }, (_, a) => a).flatMap((a) =>
    Array.from({ length: terms }, (_, b) => b)
      .filter((b) => b !== a)
      .flatMap((b) => (["all", "some", "no", "not"] as const).map((q): Statement => ({ q, a, b }))),
  );

const syllogism: Maker[] = [
  // What one statement tells you on its own.
  (r) => {
    const names = r.mix(Object.keys(ONES)).slice(0, 2),
      q = r.pick<"all" | "some" | "no">(["all", "some", "no"]);
    const given: Statement = { q, a: 0, b: 1 };
    const right: Statement = { q: q === "no" ? "no" : "some", a: 1, b: 0 };
    const wrong: Statement[] = (
      q === "all"
        ? [{ q: "all", a: 1, b: 0 }, { q: "no", a: 1, b: 0 }, { q: "not", a: 0, b: 1 }]
        : q === "some"
          ? [{ q: "all", a: 0, b: 1 }, { q: "all", a: 1, b: 0 }, { q: "no", a: 0, b: 1 }]
          : [{ q: "some", a: 0, b: 1 }, { q: "all", a: 0, b: 1 }, { q: "some", a: 1, b: 0 }]
    ) as Statement[];
    const s: Syllogism = { names, given: [given], terms: 2 };
    return {
      body: `Statement: ${say(names, given)} Which of these must also be true?`,
      right: plain(names, right),
      wrong: wrong.map((w) => plain(names, w)),
      steps: [
        ...shown(s, right, `"${plain(names, right)}"`)!,
        "The other choices are not forced by the one statement.",
      ],
    };
  },
  twoConclusions(3, ["I", "II", "both", "neither"]),
  twoConclusions(4, ["I", "II", "both", "neither"]),
  twoConclusions(3, ["either"]),
  // Which one conclusion follows.
  (r) => {
    for (let tries = 0; tries < 300; tries++) {
      const s = chain(r, 3);
      if (!consistent(s)) continue;
      const open = r.mix(everything(3).filter((c) => !direct(s, c)));
      const right = open.find((c) => follows(s, c) && derive(s.given).has(key(c)));
      if (!right) continue;
      const wrong = open.filter((c) => !follows(s, c)).slice(0, 3);
      if (wrong.length < 3) continue;
      const cols = picture(3, s.given, [wrong[0]]);
      if (!cols) continue;
      return {
        body: `${stated(s)} Which one of these conclusions follows?`,
        right: plain(s.names, right),
        wrong: wrong.map((w) => plain(s.names, w)),
        steps: [
          ...shown(s, right, `"${plain(s.names, right)}"`)!,
          `The other choices are only possible, not certain. For example, in the picture "${plain(s.names, wrong[0])}" is false although every statement is true.`,
        ],
        figures: [sets(s.names, cols, "Keeps the statements")],
      };
    }
    return null;
  },
  // Which one can never be true.
  (r) => {
    for (let tries = 0; tries < 300; tries++) {
      const s = chain(r, 3);
      if (!consistent(s)) continue;
      const facts = derive(s.given);
      const open = r.mix(everything(3).filter((c) => !direct(s, c)));
      const right = open.find((c) => follows(s, opposite(c)) && facts.has(key(opposite(c))));
      if (!right) continue;
      const wrong = open.filter((c) => !follows(s, opposite(c))).slice(0, 3);
      if (wrong.length < 3) continue;
      return {
        body: `${stated(s)} Which one of these can never be true?`,
        right: plain(s.names, right),
        wrong: wrong.map((w) => plain(s.names, w)),
        steps: [
          ...reasons(s.names, facts.get(key(opposite(right)))!),
          `The statements force "${plain(s.names, opposite(right))}", which is the opposite of "${plain(s.names, right)}". So that choice can never be true.`,
          "Each of the other choices is true in at least one picture of the statements.",
        ],
      };
    }
    return null;
  },
  // Which one can be true.
  (r) => {
    for (let tries = 0; tries < 300; tries++) {
      const s = chain(r, 3);
      if (!consistent(s)) continue;
      const facts = derive(s.given);
      const open = r.mix(everything(3).filter((c) => !direct(s, c)));
      const right = open.find((c) => !follows(s, c) && !follows(s, opposite(c)));
      const wrong = open.filter((c) => follows(s, opposite(c)) && facts.has(key(opposite(c)))).slice(0, 3);
      if (!right || wrong.length < 3) continue;
      const cols = picture(3, s.given, [], [right]);
      if (!cols) continue;
      return {
        body: `${stated(s)} Which one of these can be true?`,
        right: plain(s.names, right),
        wrong: wrong.map((w) => plain(s.names, w)),
        steps: [
          `The picture keeps every statement and also makes "${plain(s.names, right)}" true, so it can be true.`,
          `Each of the others is ruled out: the statements force ${wrong.map((w) => small(plain(s.names, opposite(w)))).join("; ")}.`,
        ],
        figures: [sets(s.names, cols, "One way it can happen")],
      };
    }
    return null;
  },
];

/* ---------- Ordering and ranking ---------- */

export const nth = (n: number) => n + (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");

const ranking: Maker[] = [
  (r) => {
    const [x] = people(r, 1),
      a = r.int(6, 19),
      b = r.int(6, 19);
    return {
      body: `In a row of students, ${x} is ${nth(a)} from the left end and ${nth(b)} from the right end. How many students are in the row?`,
      right: String(a + b - 1),
      wrong: [String(a + b), String(a + b + 1), String(Math.abs(a - b) || a + b - 2)],
      steps: [`${x} is counted from both ends, so take one away.`, `Total = ${a} + ${b} − 1 = ${a + b - 1}.`],
    };
  },
  (r) => {
    const [x] = people(r, 1),
      n = r.int(28, 60),
      k = r.int(6, 24);
    return {
      body: `In a class of ${n} students, ${x} ranks ${nth(k)} from the top. What is ${x}'s rank from the bottom?`,
      right: nth(n - k + 1),
      wrong: [nth(n - k), nth(n - k + 2), nth(n - k - 1)],
      steps: [`Students from ${x} down to the last = ${n} − ${k} + 1 = ${n - k + 1}.`, `So the rank from the bottom is ${nth(n - k + 1)}.`],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      n = r.int(30, 50),
      a = r.int(5, 14),
      b = r.int(5, 14),
      between = n - a - b;
    return {
      body: `In a row of ${n} students, ${x} is ${nth(a)} from the left and ${y} is ${nth(b)} from the right. How many students sit between them?`,
      right: String(between),
      wrong: [String(between + 2), String(between + 1), String(n - b + 1 - a)],
      steps: [
        `${y}'s place from the left = ${n} − ${b} + 1 = ${n - b + 1}.`,
        `${x} is at place ${a} from the left.`,
        `Students between = ${n - b + 1} − ${a} − 1 = ${between}.`,
      ],
    };
  },
  (r) => {
    const [x, y] = people(r, 2),
      a = r.int(6, 12),
      b = r.int(8, 18),
      c = a + r.int(3, 9);
    const total = c + b - 1;
    return {
      body: `In a row, ${x} is ${nth(a)} from the left and ${y} is ${nth(b)} from the right. When they swap places, ${x} becomes ${nth(c)} from the left. What is ${y}'s new position from the right?`,
      right: nth(total - a + 1),
      wrong: [nth(total - a), nth(c), nth(total - c + 1), nth(total - a + 2)],
      steps: [
        `After the swap ${x} stands where ${y} stood: ${nth(c)} from the left and ${nth(b)} from the right.`,
        `Total = ${c} + ${b} − 1 = ${total}.`,
        `${y} now stands where ${x} stood, ${nth(a)} from the left, which is ${total} − ${a} + 1 = ${total - a + 1} from the right.`,
      ],
    };
  },
  (r) => {
    const order = people(r, 5),
      want = r.pick([1, 2, 3]);
    // Neighbours in the true order, said in either direction: together they leave one line only.
    const clues = r.mix([0, 1, 2, 3].map((i) => (r.int(0, 1) ? `${order[i]} is taller than ${order[i + 1]}.` : `${order[i + 1]} is shorter than ${order[i]}.`)));
    return {
      body: `${r.mix(order).join(", ").replace(/, (\w+)$/, " and $1")} are five friends. ${clues.join(" ")} Who is the ${["", "second", "third", "fourth"][want]} tallest?`,
      right: order[want],
      wrong: [order[4 - want === want ? 0 : 4 - want], order[want - 1], order[want + 1]],
      steps: [
        "Write each clue as taller > shorter and join the pieces that share a name.",
        `From tallest to shortest: ${order.join(" > ")}.`,
        `So the ${["", "second", "third", "fourth"][want]} tallest is ${order[want]}.`,
      ],
      figures: [{ type: "row", people: order, ends: ["Tallest", "Shortest"] }],
    };
  },
];

/* ---------- Calendar ---------- */

export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const day = (n: number) => DAYS[((n % 7) + 7) % 7];
export const weekday = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).getUTCDay();
export const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

const calendar: Maker[] = [
  (r) => {
    const today = r.int(0, 6),
      n = r.int(40, 200);
    if (n % 7 === 0) return null;
    return {
      body: `If today is ${DAYS[today]}, what day of the week will it be after ${n} days?`,
      right: day(today + n),
      wrong: [day(today + n + 1), day(today + n - 1), day(today - n), day(today + n + 2)],
      steps: [`${n} = ${Math.floor(n / 7)} weeks and ${n % 7} days.`, `${n % 7} days after ${DAYS[today]} is ${day(today + n)}.`],
    };
  },
  (r) => {
    const y = r.int(2027, 2031),
      m1 = r.int(0, 6),
      m2 = m1 + r.int(2, 5),
      d1 = r.int(3, 27),
      d2 = r.int(3, 27);
    const between = (Date.UTC(y, m2, d2) - Date.UTC(y, m1, d1)) / 86_400_000,
      start = weekday(y, m1, d1);
    if (between % 7 === 0) return null;
    return {
      body: `${d1} ${MONTHS[m1]} ${y} is a ${DAYS[start]}. What day of the week is ${d2} ${MONTHS[m2]} ${y}?`,
      right: day(start + between),
      wrong: [day(start + between + 1), day(start + between - 1), day(start - between), day(start + between + 2)],
      steps: [
        `Days from ${d1} ${MONTHS[m1]} to ${d2} ${MONTHS[m2]} = ${between}.`,
        `${between} = ${Math.floor(between / 7)} weeks and ${between % 7} days.`,
        `${between % 7} days after ${DAYS[start]} is ${day(start + between)}.`,
      ],
    };
  },
  (r) => {
    const y = r.int(2026, 2032),
      span = r.int(3, 6),
      m = r.pick([0, 2, 7, 9, 10]),
      d = r.int(2, 27);
    const start = weekday(y, m, d),
      end = weekday(y + span, m, d);
    // A 29 February counts when it lies between the two dates.
    const leaps = Array.from({ length: span + 1 }, (_, i) => y + i).filter((v) => leap(v) && Date.UTC(v, 1, 29) > Date.UTC(y, m, d) && Date.UTC(v, 1, 29) < Date.UTC(y + span, m, d));
    if (!leaps.length || start === end) return null;
    return {
      body: `${d} ${MONTHS[m]} ${y} falls on a ${DAYS[start]}. On which day does ${d} ${MONTHS[m]} ${y + span} fall?`,
      right: DAYS[end],
      wrong: [day(start + span), day(end + 1), day(end - 1), day(start - span - leaps.length)],
      steps: [
        `${span} years move the day by ${span}.`,
        `29 February ${leaps.join(" and 29 February ")} ${leaps.length > 1 ? "lie" : "lies"} in between: ${leaps.length} more.`,
        `${span} + ${leaps.length} = ${span + leaps.length} days after ${DAYS[start]}, which is ${DAYS[end]}.`,
      ],
    };
  },
  (r) => {
    const today = r.int(0, 6),
      ask = r.pick([
        { say: "the day after tomorrow", by: 2 },
        { say: "the day before yesterday", by: -2 },
      ]),
      want = r.pick([
        { say: "What day was yesterday", by: -1 },
        { say: "What day will it be tomorrow", by: 1 },
      ]),
      extra = r.int(3, 5);
    return {
      body: `${extra} days after ${ask.say} will be ${day(today + ask.by + extra)}. ${want.say}?`,
      right: day(today + want.by),
      wrong: [day(today), day(today - want.by), day(today + ask.by + want.by), day(today + want.by + 1)],
      steps: [
        `${ask.say.charAt(0).toUpperCase() + ask.say.slice(1)} is ${Math.abs(ask.by)} days ${ask.by > 0 ? "after" : "before"} today.`,
        `So ${day(today + ask.by + extra)} is ${Math.abs(ask.by + extra)} days ${ask.by + extra > 0 ? "after" : "before"} today, and today is ${DAYS[today]}.`,
        `The day asked is ${day(today + want.by)}.`,
      ],
    };
  },
  (r) => {
    const y = r.int(2025, 2031),
      same = (v: number) => weekday(v, 0, 1) === weekday(y, 0, 1) && leap(v) === leap(y);
    let next = y + 1;
    while (!same(next)) next++;
    const others = r.mix(Array.from({ length: 40 }, (_, i) => y + 1 + i).filter((v) => !same(v) && Math.abs(v - next) <= 8));
    return {
      body: `Which of these years has the same calendar as ${y}?`,
      right: String(next),
      wrong: others.map(String),
      steps: [
        `The same calendar needs the same day on 1 January and the same kind of year: ${y} is ${leap(y) ? "a leap year" : "an ordinary year"}.`,
        `An ordinary year moves 1 January on by 1 day and a leap year by 2.`,
        `Adding these from ${y}, the moves first make full weeks with the same kind of year at ${next}.`,
      ],
    };
  },
];

/* ---------- Clocks ---------- */

export const clock = (h: number, m: number) => h + ":" + String(m).padStart(2, "0");
export const degrees = (v: number) => (Number.isInteger(v) ? v : Math.floor(v) + " 1/2") + "°";

const clocks: Maker[] = [
  (r) => {
    const h = r.int(1, 12),
      m = r.pick([10, 20, 24, 30, 40, 50, 25, 15, 45, 35]);
    const hour = 30 * (h % 12) + m / 2,
      minute = 6 * m,
      gap = Math.abs(hour - minute),
      angle = Math.min(gap, 360 - gap),
      forgot = Math.abs(30 * (h % 12) - minute);
    if (!angle || angle === 180) return null;
    return {
      body: `What is the smaller angle between the hour hand and the minute hand of a clock at ${clock(h, m)}?`,
      right: degrees(angle),
      wrong: [degrees(Math.min(forgot, 360 - forgot)), degrees(360 - angle), degrees(Math.abs(angle - m / 2)), degrees(angle + m / 2)],
      steps: [
        `Hour hand: 30 × ${h % 12} + ${m} ÷ 2 = ${hour} degrees from 12.`,
        `Minute hand: 6 × ${m} = ${minute} degrees from 12.`,
        `Difference = ${gap} degrees${gap > 180 ? `, so the smaller angle is 360 − ${gap} = ${angle}` : ""}.`,
      ],
    };
  },
  (r) => {
    const h = r.int(1, 10);
    const t = (v: number) => mixed(60 * v, 11) + " minutes past ";
    return {
      body: `At what time between ${h} o'clock and ${h + 1} o'clock do the hour hand and the minute hand lie exactly over each other?`,
      right: t(h) + h,
      wrong: [5 * h + " minutes past " + h, mixed(11 * 5 * h, 12) + " minutes past " + h, t(h + 1) + h, mixed(65 * h, 12) + " minutes past " + h],
      steps: [
        `At ${h} o'clock the minute hand is ${30 * h} degrees behind.`,
        `It gains 6 − 1/2 = 5 1/2 degrees a minute.`,
        `Time = ${30 * h} ÷ 5 1/2 = ${mixed(60 * h, 11)} minutes past ${h}.`,
      ],
    };
  },
  (r) => {
    const h = r.int(1, 10),
      m = r.pick([5, 10, 15, 20, 25, 35, 40, 45, 50]);
    const real = 11 * 60 + 60 - (h * 60 + m),
      rh = Math.floor(real / 60),
      rm = real % 60;
    return {
      body: `A clock seen in a mirror appears to show ${clock(h, m)}. What is the real time?`,
      right: clock(rh, rm),
      wrong: [clock((rh % 12) + 1, rm), clock(12 - h, m), clock(h, 60 - m)],
      steps: [`Real time = 11 h 60 min − ${h} h ${m} min = ${rh} h ${rm} min.`],
    };
  },
  (r) => {
    const start = r.int(6, 9),
      hours = r.int(6, 11),
      g = r.int(2, 5),
      end = start + hours;
    const at = (hh: number, mm: number) => {
      const total = (hh * 60 + mm + 1440) % 1440;
      return clock(((Math.floor(total / 60) + 11) % 12) + 1, total % 60) + (total < 720 ? " am" : " pm");
    };
    return {
      body: `A clock is set right at ${at(start, 0)}. It gains ${g} minutes in every hour. What time will it show when the true time is ${at(end, 0)}?`,
      right: at(end, g * hours),
      wrong: [at(end, -g * hours), at(end, g), at(end, g * (hours - 1)), at(end, g * (hours + 1))],
      steps: [
        `True hours passed from ${at(start, 0)} to ${at(end, 0)} = ${hours}.`,
        `Gain = ${hours} × ${g} = ${hours * g} minutes.`,
        `The clock shows ${at(end, g * hours)}.`,
      ],
    };
  },
  (r) => {
    const h = r.int(4, 8);
    const t = (top: number) => mixed(top, 11) + " minutes past " + h;
    return {
      body: `At what time between ${h} o'clock and ${h + 1} o'clock are the two hands of a clock at right angles for the first time?`,
      right: t(60 * h - 180),
      wrong: [t(60 * h + 180), t(60 * h), 5 * (h - 3) + " minutes past " + h],
      steps: [
        `At ${h} o'clock the minute hand is ${30 * h} degrees behind.`,
        `For the first right angle it must be 90 degrees behind, so it has to gain ${30 * h} − 90 = ${30 * h - 90} degrees.`,
        `Time = ${30 * h - 90} ÷ 5 1/2 = ${mixed(60 * h - 180, 11)} minutes past ${h}.`,
      ],
    };
  },
];

/* ---------- The list the outline chooses from ---------- */

export const SKILLS = {
  "work-together": { about: "time and work: two or three people working together", makers: workTogether },
  "work-leave": { about: "time and work: someone leaves, joins or works on alternate days", makers: workLeave },
  "work-pipes": { about: "pipes and cisterns, leaks", makers: workPipes },
  "work-days": { about: "workers, days and hours; efficiency", makers: workDays },
  "ratio-share": { about: "ratio: sharing money in a ratio", makers: ratioShare },
  "ratio-change": { about: "ratio: ratios that change, ages, mixtures, income and spending", makers: ratioChange },
  "average-basic": { about: "average: totals, removing and combining groups", makers: averageBasic },
  "average-change": { about: "average: replacement, new member, wrong entry, batting average", makers: averageChange },
  "percent-change": { about: "percentage increase, decrease and successive change", makers: percentChange },
  "percent-compare": { about: "percentage comparisons, pass marks, elections", makers: percentCompare },
  profit: { about: "profit, loss, marked price and discount", makers: profit },
  interest: { about: "simple interest", makers: interest },
  series: { about: "number series", makers: series },
  coding: { about: "letter and number coding", makers: coding },
  direction: { about: "direction sense, turns, distances, shadows", makers: direction },
  "seating-row": { about: "seating arrangement in a row", makers: seating(false) },
  "seating-circle": { about: "seating arrangement round a table", makers: seating(true) },
  blood: { about: "blood relations", makers: blood },
  syllogism: { about: "syllogism: statements and conclusions", makers: syllogism },
  ranking: { about: "ordering and ranking: positions in a row, order by height or marks", makers: ranking },
  calendar: { about: "calendar: day of the week, odd days, leap years", makers: calendar },
  clocks: { about: "clocks: angle between hands, meeting hands, mirror and gaining clocks", makers: clocks },
} satisfies Record<string, { about: string; makers: Maker[] }>;
export type Skill = keyof typeof SKILLS;
export const isSkill = (s: string): s is Skill => Object.hasOwn(SKILLS, s);
/** Skills whose questions and lessons exist in Hindi too. */
export const HINDI_SKILLS: Skill[] = ["ratio-share", "ratio-change", "average-basic", "average-change"];

const NAMES = [...MEN, ...WOMEN, ...Object.values(HINDI_NAMES)];

/**
 * One question of one type (the maker at `index`). The same seed gives the same question. `bodies` holds what the
 * book already has: no question twice, and no coded word twice.
 */
export function draw(skill: Skill, index: number, seed: number, hindi: boolean, bodies: Set<string>, make: Maker = SKILLS[skill].makers[index]): Puzzle {
  const r = random(seed);
  for (let tries = 0; tries < 400; tries++) {
    const d = make(r, hindi);
    const own = d && d.body + (d.data ? JSON.stringify(d.data) : "");
    if (!d || bodies.has(own!)) continue;
    const words = d.body.match(/\b[A-Z]{4,}\b/g) ?? [];
    if (tries < 200 && words.some((w) => bodies.has("word:" + w))) continue;
    // A question with no numbers in it is the same question under another name.
    const shape = /\d/.test(d.body) ? null : "shape:" + NAMES.reduce((s, n) => s.replaceAll(n, "#"), d.body);
    if (shape && tries < 200 && bodies.has(shape)) continue;
    const list = options(r, d);
    if (!list) continue;
    // Above warm up at least two options are real mistakes, not numbers near the answer.
    if (tries < 200 && list.filter((o) => o !== d.right && d.wrong.includes(o)).length < (levelOf(KINDS[skill][index]) > 1 ? 2 : 1)) continue;
    bodies.add(own!);
    words.forEach((w) => bodies.add("word:" + w));
    if (shape) bodies.add(shape);
    return {
      level: levelOf(KINDS[skill][index]),
      body: d.body,
      options: list,
      answer: list.indexOf(d.right),
      steps: d.steps,
      ...(d.figures?.length ? { figures: d.figures } : {}),
      ...(d.data ? { data: d.data } : {}),
      traps: list.filter((o) => o !== d.right && d.wrong.includes(o)).length,
    };
  }
  throw Error("No question for " + skill + " " + index);
}
