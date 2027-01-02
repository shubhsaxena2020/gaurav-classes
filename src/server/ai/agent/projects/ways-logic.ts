// Two more ways of asking every type of reasoning question. The order follows the makers in puzzles.ts.
import type { Figure } from "./figures";
import {
  ALL_BEARINGS, COMPASS, DAYS, MONTHS, WORDS, arrangements, bearing, chain, clock, clueText, consistent, day, degrees, derive,
  direct, everything, family, follows, judgeSyllogism, key, leap, legs, mixed, net, nth, opposite, people, picture, places,
  plain, pos, reasons, relation, say, seatingPuzzle, seatingSteps, sets, shift, story, triangle, turnWord, walk, weekday,
  ONES, denies, type Draft, type Maker, type Move, type Rand, type Seating, type Statement, type Syllogism,
} from "./puzzles";
import { q } from "./ways-work";

/* ---------- Number series ---------- */

type Series = (r: Rand) => { t: number[]; why: string; step: number };
const SERIES: Series[] = [
  (r) => {
    const a = r.int(3, 30),
      d = r.int(4, 13);
    return { t: Array.from({ length: 7 }, (_, i) => a + i * d), why: `Each number is ${d} more than the one before.`, step: d };
  },
  (r) => {
    const t = [r.int(2, 20)],
      first = r.int(2, 7),
      grow = r.int(2, 5);
    for (let i = 0; i < 6; i++) t.push(t[i] + first + grow * i);
    return { t, why: `The differences are ${t.slice(1).map((v, i) => v - t[i]).join(", ")}: they rise by ${grow} each time.`, step: grow };
  },
  (r) => {
    const k = r.pick([2, 3]),
      c = r.pick([-2, -1, 1, 2, 3]),
      t = [r.int(3, 7)];
    for (let i = 0; i < 5; i++) t.push(t[i] * k + c);
    return { t, why: `Each number is the previous one × ${k} ${c < 0 ? "− " + -c : "+ " + c}.`, step: Math.abs(c) };
  },
  (r) => {
    const a = r.int(2, 9),
      d = r.int(3, 6),
      b = r.int(40, 70),
      e = r.int(4, 8);
    const t = [0, 1, 2, 3].flatMap((i) => [a + i * d, b - i * e]);
    return { t, why: `Two series take turns: one goes up by ${d} from ${a}, the other down by ${e} from ${b}.`, step: d };
  },
];
const series: Maker[][] = SERIES.map((make, kind) => [
  (r) => {
    const { t, why } = make(r),
      i = r.int(2, t.length - 3);
    const shown = t.map((v, j) => (j === i ? "?" : v)).join(", ");
    // Taking the number halfway between the neighbours, or carrying on the last difference.
    const other = kind === 3 ? [t[i - 1], t[i + 1]] : [Math.round((t[i - 1] + t[i + 1]) / 2), 2 * t[i - 1] - t[i - 2]];
    return q(`Which number should stand in place of the question mark? ${shown}`, String(t[i]), [...other.map(String), String(t[i] + (t[i] - t[i - 1] > 0 ? 2 : -2))], [why, `The missing number is ${t[i]}.`]);
  },
  (r) => {
    const { t, why, step } = make(r),
      i = r.int(2, t.length - 2),
      bad = t[i] + r.pick([-1, 1]) * Math.max(1, Math.min(step, 3));
    if (t.includes(bad)) return null;
    const shown = t.map((v, j) => (j === i ? bad : v));
    return q(`One number in this series is wrong. Which one? ${shown.join(", ")}`, String(bad), [String(shown[i - 1]), String(shown[i + 1]), String(shown[i - 2])], [why, `So ${bad} should be ${t[i]}.`]);
  },
]);

/* ---------- Coding ---------- */

type Cipher = (r: Rand) => { enc: (w: string) => string; wrong: ((w: string) => string)[]; why: string };
const opp = (w: string) => [...w].map((c) => String.fromCharCode(64 + 27 - pos(c))).join("");
const back = (w: string) => [...w].reverse().join("");
const CIPHERS: Record<number, Cipher> = {
  0: (r) => {
    const k = r.int(1, 5);
    return { enc: (w) => shift(w, () => k), wrong: [(w) => shift(w, () => -k), (w) => shift(w, () => k + 1), (w) => shift(w, (i) => (i ? k : k + 1))], why: `Each letter moves ${places(k)} forward.` };
  },
  1: (r) => {
    const k = r.int(1, 4);
    return { enc: (w) => shift(back(w), () => k), wrong: [(w) => shift(w, () => k), (w) => back(w), (w) => shift(back(w), () => -k)], why: `The word is reversed and then each letter moves ${places(k)} forward.` };
  },
  2: (r) => {
    const k = r.int(1, 3);
    return { enc: (w) => shift(w, (i) => (i % 2 ? -k : k)), wrong: [(w) => shift(w, () => k), (w) => shift(w, (i) => (i % 2 ? k : -k)), (w) => shift(w, (i) => i + 1)], why: `Letters in odd places move ${k} forward and letters in even places move ${k} back.` };
  },
  4: () => ({ enc: opp, wrong: [(w) => opp(back(w)), (w) => shift(opp(w), () => 1), (w) => shift(opp(w), () => -1)], why: "Each letter is changed to its opposite: A and Z, B and Y (the two places add to 27)." }),
};
const cipher = (kind: number): Maker[] => [
  (r) => {
    const { enc, wrong, why } = CIPHERS[kind](r),
      [a, b, c, d, e] = r.mix(WORDS);
    const right = `${b} → ${enc(b)}`;
    const others = [c, d, e].map((w, i) => `${w} → ${wrong[i](w)}`);
    if ([c, d, e].some((w, i) => wrong[i](w) === enc(w))) return null;
    return q(`In a certain code ${a} is written as ${enc(a)}. Which of these is written correctly in the same code?`, right, others, [why, `So ${b} is written as ${enc(b)}; in the other choices a different move has been used.`]);
  },
  (r) => {
    const { enc, wrong, why } = CIPHERS[kind](r),
      [a, b, c] = r.mix(WORDS);
    return q(`The table shows two words written in a certain code. How is ${c} written in that code?`, enc(c), wrong.map((f) => f(c)), [why, `${c} becomes ${enc(c)}.`], ["Word", "Code"], [[a, enc(a)], [b, enc(b)]]);
  },
];
const total = (w: string) => [...w].reduce((n, c) => n + pos(c), 0);
const numbered: Maker[] = [
  (r) => {
    const [a, c, b, ...rest] = r.mix(WORDS);
    const others = rest.filter((w) => total(w) !== total(b) && ![a, c].includes(w)).slice(0, 3);
    if (total(a) === total(c) || others.length < 3) return null;
    return q(`In a certain code ${a} is written as ${total(a) * 2} and ${c} as ${total(c) * 2}. Which of these words is written as ${total(b) * 2}?`, b, others, [
      "The code is twice the sum of the letters' places in the alphabet.",
      `${b}: ${[...b].map(pos).join(" + ")} = ${total(b)}, and twice that is ${total(b) * 2}.`,
    ]);
  },
  (r) => {
    const [a, c, x, y] = r.mix(WORDS);
    const [b, d] = total(x) > total(y) ? [x, y] : [y, x];
    const gap = 2 * (total(b) - total(d));
    if (total(a) === total(c) || !gap) return null;
    return q(`In a certain code ${a} is written as ${total(a) * 2} and ${c} as ${total(c) * 2}. By how much is the code for ${b} more than the code for ${d}?`, String(gap), [String(gap / 2), String(2 * (total(b) + total(d))), String(total(b) * 2 - total(d))], [
      "The code is twice the sum of the letters' places.",
      `${b} = ${total(b) * 2} and ${d} = ${total(d) * 2}.`,
      `Difference = ${gap}.`,
    ]);
  },
];
const coding: Maker[][] = [cipher(0), cipher(1), cipher(2), numbered, cipher(4)];

/* ---------- Direction ---------- */

const way = (d: number) => COMPASS[d % 4].toLowerCase();
const turnName = ["did not turn", "turned right", "turned back", "turned left"];
const table = (start: number, moves: Move[]) => {
  const w = walk(start, moves);
  return { w, rows: moves.map((m, i) => [i + 1, w.headings[i] === undefined ? "" : COMPASS[w.headings[i]], m.length + " m"]) };
};
const HEAD = ["Part of walk", "Direction", "Distance"];

const direction: Maker[][] = [
  [
    (r) => {
      const [x] = people(r, 1),
        start = r.int(0, 3),
        turns = r.mix<1 | 2 | 3>([r.pick<1 | 3>([1, 3]), r.pick<1 | 3>([1, 3]), 2]),
        end = turns.reduce((h, t) => (h + t) % 4, start);
      return q(`${x} ${turns.map(turnWord).join(", then ")}, and is now facing ${way(end)}. Which way was ${x} facing at first?`, COMPASS[start], [COMPASS[end], COMPASS[(end + turns[0]) % 4], ...r.mix(COMPASS.filter((c) => c !== COMPASS[start]))], [
        `Undo the turns, last one first: ${[...turns].reverse().map((t) => (t === 1 ? "turn left" : t === 3 ? "turn right" : "turn back")).join(", ")}.`,
        `Starting from ${way(end)} this ends at ${way(start)}.`,
      ]);
    },
    (r) => {
      const [x] = people(r, 1),
        start = r.int(0, 3),
        one = r.pick<1 | 3>([1, 3]),
        hidden = r.int(1, 3),
        end = (start + one + hidden) % 4;
      return q(`${x} is facing ${way(start)}. ${x} ${turnWord(one)}, makes one more turn, and is then facing ${way(end)}. What was the second turn?`, turnName[hidden], [turnName[(end - start + 4) % 4], turnName[(hidden + 2) % 4], ...turnName], [
        `After the first turn ${x} faces ${way(start + one)}.`,
        `From ${way(start + one)} to ${way(end)}, ${x} ${turnName[hidden]}.`,
      ]);
    },
  ],
  [
    (r) => {
      const [x] = people(r, 1),
        [p, s, h] = r.pick([[6, 8, 10], [5, 12, 13], [9, 12, 15], [8, 15, 17], [12, 16, 20], [7, 24, 25]]),
        first = r.int(0, 3);
      return q(`${x} walks ${p} m towards the ${way(first)}, turns right and walks some distance. ${x} is then ${h} m from the start in a straight line. How far did ${x} walk after turning?`, s + " m", [h - p + " m", h + p + " m", h + " m"], [
        "The two parts of the walk and the straight line make a right-angled triangle.",
        `Second part = √(${h}² − ${p}²) = ${s} m.`,
      ]);
    },
    (r) => {
      const w = triangle(r, 3),
        [x] = people(r, 1);
      if (!w) return null;
      const t = table(w.start, w.moves),
        sum = w.moves.reduce((n, m) => n + m.length, 0);
      return q(`The table shows the three parts of ${x}'s walk. How far is ${x} from the starting point at the end?`, w.distance + " m", [sum + " m", Math.abs(w.x) + Math.abs(w.y) + " m", Math.max(Math.abs(w.x), Math.abs(w.y)) + " m"], [net(w.x, w.y), `Distance = √(${Math.abs(w.x)}² + ${Math.abs(w.y)}²) = ${w.distance} m.`], HEAD, t.rows);
    },
  ],
  [
    (r) => {
      const w = triangle(r, 4),
        [x] = people(r, 1);
      if (!w) return null;
      const t = table(w.start, w.moves),
        where = bearing(w.x, w.y);
      return q(`The table shows ${x}'s walk, part by part. How far and in which direction is ${x} now from the start?`, w.distance + " m, " + where, [w.distance + " m, " + bearing(-w.x, -w.y), Math.abs(w.x) + Math.abs(w.y) + " m, " + where, w.distance + " m, " + bearing(-w.x, w.y)], [net(w.x, w.y), `Distance = √(${Math.abs(w.x)}² + ${Math.abs(w.y)}²) = ${w.distance} m, towards the ${where}.`], HEAD, t.rows);
    },
    (r) => {
      const w = triangle(r, 3),
        [x] = people(r, 1);
      if (!w) return null;
      const home = bearing(-w.x, -w.y);
      return q(`${story(x, w.start, w.moves)} ${x} now wants to go straight back to the starting point. How far must ${x} walk, and in which direction?`, w.distance + " m, " + home, [w.distance + " m, " + bearing(w.x, w.y), Math.abs(w.x) + Math.abs(w.y) + " m, " + home, w.distance + " m, " + bearing(-w.x, w.y)], [legs(w), net(w.x, w.y), `Back is the opposite way: ${w.distance} m towards the ${home}.`]);
    },
  ],
  [
    (r) => {
      const w = triangle(r, 3),
        [x] = people(r, 1);
      if (!w) return null;
      const t = table(w.start, w.moves),
        home = bearing(-w.x, -w.y);
      return q(`The table shows ${x}'s walk. In which direction is the starting point from where ${x} stands at the end?`, home, [bearing(w.x, w.y), bearing(-w.x, w.y), bearing(w.x, -w.y), ...r.mix(ALL_BEARINGS)], [net(w.x, w.y), `The start is the opposite way: ${home}.`], HEAD, t.rows);
    },
    (r) => {
      const [x, y] = people(r, 2),
        east = r.int(3, 12),
        north = r.int(3, 12),
        sx = r.pick([1, -1]),
        sy = r.pick([1, -1]);
      const h = sx > 0 ? "east" : "west",
        v = sy > 0 ? "north" : "south",
        from = bearing(-sx, -sy);
      return q(`${y}'s house is reached from ${x}'s house by going ${east} km ${h} and then ${north} km ${v}. In which direction is ${x}'s house from ${y}'s house?`, from, [bearing(sx, sy), bearing(-sx, sy), bearing(sx, -sy), ...r.mix(ALL_BEARINGS)], [`${y}'s house is to the ${bearing(sx, sy)} of ${x}'s.`, `Looking back is the opposite direction: ${from}.`]);
    },
  ],
  [
    (r) => {
      const [x] = people(r, 1),
        morning = r.int(0, 1) === 1,
        facing = r.pick(morning ? [0, 2] : [0, 2]),
        shadow = morning ? 3 : 1,
        side = (shadow - facing + 4) % 4 === 1 ? "right" : "left";
      return q(`${x} stands facing ${way(facing)}, and the shadow of a pole falls to ${x}'s ${side}. The sun is low. Is it just after sunrise or just before sunset?`, morning ? "Just after sunrise" : "Just before sunset", [morning ? "Just before sunset" : "Just after sunrise", "At noon", "It cannot be told"], [
        `Facing ${way(facing)}, the ${side} side is ${way(shadow)}.`,
        `Shadows fall ${way(shadow)} when the sun is in the ${way(shadow + 2)}: ${morning ? "just after sunrise" : "just before sunset"}.`,
      ]);
    },
    (r) => {
      const [x] = people(r, 1),
        morning = r.int(0, 1) === 1,
        facing = r.int(0, 3),
        shadow = morning ? 3 : 1,
        names = ["in front", "to the right", "behind", "to the left"],
        at = (shadow - facing + 4) % 4;
      return q(`${morning ? "Just after sunrise" : "Just before sunset"}, ${x} stands facing ${way(facing)}. Where does ${x}'s shadow fall?`, names[at], [names[(at + 2) % 4], names[(facing - shadow + 4) % 4], ...names], [
        `The sun is in the ${way(shadow + 2)}, so the shadow falls to the ${way(shadow)}.`,
        `Facing ${way(facing)}, ${way(shadow)} is ${names[at]}.`,
      ]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        [p, s] = r.pick([[12, 5], [8, 6], [15, 8], [12, 9], [24, 7]]),
        up = r.int(2, p - 2),
        other = r.int(2, 9),
        east = s + other,
        where = bearing(east - other, up - (up - p));
      return q(`${x} and ${y} start from the same point. ${x} walks ${up} m north and then ${east} m east. ${y} walks ${p - up} m south and then ${other} m east. In which direction is ${x} from ${y}?`, where, [bearing(-s, -p), bearing(-s, p), bearing(s, -p), ...r.mix(ALL_BEARINGS)], [
        `${x} is ${up} m north and ${east} m east of the start; ${y} is ${p - up} m south and ${other} m east.`,
        `From ${y}, ${x} is ${p} m north and ${s} m east: ${where}.`,
      ]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        [p, s, h] = r.pick([[5, 12, 13], [8, 6, 10], [15, 8, 17], [12, 9, 15], [24, 7, 25]]),
        up = r.int(2, p - 2),
        other = r.int(2, 9),
        east = s + other;
      return q(`${x} and ${y} start from the same point. ${x} walks ${up} m north and then ${east} m east. ${y} walks ${p - up} m south and then some distance east, less than ${east} m. They are now ${h} m apart. How far east did ${y} walk?`, other + " m", [s + " m", east + s + " m", h - p + " m"], [
        `North to south they are ${up} + ${p - up} = ${p} m apart.`,
        `East to west they must be √(${h}² − ${p}²) = ${s} m apart.`,
        `${y} walked ${east} − ${s} = ${other} m east.`,
      ]);
    },
  ],
  [
    (r) => {
      const [a, b, c, d] = r.mix(["Rampur", "Sitapur", "Madhavpur", "Kheri", "Barwa", "Nandgaon", "Deori", "Salon"]),
        [p, s, h] = r.pick([[3, 4, 5], [6, 8, 10], [5, 12, 13], [9, 12, 15], [8, 15, 17]]),
        extra = r.int(2, 9);
      return q(`${b} is ${p + extra} km north of ${a}. ${c} is ${s} km east of ${b}. ${d} is ${extra} km south of ${c}. How far is ${d} from ${a} in a straight line?`, h + " km", [p + extra + s + extra + " km", p + s + " km", p + extra + s + " km"], [
        `From ${a}: ${p + extra} − ${extra} = ${p} km north and ${s} km east.`,
        `Distance = √(${p}² + ${s}²) = ${h} km.`,
      ]);
    },
    (r) => {
      const [a, b, c, d, e] = r.mix(["Rampur", "Sitapur", "Madhavpur", "Kheri", "Barwa", "Nandgaon", "Deori", "Salon"]),
        north = r.int(6, 15),
        east = r.int(3, 12),
        south = r.int(2, 20),
        west = r.int(2, 14),
        x = east - west,
        y = north - south;
      if (!x || !y) return null;
      const where = bearing(x, y),
        net = (n: number, plus: string, minus: string, up: number, down: number) => `${Math.max(up, down)} − ${Math.min(up, down)} = ${Math.abs(n)} km ${n > 0 ? plus : minus}`;
      return q(`The table shows the road from ${a} to ${e}. In which direction is ${e} from ${a}?`, where, [bearing(-x, -y), bearing(-x, y), bearing(x, -y)], [
        `East-west: ${net(x, "east", "west", east, west)}. North-south: ${net(y, "north", "south", north, south)}.`,
        `So ${e} is to the ${where} of ${a}.`,
      ], ["From and to", "Direction", "Distance"], [[`${a} to ${b}`, "North", north + " km"], [`${b} to ${c}`, "East", east + " km"], [`${c} to ${d}`, "South", south + " km"], [`${d} to ${e}`, "West", west + " km"]]);
    },
  ],
  [
    (r) => {
      const [x] = people(r, 1),
        start = r.int(0, 7),
        a = r.pick([90, 135, 180, 225]),
        b = r.pick([45, 90, 270, 315]),
        net = a - b,
        at = (deg: number) => EIGHT[(((start * 45 + deg) % 360) + 360) % 360 / 45];
      return q(`${x} turns ${a} degrees clockwise and then ${b} degrees anticlockwise, and is now facing ${at(net).toLowerCase()}. Which way was ${x} facing at first?`, EIGHT[start], [at(net), at(2 * net), at(a + b), at(-a), at(b)], [
        `The net turn is ${a} − ${b} = ${net} degrees.`,
        `Turn back through it from ${at(net).toLowerCase()}: ${x} was facing ${EIGHT[start].toLowerCase()}.`,
      ]);
    },
    (r) => {
      const [x] = people(r, 1),
        start = r.int(0, 7),
        a = r.pick([90, 135, 180, 225]),
        need = r.pick([45, 90, 135]),
        end = EIGHT[(start + (a - need) / 45 + 16) % 8];
      return q(`${x} is facing ${EIGHT[start].toLowerCase()} and turns ${a} degrees clockwise. How far must ${x} now turn anticlockwise to face ${end.toLowerCase()}?`, need + " degrees", [360 - need + " degrees", a + need + " degrees", a + " degrees"], [
        `After the first turn ${x} faces ${EIGHT[(start + a / 45) % 8].toLowerCase()}.`,
        `Each step of the eight-point compass is 45 degrees, so ${need} degrees anticlockwise are needed.`,
      ]);
    },
  ],
];
const EIGHT = ["North", "North-east", "East", "South-east", "South", "South-west", "West", "North-west"];
/* ---------- Seating ---------- */

type Ask = (r: Rand, p: Seating, seats: number[]) => { question: string; of: (s: number[]) => string; wrong: string[]; last: string } | null;
const toRight = (p: Seating) => (p.table.circle && !p.table.outward ? -1 : 1);
const seatOf = (s: number[], who: number) => s.indexOf(who);
const between: Ask = (r, p) => {
  const [a, b] = r.mix(p.names.map((_, i) => i)),
    n = p.table.size;
  const count = (s: number[]) =>
    p.table.circle ? ((((seatOf(s, b) - seatOf(s, a)) * toRight(p)) % n) + n) % n - 1 : Math.abs(seatOf(s, a) - seatOf(s, b)) - 1;
  return {
    question: p.table.circle ? `How many persons sit between ${p.names[a]} and ${p.names[b]}, counting to the right of ${p.names[a]}?` : `How many persons sit between ${p.names[a]} and ${p.names[b]}?`,
    of: (s) => String(count(s)),
    wrong: ["0", "1", "2", "3", "4"],
    last: `Count the seats from ${p.names[a]} to ${p.names[b]}.`,
  };
};
const place: Ask = (r, p, seats) => {
  const a = r.int(0, p.table.size - 1),
    n = p.table.size,
    name = p.names[a];
  if (!p.table.circle)
    return {
      question: `What is ${name}'s position from the left end?`,
      of: (s) => nth(seatOf(s, a) + 1),
      wrong: [nth(n - seatOf(seats, a)), nth(1), nth(2), nth(3), nth(4), nth(5)],
      last: `Number the places from the left and find ${name}.`,
    };
  const at = (s: number[], step: number) => p.names[s[(((seatOf(s, a) + step * toRight(p)) % n) + n) % n]];
  return {
    question: `Who sits second to the right of ${name}?`,
    of: (s) => at(s, 2),
    // Counting to the wrong side, or one seat short or long.
    wrong: [at(seats, -2), at(seats, 1), at(seats, -1), at(seats, 3)].filter((w) => w !== name),
    last: `Count two places to the right of ${name}.`,
  };
};
function seated(circle: boolean, level: 1 | 2 | 3, ask: Ask): Maker {
  return (r) => {
    const outward = circle && level === 3 && r.int(0, 1) === 1;
    const size = level === 1 || (level === 2 && !circle) ? 5 : 6;
    for (let tries = 0; tries < 60; tries++) {
      const p = seatingPuzzle(r, { circle, outward, size }, level);
      if (!p) continue;
      const seats = arrangements(p.table, p.clues)[0],
        a = ask(r, p, seats);
      if (!a) continue;
      const right = a.of(seats);
      // No single clue may give the new question away.
      if (p.clues.some((c) => new Set(arrangements(p.table, [c]).map(a.of)).size === 1)) continue;
      const list = p.names.slice(0, -1).join(", ") + " and " + p.names.at(-1);
      const many = ["", "", "", "", "Four", "Five", "Six"][size];
      const setting = circle ? `${many} friends, ${list}, sit round a table, all facing ${outward ? "outwards" : "the centre"}.` : `${many} friends, ${list}, sit in a row, all facing north.`;
      return {
        body: [setting, ...p.clues.map((c) => clueText(p.names, c)), a.question].join(" "),
        right,
        wrong: a.wrong.filter((w) => w !== right),
        steps: [...seatingSteps(p), `${a.last} The answer is ${right}.`],
        figures: [{ type: circle ? "circle" : "row", people: seats.map((i) => p.names[i]) } as Figure],
      };
    }
    return null;
  };
}
const seating = (circle: boolean): Maker[][] => ([1, 2, 3] as const).map((level) => [seated(circle, level, between), seated(circle, level, place)]);

/* ---------- Blood relations ---------- */

const DIRECT = ["Husband", "Wife", "Father", "Mother", "Son", "Daughter", "Brother", "Sister"];
const SIGNS = ["=", "#", "+", "−", "@", "$", "×", "÷"];
const terms = (male: boolean) =>
  male
    ? ["Father", "Son", "Brother", "Husband", "Uncle", "Nephew", "Grandfather", "Grandson", "Cousin", "Brother-in-law", "Father-in-law", "Son-in-law"]
    : ["Mother", "Daughter", "Sister", "Wife", "Aunt", "Niece", "Grandmother", "Granddaughter", "Cousin", "Sister-in-law", "Mother-in-law", "Daughter-in-law"];
function links(r: Rand, level: number) {
  const p = family(r),
    chain = [r.int(0, p.length - 1)];
  while (chain.length <= level + 1) {
    const from = chain.at(-1)!;
    const next = p.map((_, i) => i).filter((i) => !chain.includes(i) && DIRECT.includes(relation(p, from, i)));
    if (!next.length) return null;
    chain.push(r.pick(next));
  }
  const said = chain.slice(0, -1).map((a, i) => relation(p, a, chain[i + 1]));
  return { p, chain, said };
}
const blood: Maker[][] = [1, 2, 3].map((level) => [
  (r) => {
    const l = links(r, level);
    if (!l) return null;
    const { p, chain, said } = l,
      first = chain[0],
      last = chain.at(-1)!,
      answer = relation(p, last, first),
      forward = relation(p, first, last);
    if (!answer || !forward || said.includes(answer)) return null;
    return {
      body: `${said.map((rel, i) => `${p[chain[i]].name} is the ${rel.toLowerCase()} of ${p[chain[i + 1]].name}.`).join(" ")} How is ${p[last].name} related to ${p[first].name}?`,
      right: answer,
      // Nothing here says whether the person asked about is a man or a woman: the names do, so the other sex's word is not offered.
      wrong: [forward, ...r.mix(terms(p[last].male))].filter((t) => t !== answer && t !== terms(!p[last].male)[terms(p[last].male).indexOf(answer)]),
      steps: [...said.map((rel, i) => `${p[chain[i]].name} → ${rel.toLowerCase()} of ${p[chain[i + 1]].name}.`), `So ${p[first].name} is the ${forward.toLowerCase()} of ${p[last].name}, and ${p[last].name} is the ${answer.toLowerCase()} of ${p[first].name}.`],
    };
  },
  (r) => {
    const l = links(r, level);
    if (!l) return null;
    const { p, chain, said } = l,
      first = chain[0],
      last = chain.at(-1)!,
      answer = relation(p, first, last);
    if (!answer || said.includes(answer)) return null;
    const used = [...new Set(said)];
    const shown = r.mix([...used, ...r.mix(DIRECT.filter((d) => !used.includes(d))).slice(0, 1)]);
    const sign = (rel: string) => SIGNS[DIRECT.indexOf(rel)];
    const expression = said.map((rel, i) => `${p[chain[i]].name} ${sign(rel)}`).join(" ") + " " + p[last].name;
    return {
      body: `In a code the signs in the table join two names. In "${expression}", how is ${p[first].name} related to ${p[last].name}?`,
      right: answer,
      wrong: r.mix(terms(p[first].male).filter((t) => t !== answer)),
      data: { type: "table" as const, head: ["Code", "Meaning"], rows: shown.map((rel) => [`A ${sign(rel)} B`, `A is the ${rel.toLowerCase()} of B`]) },
      steps: [...said.map((rel, i) => `${p[chain[i]].name} ${sign(rel)} ${p[chain[i + 1]].name}: ${rel.toLowerCase()}.`), `Joining the links, ${p[first].name} is the ${answer.toLowerCase()} of ${p[last].name}.`],
    };
  },
]);

/* ---------- Syllogism ---------- */

const stated = (s: Syllogism) => `Statements: ${s.given.map((g) => say(s.names, g)).join(" ")}`;
const fresh = (r: Rand, s: Syllogism) => r.mix(everything(s.terms).filter((c) => !direct(s, c)));
const proved = (s: Syllogism, c: Statement) => follows(s, c) && derive(s.given).has(key(c));
const never = (s: Syllogism, c: Statement) => follows(s, opposite(c)) && derive(s.given).has(key(opposite(c)));
const open = (s: Syllogism, c: Statement) => !follows(s, c) && !follows(s, opposite(c));
/** Why one conclusion is certain, impossible, or only possible, in words a student can check. */
function explain(s: Syllogism, c: Statement, label: string) {
  const name = `${label.replace(/^(This|A|The) /, (m) => m.toLowerCase())} ("${plain(s.names, c)}")`;
  if (follows(s, c)) return [...reasons(s.names, derive(s.given).get(key(c))!), `So ${name} is certain.`];
  if (follows(s, opposite(c))) return [...reasons(s.names, derive(s.given).get(key(opposite(c)))!), `So ${name} can never be true: its opposite is certain.`];
  return [`${name.charAt(0).toUpperCase() + name.slice(1)} is possible but not certain: the statements allow it to be true and also to be false.`];
}
const ROMAN = ["I", "II", "III"];
/** A syllogism and three conclusions of the wanted kinds, each provable in words. */
function draft(r: Rand, terms: number, want: ("yes" | "no" | "open")[]) {
  const s = chain(r, terms);
  if (!consistent(s)) return null;
  const pool = fresh(r, s),
    picked: Statement[] = [];
  for (const w of want) {
    const found = pool.find((c) => !picked.includes(c) && (w === "yes" ? proved(s, c) : w === "no" ? never(s, c) : open(s, c)));
    if (!found) return null;
    picked.push(found);
  }
  return { s, picked };
}
const trying = (make: Maker): Maker => (r, hi) => {
  for (let i = 0; i < 400; i++) {
    const d = make(r, hi);
    if (d) return d;
  }
  return null;
};
const picked = (s: Syllogism, list: Statement[]) => "Conclusions: " + list.map((c, i) => `${ROMAN[i]}. ${say(s.names, c)}`).join(" ");
const figureFor = (s: Syllogism, falses: Statement[]) => {
  const cols = falses.length ? picture(s.terms, s.given, [falses[0]]) : null;
  return cols ? [sets(s.names, cols, `Keeps the statements; "${plain(s.names, falses[0])}" is false`)] : [];
};
const COUNTS = ["None of the three", "Only one", "Only two", "All three"];
/** Two open conclusions that deny each other make an "either or", which these forms of the question cannot answer. */
const eitherOr = (s: Syllogism, list: Statement[]) =>
  list.some((a) => open(s, a) && list.some((b) => open(s, b) && denies(a, b)));
const howMany = (terms: number, possible: boolean): Maker =>
  trying((r) => {
    const n = r.int(0, 3);
    const d = draft(r, terms, [0, 1, 2].map((i) => (i < n ? (possible ? (r.int(0, 1) ? "yes" : "open") : "yes") : possible ? "no" : "open")));
    if (!d || (!possible && eitherOr(d.s, d.picked))) return null;
    const { s } = d,
      list = r.mix(d.picked);
    return {
      body: `${stated(s)} ${picked(s, list)} How many of the three conclusions ${possible ? "can be true" : "certainly follow"}?`,
      right: COUNTS[n],
      wrong: COUNTS.filter((_, i) => i !== n),
      steps: [...list.flatMap((c, i) => explain(s, c, ROMAN[i])), `So: ${COUNTS[n].toLowerCase()}.`],
      figures: figureFor(s, list.filter((c) => !follows(s, c))),
    };
  });
const must = (terms: number): Maker =>
  trying((r) => {
    const d = draft(r, terms, ["yes", "open", "open", "open"]);
    if (!d) return null;
    const { s, picked: [right, ...wrong] } = d;
    return {
      body: `${stated(s)} Which one of these must be true?`,
      right: plain(s.names, right),
      wrong: wrong.map((w) => plain(s.names, w)),
      steps: [...explain(s, right, "This choice"), "Each of the other choices is possible but not forced."],
      figures: figureFor(s, wrong),
    };
  });
const notCertain = (terms: number): Maker =>
  trying((r) => {
    const d = draft(r, terms, ["open", "yes", "yes", "yes"]);
    if (!d) return null;
    const { s, picked: [right, ...wrong] } = d;
    return {
      body: `${stated(s)} Three of these are certain. Which one is NOT certain?`,
      right: plain(s.names, right),
      wrong: wrong.map((w) => plain(s.names, w)),
      steps: [...wrong.flatMap((w) => explain(s, w, "A choice")), ...explain(s, right, "The remaining choice")],
      figures: figureFor(s, [right]),
    };
  });
const impossible = (terms: number): Maker =>
  trying((r) => {
    const d = draft(r, terms, ["no", "open", "open", "yes"]);
    if (!d) return null;
    const { s, picked: [right, ...wrong] } = d;
    return {
      body: `${stated(s)} Which one of these is impossible?`,
      right: plain(s.names, right),
      wrong: wrong.map((w) => plain(s.names, w)),
      steps: [...explain(s, right, "This choice"), "Each of the other choices is true in at least one picture of the statements."],
    };
  });
const WHICH = ["Only I", "Only II", "Only III", "Only I and II", "Only I and III", "Only II and III", "All of I, II and III", "None of them"];
const whichOf = (mask: number) => WHICH[[7, 0, 1, 3, 2, 4, 5, 6][mask]];
const listed = (terms: number): Maker =>
  trying((r) => {
    const mask = r.int(1, 6);
    const d = draft(r, terms, [0, 1, 2].map((i) => (mask & (1 << i) ? "yes" : "open")));
    if (!d || eitherOr(d.s, d.picked)) return null;
    const { s, picked: list } = d;
    return {
      body: `${stated(s)} ${picked(s, list)} Which of the conclusions follow?`,
      right: whichOf(mask),
      // One conclusion too many or too few.
      wrong: r.mix([whichOf(mask ^ 1), whichOf(mask ^ 2), whichOf(mask ^ 4), whichOf(mask ^ 7)]),
      steps: [...list.flatMap((c, i) => explain(s, c, ROMAN[i])), `So the answer is: ${whichOf(mask)}.`],
      figures: figureFor(s, list.filter((c) => !follows(s, c))),
    };
  });
const one = (r: Rand) => {
  const names = r.mix(Object.keys(ONES)).slice(0, 2),
    kind = r.pick<"all" | "some" | "no">(["all", "some", "no"]);
  return { s: { names, given: [{ q: kind, a: 0, b: 1 } as Statement], terms: 2 }, kind };
};
const single: Maker[] = [
  trying((r) => {
    const { s, kind } = one(r);
    const pool = fresh(r, { ...s, given: [] }).concat(s.given);
    const right = pool.find((c) => never(s, c)),
      wrong = pool.filter((c) => !follows(s, opposite(c))).slice(0, 3);
    if (!right || wrong.length < 3 || !kind) return null;
    return {
      body: `Statement: ${say(s.names, s.given[0])} Which of these can never be true?`,
      right: plain(s.names, right),
      wrong: wrong.map((w) => plain(s.names, w)),
      steps: [...explain(s, right, "This choice"), "The other choices fit the statement in at least one picture."],
    };
  }),
  trying((r) => {
    const { s } = one(r);
    const pool = r.mix(everything(2));
    const a = pool.find((c) => proved(s, c) && key(c) !== key(s.given[0])),
      b = pool.find((c) => !follows(s, c));
    if (!a || !b) return null;
    const both = r.mix([a, b]);
    const right = both[0] === a ? "Only I follows" : "Only II follows";
    return {
      body: `Statement: ${say(s.names, s.given[0])} Conclusions: I. ${say(s.names, both[0])} II. ${say(s.names, both[1])}`,
      right,
      wrong: [right === "Only I follows" ? "Only II follows" : "Only I follows", "Both I and II follow", "Neither I nor II follows"],
      steps: both.flatMap((c, i) => explain(s, c, ROMAN[i])),
    };
  }),
];
const either: Maker[] = [
  trying((r) => {
    const s = chain(r, 3);
    if (!consistent(s)) return null;
    const pool = fresh(r, s),
      kind = r.pick<"all" | "no">(["all", "no"]);
    const pairOf = (c: Statement): [Statement, Statement] => [{ ...c, q: kind }, { ...c, q: kind === "all" ? "not" : "some" }];
    const good = pool.map(pairOf).find(([a, b]) => !direct(s, a) && judgeSyllogism(3, s.given, a, b) === "either");
    if (!good) return null;
    const wrong: [Statement, Statement][] = [];
    for (const c of pool) {
      const [a, b] = [c, pool[r.int(0, pool.length - 1)]];
      if (key(a) !== key(b) && judgeSyllogism(3, s.given, a, b) === "neither" && wrong.length < 3) wrong.push([a, b]);
    }
    if (wrong.length < 3) return null;
    const text = ([a, b]: [Statement, Statement]) => `${plain(s.names, a)} / ${plain(s.names, b)}`;
    return {
      body: `${stated(s)} For which pair of conclusions is the answer "either the first or the second follows"?`,
      right: text(good),
      wrong: wrong.map(text),
      steps: [
        `"${plain(s.names, good[0])}" and "${plain(s.names, good[1])}" are about the same two groups and one denies the other.`,
        "Neither is certain alone, but one of them is always true, so either one or the other follows.",
        "No other pair has both properties.",
      ],
      figures: figureFor(s, [good[0]]),
    };
  }),
  trying((r) => {
    const s = chain(r, 3);
    if (!consistent(s)) return null;
    const pool = fresh(r, s),
      kind = r.pick<"all" | "no">(["all", "no"]);
    const sure = pool.find((c) => proved(s, c));
    const pairOf = (c: Statement): [Statement, Statement] => [{ ...c, q: kind }, { ...c, q: kind === "all" ? "not" : "some" }];
    const good = pool.map(pairOf).find(([a, b]) => !direct(s, a) && sure && key(a) !== key(sure) && key(b) !== key(sure) && judgeSyllogism(3, s.given, a, b) === "either");
    if (!sure || !good) return null;
    const list = [sure, ...good];
    return {
      body: `${stated(s)} ${picked(s, list)} Which of the conclusions follow?`,
      right: "I, and either II or III",
      wrong: ["Only I", "Either II or III only", "I, II and III"],
      steps: [
        ...explain(s, sure, "I"),
        "II and III are about the same two groups and deny each other; neither is certain alone, so exactly one of them is true.",
        "So I follows, and either II or III.",
      ],
      figures: figureFor(s, [good[0]]),
    };
  }),
];
const asChoices = (possible: boolean): Maker =>
  trying((r) => {
    const mask = r.int(0, 3);
    const d = draft(r, 3, [0, 1].map((i) => (mask & (1 << i) ? (possible ? "open" : "no") : possible ? "no" : "open")));
    if (!d) return null;
    const { s, picked: list } = d,
      names = ["Neither I nor II", "Only I", "Only II", "Both I and II"];
    return {
      body: `${stated(s)} I. ${say(s.names, list[0])} II. ${say(s.names, list[1])} Which of I and II ${possible ? "is possible" : "can never be true"}?`,
      right: names[mask],
      wrong: names.filter((_, i) => i !== mask),
      steps: [...list.flatMap((c, i) => explain(s, c, ROMAN[i])), `So the answer is: ${names[mask]}.`],
    };
  });
const syllogism: Maker[][] = [
  single,
  [howMany(3, false), impossible(3)],
  [howMany(4, false), listed(4)],
  either,
  [notCertain(3), listed(3)],
  [must(3), asChoices(false)],
  [howMany(3, true), asChoices(true)],
];

/* ---------- Ordering and ranking ---------- */

const ranking: Maker[][] = [
  [
    (r) => {
      const [x] = people(r, 1),
        n = r.int(30, 55),
        a = r.int(8, 24);
      return q(`There are ${n} students in a row, and ${x} is ${nth(a)} from the left end. What is ${x}'s place from the right end?`, nth(n - a + 1), [nth(n - a), nth(n - a + 2), nth(n + a - 1)], [`Place from the right = ${n} − ${a} + 1 = ${n - a + 1}.`]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        a = r.int(5, 15),
        b = r.int(5, 15),
        k = r.int(2, 9);
      return q(`In a row, ${x} is ${nth(a)} from the left end and ${y} is ${nth(b)} from the right end. There are ${k} students between them, and ${x} is to the left of ${y}. How many students are in the row?`, String(a + b + k), [String(a + b - k - 2), String(a + b + k - 1), String(a + b + k + 1)], [`Left of and including ${x}: ${a}; between: ${k}; ${y} and everyone to the right: ${b}.`, `Total = ${a} + ${k} + ${b} = ${a + b + k}.`]);
    },
  ],
  [
    (r) => {
      const [x] = people(r, 1),
        top = r.int(6, 20),
        bottom = r.int(12, 35);
      return q(`${x} ranks ${nth(top)} from the top and ${nth(bottom)} from the bottom in a class. How many students are in the class?`, String(top + bottom - 1), [String(top + bottom), String(top + bottom + 1), String(bottom - top + 1)], [`${x} is counted twice in ${top} + ${bottom}.`, `Total = ${top + bottom} − 1 = ${top + bottom - 1}.`]);
    },
    (r) => {
      const [x] = people(r, 1),
        n = r.int(40, 70),
        failed = r.int(5, 12),
        k = r.int(8, 20),
        passed = n - failed;
      return q(`In a class of ${n} students, ${failed} failed. Among those who passed, ${x} ranks ${nth(k)} from the top. What is ${x}'s rank from the bottom among those who passed?`, nth(passed - k + 1), [nth(n - k + 1), nth(passed - k), nth(passed - k + 2)], [`Passed = ${n} − ${failed} = ${passed}.`, `Rank from the bottom = ${passed} − ${k} + 1 = ${passed - k + 1}.`]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        a = r.int(5, 14),
        k = r.int(3, 12),
        n = r.int(35, 55),
        b = n - a - k;
      if (b < 2) return null;
      return q(`In a row of ${n} students, ${x} is ${nth(a)} from the left. ${y} sits to the right of ${x} with ${k} students between them. What is ${y}'s place from the right end?`, nth(b), [nth(b + 1), nth(b + 2), nth(n - k + 1)], [`${y}'s place from the left = ${a} + ${k} + 1 = ${a + k + 1}.`, `From the right = ${n} − ${a + k + 1} + 1 = ${b}.`]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        a = r.int(12, 25),
        b = r.int(12, 25),
        n = r.int(28, 40),
        k = a + b - n - 2;
      if (k < 1 || k > 15) return null;
      return q(`In a row of ${n} students, ${x} is ${nth(a)} from the left and ${y} is ${nth(b)} from the right. How many students sit between them?`, String(k), [String(k + 2), String(k + 1), String(Math.abs(n - a - b) || k + 3)], [
        `${a} + ${b} is more than ${n}, so the two have crossed: ${y} sits to the left of ${x}.`,
        `${y}'s place from the left = ${n - b + 1}.`,
        `Between = ${a} − ${n - b + 1} − 1 = ${k}.`,
      ]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        a = r.int(6, 12),
        b = r.int(8, 18),
        c = a + r.int(3, 9);
      return q(`In a row, ${x} is ${nth(a)} from the left and ${y} is ${nth(b)} from the right. When they swap places, ${x} becomes ${nth(c)} from the left. How many are in the row?`, String(c + b - 1), [String(a + b - 1), String(c + b), String(c + a - 1)], [`After the swap ${x} stands where ${y} stood: ${nth(c)} from the left and ${nth(b)} from the right.`, `Total = ${c} + ${b} − 1 = ${c + b - 1}.`]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        a = r.int(6, 12),
        b = r.int(8, 18),
        c = a + r.int(3, 9);
      return q(`In a row, ${x} is ${nth(a)} from the left and ${y} is ${nth(b)} from the right. After they swap places, ${x} is ${nth(c)} from the left. How many students sit between the two?`, String(c - a - 1), [String(c - a), String(c - a + 1), String(c + b - 1 - a - b)], [`${x} moved from place ${a} to place ${c}, which is where ${y} was.`, `Between them: ${c} − ${a} − 1 = ${c - a - 1}.`]);
    },
  ],
  [
    (r) => {
      const order = people(r, 5),
        want = r.pick([0, 4]);
      const clues = r.mix([0, 1, 2, 3].map((i) => (r.int(0, 1) ? `${order[i]} scored more than ${order[i + 1]}.` : `${order[i + 1]} scored less than ${order[i]}.`)));
      return q(`${r.mix(order).join(", ").replace(/, (\w+)$/, " and $1")} wrote a test. ${clues.join(" ")} Who scored ${want ? "the least" : "the most"}?`, order[want], [order[4 - want], order[want ? 3 : 1], order[2]], ["Join the clues into one line from the highest score to the lowest.", order.join(" > "), `So it is ${order[want]}.`]);
    },
    (r) => {
      const order = people(r, 5),
        i = r.int(1, 3);
      const clues = r.mix([0, 1, 2, 3].map((k) => (r.int(0, 1) ? `${order[k]} is older than ${order[k + 1]}.` : `${order[k + 1]} is younger than ${order[k]}.`)));
      return q(`${r.mix(order).join(", ").replace(/, (\w+)$/, " and $1")} are cousins. ${clues.join(" ")} How many of them are older than ${order[i]}?`, String(i), [String(4 - i), String(i + 1), String(i - 1), String(i + 2)], ["Join the clues into one line from the oldest to the youngest.", order.join(" > "), `${i} of them stand before ${order[i]}.`]);
    },
  ],
];

/* ---------- Calendar ---------- */

const calendar: Maker[][] = [
  [
    (r) => {
      const today = r.int(0, 6),
        n = r.int(40, 200);
      if (n % 7 === 0) return null;
      return q(`After ${n} days it will be ${day(today + n)}. What day is it today?`, DAYS[today], [day(today + 2 * n), day(today + 1), day(today - 1), day(today + 2)], [`${n} = ${Math.floor(n / 7)} weeks and ${n % 7} days.`, `Count ${n % 7} days back from ${day(today + n)}: ${DAYS[today]}.`]);
    },
    (r) => {
      const today = r.int(0, 6),
        n = r.int(40, 200);
      if (n % 7 === 0) return null;
      return q(`If today is ${DAYS[today]}, what day of the week was it ${n} days ago?`, day(today - n), [day(today + n), day(today - n - 1), day(today - n + 1), day(today - n + 2)], [`${n} days = ${Math.floor(n / 7)} weeks and ${n % 7} days.`, `${n % 7} days before ${DAYS[today]} is ${day(today - n)}.`]);
    },
  ],
  [
    (r) => {
      const y = r.int(2027, 2031),
        m = r.int(3, 10),
        d = r.int(3, 27),
        n = r.int(40, 90),
        end = new Date(Date.UTC(y, m, d + n)),
        start = weekday(y, m, d);
      if (n % 7 === 0) return null;
      const dm = (x: Date) => `${x.getUTCDate()} ${MONTHS[x.getUTCMonth()]} ${x.getUTCFullYear()}`;
      return q(`${d} ${MONTHS[m]} ${y} is a ${DAYS[start]}. What are the date and the day ${n} days later?`, `${dm(end)}, ${day(start + n)}`, [`${dm(end)}, ${day(start + n + 1)}`, `${dm(new Date(Date.UTC(y, m, d + n + 1)))}, ${day(start + n + 1)}`, `${dm(new Date(Date.UTC(y, m, d + n - 1)))}, ${day(start + n - 1)}`], [`Counting ${n} days on from ${d} ${MONTHS[m]} reaches ${dm(end)}.`, `${n} days = ${Math.floor(n / 7)} weeks and ${n % 7} days, so the day is ${day(start + n)}.`]);
    },
    (r) => {
      const y = r.int(2027, 2031),
        m = r.int(1, 10),
        first = weekday(y, m, 1),
        want = r.int(0, 6),
        k = r.pick([2, 3]),
        date = 1 + ((want - first + 7) % 7) + 7 * (k - 1);
      return q(`1 ${MONTHS[m]} ${y} is a ${DAYS[first]}. On which date does the ${["", "", "second", "third"][k]} ${DAYS[want]} of that month fall?`, `${date} ${MONTHS[m]}`, [`${date - 7} ${MONTHS[m]}`, `${date + 7} ${MONTHS[m]}`, `${7 * k} ${MONTHS[m]}`, `${date + 1} ${MONTHS[m]}`], [`The first ${DAYS[want]} is on ${date - 7 * (k - 1)} ${MONTHS[m]}.`, `Add ${k - 1} week${k > 2 ? "s" : ""}: ${date} ${MONTHS[m]}.`]);
    },
  ],
  [
    (r) => {
      const y = r.int(2030, 2036),
        span = r.int(3, 6),
        m = r.pick([0, 2, 7, 9, 10]),
        d = r.int(2, 27),
        start = weekday(y, m, d),
        end = weekday(y - span, m, d),
        leaps = Array.from({ length: span + 1 }, (_, i) => y - span + i).filter((v) => leap(v) && Date.UTC(v, 1, 29) > Date.UTC(y - span, m, d) && Date.UTC(v, 1, 29) < Date.UTC(y, m, d));
      if (!leaps.length || start === end) return null;
      return q(`${d} ${MONTHS[m]} ${y} falls on a ${DAYS[start]}. On which day did ${d} ${MONTHS[m]} ${y - span} fall?`, DAYS[end], [day(start - span), day(end + 1), day(end - 1), day(start + span + leaps.length)], [`Going back ${span} years moves the day back by ${span}, and 1 more for each 29 February in between (${leaps.join(", ")}).`, `${span + leaps.length} days before ${DAYS[start]} is ${DAYS[end]}.`]);
    },
    (r) => {
      const y = r.int(2027, 2030),
        span = r.int(4, 7),
        m = r.pick([2, 7, 9, 10]),
        d = r.int(2, 27),
        [x] = people(r, 1),
        start = weekday(y, m, d),
        end = weekday(y + span, m, d),
        between = (Date.UTC(y + span, m, d) - Date.UTC(y, m, d)) / 86_400_000;
      if (start === end) return null;
      return q(`The table shows ${x}'s birthday in one year. On which day of the week does it fall in ${y + span}?`, DAYS[end], [day(start + span), day(end + 1), day(end - 1), day(start - between)], [`${span} years hold ${between - 365 * span} extra 29 February day(s).`, `The day moves on by ${span} + ${between - 365 * span} = ${span + between - 365 * span}, to ${DAYS[end]}.`], ["Birthday", "Day"], [[`${d} ${MONTHS[m]} ${y}`, DAYS[start]]]);
    },
  ],
  [
    (r) => {
      const today = r.int(0, 6),
        n = r.int(4, 9);
      return q(`Yesterday was ${day(today - 1)}. What day will it be ${n} days after tomorrow?`, day(today + 1 + n), [day(today + n), day(today - 1 + n), day(today + 2 + n)], [`Today is ${DAYS[today]}, so tomorrow is ${day(today + 1)}.`, `${n} days after that is ${day(today + 1 + n)}.`]);
    },
    (r) => {
      const today = r.int(0, 6),
        n = r.int(3, 5);
      return q(`${n} days before yesterday was a ${day(today - 1 - n)}. What day will the day after tomorrow be?`, day(today + 2), [day(today + 1), day(today), day(today + 2 - 2 * n - 1), day(today + 3)], [`Yesterday is ${n} days after ${day(today - 1 - n)}: ${day(today - 1)}.`, `Today is ${DAYS[today]}, so the day after tomorrow is ${day(today + 2)}.`]);
    },
  ],
  [
    (r) => {
      const y = r.int(2025, 2035),
        first = weekday(y, 0, 1),
        next = weekday(y + 1, 0, 1);
      return q(`1 January ${y} is a ${DAYS[first]}. On which day does 1 January ${y + 1} fall?`, DAYS[next], [day(next + 1), day(next - 1), DAYS[first], day(next + 2)], [`${y} is ${leap(y) ? "a leap year, with 2 odd days" : "an ordinary year, with 1 odd day"}.`, `So 1 January moves on to ${DAYS[next]}.`]);
    },
    (r) => {
      const y = r.int(2025, 2031),
        n = r.int(3, 9),
        days = (Date.UTC(y + n, 0, 1) - Date.UTC(y, 0, 1)) / 86_400_000,
        leaps = days - 365 * n,
        odd = days % 7;
      return q(`How many odd days are there in the ${n} years from 1 January ${y} to 31 December ${y + n - 1}?`, String(odd), [String(n % 7), String((odd + 1) % 7), String(leaps), String((odd + 6) % 7)], [`${n} years give ${n} odd days and the ${leaps} leap year(s) ${leaps} more.`, `${n + leaps} days leave ${odd} after whole weeks.`]);
    },
  ],
];

/* ---------- Clocks ---------- */

const angleAt = (h: number, m: number) => {
  const gap = Math.abs(30 * (h % 12) + m / 2 - 6 * m);
  return Math.min(gap, 360 - gap);
};
const clocks: Maker[][] = [
  [
    (r) => {
      const times: [number, number][] = [];
      for (let h = 1; h <= 12; h++) for (const m of [0, 10, 20, 30, 40, 50]) times.push([h, m]);
      const [h, m] = r.pick(times),
        angle = angleAt(h, m);
      if (!angle || angle === 180) return null;
      const others = r.mix(times.filter(([a, b]) => angleAt(a, b) !== angle && Math.abs(angleAt(a, b) - angle) <= 40)).slice(0, 3);
      return q(`At which of these times is the smaller angle between the hands of a clock ${degrees(angle)}?`, clock(h, m), others.map(([a, b]) => clock(a, b)), [`At ${clock(h, m)} the hour hand is at ${30 * (h % 12) + m / 2} degrees and the minute hand at ${6 * m} degrees.`, `The smaller angle between them is ${degrees(angle)}.`]);
    },
    (r) => {
      const h = r.int(1, 7),
        m = r.pick([10, 20, 30, 40, 50]),
        hours = r.int(1, 4),
        turned = 30 * hours + m / 2;
      return q(`Through how many degrees does the hour hand turn from ${h} o'clock to ${clock(h + hours, m)}?`, degrees(turned), [degrees(30 * hours), degrees(6 * (60 * hours + m)), degrees(30 * hours + m)], [`The hour hand turns 30 degrees an hour, that is half a degree a minute.`, `${30 * hours} + ${m / 2} = ${turned} degrees.`]);
    },
  ],
  [
    (r) => {
      const h = r.int(1, 4),
        t = (v: number) => mixed(v, 11) + " minutes past " + h;
      return q(`At what time between ${h} o'clock and ${h + 1} o'clock do the two hands point in exactly opposite directions?`, t(60 * h + 360), [t(60 * h), 30 + 5 * h + " minutes past " + h, t(60 * h + 180)], [`At ${h} o'clock the minute hand is ${30 * h} degrees behind. For opposite hands it must be 180 degrees ahead.`, `It gains 5 1/2 degrees a minute: (${30 * h} + 180) ÷ 5 1/2 = ${mixed(60 * h + 360, 11)} minutes.`]);
    },
    (r) => {
      const hours = r.pick([12, 24, 36, 48]),
        n = (hours / 12) * 11;
      return q(`How many times do the hands of a clock lie exactly over each other in ${hours} hours?`, String(n), [String(hours), String(n + 1), String(n * 2)], [`The minute hand gains one full turn on the hour hand 11 times in 12 hours.`, `In ${hours} hours: 11 × ${hours / 12} = ${n}.`]);
    },
  ],
  [
    (r) => {
      const h = r.int(1, 10),
        m = r.pick([5, 10, 15, 20, 25, 35, 40, 45, 50]),
        image = 720 - (h * 60 + m),
        ih = Math.floor(image / 60),
        im = image % 60;
      return q(`The real time is ${clock(h, m)}. What time does the clock seem to show in a mirror?`, clock(ih, im), [clock((ih % 12) + 1, im), clock(12 - h, m), clock(h, 60 - m)], [`Mirror time = 11 h 60 min − ${h} h ${m} min = ${ih} h ${im} min.`]);
    },
    (r) => {
      const h = r.int(2, 8),
        m = r.pick([5, 10, 15, 20, 25]),
        later = r.pick([30, 40, 45, 75]),
        real = 720 - (h * 60 + m) + later,
        t = (v: number) => clock(((Math.floor(v / 60) + 11) % 12) + 1, ((v % 60) + 60) % 60);
      return q(`A clock seen in a mirror appears to show ${clock(h, m)}. What will the real time be ${later} minutes later?`, t(real), [t(h * 60 + m + later), t(720 - (h * 60 + m) - later), t(real + 60)], [`Real time now = 11:60 − ${clock(h, m)} = ${t(720 - (h * 60 + m))}.`, `${later} minutes later it is ${t(real)}.`]);
    },
  ],
  [
    (r) => {
      const start = r.int(6, 9),
        hours = r.int(6, 11),
        g = r.int(2, 5),
        end = start + hours,
        at = (hh: number, mm: number) => {
          const total = (hh * 60 + mm + 1440) % 1440;
          return clock(((Math.floor(total / 60) + 11) % 12) + 1, total % 60) + (total < 720 ? " am" : " pm");
        };
      return q(`A clock is set right at ${at(start, 0)}. It loses ${g} minutes in every hour. What time will it show when the true time is ${at(end, 0)}?`, at(end, -g * hours), [at(end, g * hours), at(end, -g), at(end, -g * (hours - 1))], [`${hours} true hours pass, so it loses ${hours} × ${g} = ${hours * g} minutes.`, `It shows ${at(end, -g * hours)}.`]);
    },
    (r) => {
      const start = r.int(6, 9),
        hours = r.int(3, 8),
        g = r.pick([2, 3, 4, 5]),
        shown = start * 60 + hours * (60 + g),
        t = (v: number) => clock(((Math.floor(v / 60) + 11) % 12) + 1, v % 60);
      return q(`A clock that gains ${g} minutes in every true hour was set right at ${t(start * 60)}. It now shows ${t(shown)}. What is the true time?`, t((start + hours) * 60), [t(shown - g), t(shown - g * (hours + 1)), t((start + hours - 1) * 60)], [`In each true hour the clock moves ${60 + g} minutes.`, `It has moved ${shown - start * 60} minutes, which is ${shown - start * 60} ÷ ${60 + g} = ${hours} true hours.`, `True time = ${t((start + hours) * 60)}.`]);
    },
  ],
  [
    (r) => {
      const h = r.int(4, 8),
        t = (v: number) => mixed(v, 11) + " minutes past " + h;
      return q(`At what time between ${h} o'clock and ${h + 1} o'clock are the two hands at right angles for the second time?`, t(60 * h + 180), [t(60 * h - 180), t(60 * h), 5 * (h + 3) + " minutes past " + h], [`For the second right angle the minute hand must be 90 degrees ahead: it gains ${30 * h} + 90 degrees.`, `Time = ${30 * h + 90} ÷ 5 1/2 = ${mixed(60 * h + 180, 11)} minutes.`]);
    },
    (r) => {
      const h = r.int(7, 10),
        t = (v: number) => mixed(v, 11) + " minutes past " + h;
      return q(`At what time between ${h} o'clock and ${h + 1} o'clock do the two hands make one straight line, pointing opposite ways?`, t(60 * h - 360), [t(60 * h), 5 * (h - 6) + " minutes past " + h, t(60 * h - 180)], [`The minute hand starts ${30 * h} degrees behind and must be 180 degrees behind.`, `(${30 * h} − 180) ÷ 5 1/2 = ${mixed(60 * h - 360, 11)} minutes.`]);
    },
  ],
];

export const LOGIC = {
  series,
  coding,
  direction,
  "seating-row": seating(false),
  "seating-circle": seating(true),
  blood,
  syllogism,
  ranking,
  calendar,
  clocks,
};
