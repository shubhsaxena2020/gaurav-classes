// Two more ways of asking every type of time-and-work question: another unknown, another form of the data, or one
// step more. The order follows the makers in puzzles.ts. Every wrong option is what a named mistake gives.
import { gcd, mixed, pair, people, rupees, JOBS, type Draft, type Maker, type Rand } from "./puzzles";

const lcm = (a: number, b: number) => (a * b) / gcd(a, b);
const days = (n: number, d = 1) => mixed(n, d) + (n === d ? " day" : " days");
const hrs = (n: number, d = 1) => mixed(n, d) + " hours";
const mins = (n: number, d = 1) => mixed(n, d) + " minutes";
const frac = (n: number, d: number) => mixed(n, d);
export const q = (body: string, right: string, wrong: string[], steps: string[], head?: string[], rows?: (string | number)[][]): Draft => ({
  body,
  right,
  wrong,
  steps,
  ...(head ? { data: { type: "table" as const, head, rows: rows!.map((r) => r.map(String)) } } : {}),
});
const job = (r: Rand) => r.pick(JOBS);
/** a < b, their time together a whole number */
const sorted = (r: Rand) => pair(r).sort((x, y) => x - y);
const TRIPLES = [[12, 15, 20], [10, 12, 15], [15, 20, 30], [18, 24, 36], [20, 24, 30], [24, 30, 40]];
const ALTERNATE = [[12, 18], [10, 12], [8, 12], [9, 12], [12, 15], [18, 24], [8, 10], [10, 14], [15, 18]];

const together: Maker[][] = [
  [
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = sorted(r),
        d = b - a,
        [j] = job(r);
      return q(`${x} can ${j} in ${a} days. ${y} needs ${d} days more than ${x} for the same work. If both work together, in how many days is it done?`, days(a * b, a + b), [days(a * d, a + d), days(a + b, 2), days(a + b)], [
        `${y} alone needs ${a} + ${d} = ${b} days.`,
        `One day together = 1/${a} + 1/${b} = ${frac(a + b, a * b)}.`,
        `Days = ${mixed(a * b, a + b)}.`,
      ]);
    },
    (r) => {
      const [x, y, z] = people(r, 3),
        set = r.pick([[10, 15, 30], [12, 24, 36], [20, 30, 60], [15, 30, 45], [18, 36, 54], [12, 36, 60], [24, 48, 72]]),
        given = r.mix([x, y, z].map((name, i) => [name, set[i]] as [string, number])),
        [j] = job(r);
      const [a, b, c] = set;
      return q(`The table shows the days each person alone takes to ${j}. The two fastest of them work together. In how many days do they finish?`, days(a * b, a + b), [days(a * b * c, a * b + b * c + c * a), days(b * c, b + c), days(a + b, 2)], [
        `The two fastest are the two with the fewest days: ${a} and ${b}.`,
        `One day together = 1/${a} + 1/${b} = ${frac(a + b, a * b)}, so days = ${mixed(a * b, a + b)}.`,
      ], ["Worker", "Days alone"], given);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = sorted(r),
        t = (a * b) / (a + b),
        [j] = job(r);
      return q(`${x} and ${y} together can ${j} in ${t} days. ${x} alone takes ${a} days. How many days more than ${x} does ${y} take when working alone?`, days(b - a), [days(b), days(a - t), days(a + t)], [
        `${y}'s one day = 1/${t} − 1/${a} = 1/${b}, so ${y} needs ${b} days.`,
        `More than ${x}: ${b} − ${a} = ${b - a} days.`,
      ]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        t = (a * b) / (a + b),
        [j] = job(r);
      return q(`${x} and ${y} together can ${j} in ${t} days, and ${x} alone in ${a} days. In how many days can ${y} alone do half of the work?`, days(b, 2), [days(a, 2), days(t, 2), days(b)], [
        `${y}'s one day = 1/${t} − 1/${a} = 1/${b}.`,
        `The whole work takes ${y} ${b} days, so half takes ${mixed(b, 2)} days.`,
      ]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        [j, it] = job(r),
        t = (a * b) / (a + b);
      const k = r.int(2, Math.max(2, t - 1)),
        left = a * b - k * (a + b);
      if (left <= 0) return null;
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. They work together for some days, and then ${frac(left, a * b)} of ${it} is still left. For how many days have they worked?`, days(k), [days(left, a + b), days(k * (a + b), b), days(k * (a + b), a)], [
        `Part done = 1 − ${frac(left, a * b)} = ${frac(k * (a + b), a * b)}.`,
        `One day together = 1/${a} + 1/${b} = ${frac(a + b, a * b)}.`,
        `Days = ${frac(k * (a + b), a * b)} ÷ ${frac(a + b, a * b)} = ${k}.`,
      ]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        [j] = job(r),
        m = r.pick([5, 10, 20]),
        k = r.int(2, Math.max(2, (a * b) / (a + b) - 1)),
        W = a * b * m,
        got = k * (a + b) * m;
      if (got >= W) return null;
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. The whole job pays ${rupees(W)}. After they have worked together for ${k} days, how much of this money have they earned?`, rupees(got), [rupees(W - got), rupees((W * k) / a), rupees((W * k) / (a + b))], [
        `One day together = 1/${a} + 1/${b} = ${frac(a + b, a * b)}.`,
        `In ${k} days they do ${frac(k * (a + b), a * b)} of the job.`,
        `Money earned = ${rupees(W)} × ${frac(k * (a + b), a * b)} = ${rupees(got)}.`,
      ]);
    },
  ],
  [
    (r) => {
      const [x, y, z] = people(r, 3),
        [a, b, c] = r.pick(TRIPLES),
        [j] = job(r);
      const L = lcm(lcm(a, b), c),
        [s, t, u] = [L / a, L / b, L / c];
      return q(`${x} and ${y} can ${j} in ${a} days, ${y} and ${z} in ${b} days, and ${z} and ${x} in ${c} days. In how many days can ${x} alone do it?`, days(2 * L, s - t + u), [days(2 * L, s + t + u), days(L, s - t + u), days(a + c, 2)], [
        `All three in one day = (1/${a} + 1/${b} + 1/${c}) ÷ 2 = ${frac(s + t + u, 2 * L)}.`,
        `${x}'s one day = all three − (${y} and ${z}) = ${frac(s + t + u, 2 * L)} − 1/${b} = ${frac(s - t + u, 2 * L)}.`,
        `${x} needs ${mixed(2 * L, s - t + u)} days.`,
      ]);
    },
    (r) => {
      const [x, y, z] = people(r, 3),
        [a, b, c] = r.pick(TRIPLES),
        [j] = job(r);
      const L = lcm(lcm(a, b), c),
        sum = L / a + L / b + L / c,
        k = r.int(2, Math.max(2, Math.floor(L / sum) - 1));
      if (k * sum >= L) return null;
      return q(`The table shows the days each pair takes to ${j}. If all three work together for ${k} days, what part of the work is done?`, frac(k * sum, 2 * L), [frac(k * sum, L), frac(2 * L - k * sum, 2 * L), frac(k, a)], [
        `Adding the three pairs counts everyone twice: 1/${a} + 1/${b} + 1/${c} = ${frac(sum, L)}.`,
        `All three in one day = ${frac(sum, 2 * L)}.`,
        `In ${k} days: ${k} × ${frac(sum, 2 * L)} = ${frac(k * sum, 2 * L)}.`,
      ], ["Pair", "Days"], [[x + " and " + y, a], [y + " and " + z, b], [z + " and " + x, c]]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        [j] = job(r),
        m = r.pick([50, 100, 150, 200]),
        g = gcd(a, b);
      const W = ((a + b) / g) * m,
        s = (b / g) * m;
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. They do it together and share the payment by the work each did. ${x} gets ${rupees(s)}. What was the whole payment?`, rupees(W), [rupees((s * (a + b)) / a), rupees(2 * s), rupees((s * b) / a)], [
        `Work of ${x} : ${y} in a day = 1/${a} : 1/${b} = ${b / g} : ${a / g}.`,
        `${x}'s ${b / g} parts = ${rupees(s)}, so one part = ${rupees(m)}.`,
        `Whole payment = ${(a + b) / g} × ${rupees(m)} = ${rupees(W)}.`,
      ]);
    },
    (r) => {
      const names = people(r, 3),
        set = r.mix(r.pick([[6, 8, 12], [10, 15, 30], [12, 15, 20], [8, 12, 24]])),
        [j] = job(r),
        m = r.pick([100, 200, 250, 300]);
      const L = lcm(lcm(set[0], set[1]), set[2]),
        u = set.map((d) => L / d),
        sum = u[0] + u[1] + u[2],
        W = sum * m,
        i = r.int(0, 2);
      return q(`The table shows the days each person alone takes to ${j}. The three work together from start to finish and are paid ${rupees(W)}, shared by the work each did. How much does ${names[i]} get?`, rupees(u[i] * m), [rupees((W * set[i]) / (set[0] + set[1] + set[2])), rupees(W / 3), rupees(u[(i + 1) % 3] * m)], [
        `Take the work as ${L} units: the three do ${u.join(", ")} units a day.`,
        `So the money is shared in the ratio ${u.join(" : ")}, ${sum} parts of ${rupees(m)} each.`,
        `${names[i]} gets ${u[i]} × ${rupees(m)} = ${rupees(u[i] * m)}.`,
      ], ["Worker", "Days alone"], names.map((n, k) => [n, set[k]]));
    },
  ],
];

const leave: Maker[][] = [
  [
    (r) => {
      const [x] = people(r, 1),
        a = r.pick([12, 15, 18, 20, 24, 30]),
        k = r.int(3, a - 4),
        [j] = job(r);
      return q(`${x} can ${j} in ${a} days. ${x} works for some days, and then ${frac(a - k, a)} of the work is left. How many days has ${x} worked?`, days(k), [days(a - k), days(a), days((a - k) / gcd(a - k, a))], [
        `Part done = 1 − ${frac(a - k, a)} = ${frac(k, a)}.`,
        `Days worked = ${a} × ${frac(k, a)} = ${k}.`,
      ]);
    },
    (r) => {
      const [x] = people(r, 1),
        a = r.pick([12, 15, 18, 20, 24, 30]),
        k = r.int(3, a - 4),
        [j] = job(r);
      return q(`${x} can ${j} in ${a} days. ${x} has already worked for ${k} days. In how many more days will ${x} finish half of the work that is left?`, days(a - k, 2), [days(a - k), days(a, 2), days(k, 2)], [
        `Work left = ${frac(a - k, a)}, which alone needs ${a - k} days.`,
        `Half of it needs ${mixed(a - k, 2)} days.`,
      ]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        [j] = job(r);
      const list = Array.from({ length: Math.ceil((a * b) / (a + b)) }, (_, i) => i + 1).filter((k) => (k * (a + b)) % b === 0 && k * (a + b) < a * b);
      if (!list.length) return null;
      const k = r.pick(list),
        m = a - (k * (a + b)) / b;
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. Both start together. ${y} leaves after some days, and ${x} finishes the rest in ${days(m)}. After how many days did ${y} leave?`, days(k), [days(a - m), days(a * (b - m), a + b), days(a * b, a + b)], [
        `${x} works the whole time. In ${m} days alone ${x} does ${frac(m, a)}.`,
        `So together they did 1 − ${frac(m, a)} = ${frac(a - m, a)}.`,
        `At ${frac(a + b, a * b)} a day that takes ${k} days.`,
      ]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        [j] = job(r),
        k = r.int(2, 8),
        left = a * b - k * (a + b);
      if (left <= 0) return null;
      return q(`The table shows the days each person alone takes to ${j}. Both start together, and ${y} leaves after ${days(k)}. In how many days in all is the work finished?`, days(k * b + left, b), [days(left, b), days(a * b, a + b), days(k * a + left, a)], [
        `In ${k} days together they do ${frac(k * (a + b), a * b)}.`,
        `${x} does the remaining ${frac(left, a * b)} alone in ${mixed(left, b)} days.`,
        `In all: ${k} + ${mixed(left, b)} = ${mixed(k * b + left, b)} days.`,
      ], ["Worker", "Days alone"], [[x, a], [y, b]]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        [j] = job(r);
      const list = Array.from({ length: a - 1 }, (_, i) => i + 1).filter((k) => (a * (k + b)) % (a + b) === 0);
      if (!list.length) return null;
      const k = r.pick(list),
        T = (a * (k + b)) / (a + b);
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. ${x} starts alone and ${y} joins after some days. The work is finished in ${days(T)} from the start. After how many days did ${y} join?`, days(k), [days(a - T), days(T - k), days(T)], [
        `${x} works all ${T} days and does ${frac(T, a)}.`,
        `${y} does the rest, ${frac(a - T, a)}, which takes ${frac(a - T, a)} × ${b} = ${mixed((a - T) * b, a)} days.`,
        `So ${y} joined after ${T} − ${mixed((a - T) * b, a)} = ${k} days.`,
      ]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        [j] = job(r),
        k = r.int(2, 8);
      if (k >= a) return null;
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. ${x} works alone for ${days(k)} and then ${y} joins. For how many days does ${y} work?`, days((a - k) * b, a + b), [days(k * (a + b) + (a - k) * b, a + b), days(a - k), days(a * b, a + b)], [
        `${x} alone leaves ${frac(a - k, a)} of the work.`,
        `Together they do ${frac(a + b, a * b)} a day, so the rest takes ${mixed((a - k) * b, a + b)} days.`,
        `${y} works only in that stretch.`,
      ]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        [j] = job(r),
        d = r.int(2, 9),
        top = b * (a + d),
        t = top / (a + b);
      if (!Number.isInteger(t) || t <= d) return null;
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. They start together, ${x} leaves some days before the end, and the work is finished in ${days(t)}. How many days before the end did ${x} leave?`, days(d), [days(t * (a + b) - a * b, a), days(b - t), days(a - t)], [
        `${y} works all ${t} days and does ${frac(t, b)}.`,
        `${x} does the rest, ${frac(b - t, b)}, in ${mixed((b - t) * a, b)} days.`,
        `So ${x} left ${t} − ${mixed((b - t) * a, b)} = ${d} days before the end.`,
      ]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        [a, b] = pair(r),
        [j] = job(r),
        d = r.int(2, 9),
        t = (b * (a + d)) / (a + b);
      if (!Number.isInteger(t) || t <= d) return null;
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. They start together, but ${x} leaves ${days(d)} before the work is finished. For how many days does ${x} work?`, days(t - d), [days(t), days(a * b, a + b), days(a - d)], [
        `Let the work take t days: (t − ${d})/${a} + t/${b} = 1, so t = ${t}.`,
        `${x} works t − ${d} = ${t - d} days.`,
      ]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        [p, s] = r.pick(ALTERNATE),
        [a, b] = r.int(0, 1) ? [p, s] : [s, p],
        [j] = job(r),
        n = r.pick([3, 5, 7]),
        L = lcm(a, b),
        [ea, eb] = [L / a, L / b],
        h = (n - 1) / 2,
        done = (h + 1) * ea + h * eb;
      if (done >= L) return null;
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. They work on alternate days, ${x} starting. What part of the work is done at the end of day ${n}?`, frac(done, L), [frac(h * (ea + eb), L), frac(n * ea, L), frac(h * ea + (h + 1) * eb, L)], [
        `In ${n} days ${x} works ${h + 1} days and ${y} works ${h} days.`,
        `Part done = ${h + 1}/${a} + ${h}/${b} = ${frac(done, L)}.`,
      ]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        [p, s] = r.pick(ALTERNATE),
        [a, b] = r.int(0, 1) ? [p, s] : [s, p],
        [j] = job(r),
        L = lcm(a, b),
        [ea, eb] = [L / a, L / b],
        m = r.pick([50, 100, 200]);
      let left = L,
        mine = 0;
      for (let day = 0; left > 0; day++) {
        const did = Math.min(left, day % 2 ? eb : ea);
        left -= did;
        if (!(day % 2)) mine += did;
      }
      return q(`${x} can ${j} in ${a} days and ${y} in ${b} days. They work on alternate days, ${x} starting, until it is finished. The payment of ${rupees(L * m)} is shared by the work each did. What is ${x}'s share?`, rupees(mine * m), [rupees((L * m * b) / (a + b)), rupees((L * m) / 2), rupees((L - mine) * m)], [
        `Take the work as ${L} units: ${x} does ${ea} a day and ${y} does ${eb}.`,
        `Going day by day until ${L} units are done, ${x} does ${mine} units.`,
        `${x}'s share = ${mine} × ${rupees(m)} = ${rupees(mine * m)}.`,
      ]);
    },
  ],
];

const pipes: Maker[][] = [
  [
    (r) => {
      const [a, b] = pair(r),
        t = (a * b) / (a + b);
      return q(`Two pipes together fill an empty tank in ${t} minutes. One of them alone takes ${a} minutes. How many minutes does the other take alone?`, mins(b), [mins(a - t), mins(a + t), mins(a * t, a + t)], [
        `The other pipe's rate = 1/${t} − 1/${a} = 1/${b}.`,
        `So it takes ${b} minutes.`,
      ]);
    },
    (r) => {
      const [a, b] = r.pick([[12, 24], [24, 48], [30, 45], [36, 45], [18, 36], [40, 60]]);
      return q(`Pipe A fills half of a tank in ${a / 2} minutes and pipe B fills one third of it in ${b / 3} minutes. Both are opened together on the empty tank. In how many minutes is it full?`, mins(a * b, a + b), [mins((a / 2) * (b / 3), a / 2 + b / 3), mins(a / 2 + b / 3), mins(a + b, 2)], [
        `A fills the whole tank in ${a} minutes and B in ${b} minutes.`,
        `Together in a minute: 1/${a} + 1/${b} = ${frac(a + b, a * b)}.`,
        `Time = ${mixed(a * b, a + b)} minutes.`,
      ]);
    },
  ],
  [
    (r) => {
      const [a, b] = sorted(r),
        f = r.pick([2, 3, 4]);
      return q(`A pipe fills a tank in ${a} minutes and a drain empties the full tank in ${b} minutes. The tank is already 1/${f} full when both are opened. In how many more minutes is it full?`, mins((f - 1) * a * b, f * (b - a)), [mins(a * b, b - a), mins(a * b, f * (b - a)), mins((f - 1) * a, f)], [
        `Net part filled in a minute = 1/${a} − 1/${b} = ${frac(b - a, a * b)}.`,
        `Part still to fill = ${f - 1}/${f}.`,
        `Time = ${frac(f - 1, f)} ÷ ${frac(b - a, a * b)} = ${mixed((f - 1) * a * b, f * (b - a))} minutes.`,
      ]);
    },
    (r) => {
      const [a, b] = sorted(r);
      return q(`A drain empties a full tank in ${a} minutes and a pipe fills the empty tank in ${b} minutes. The tank is full and both are opened. In how many minutes is it empty?`, mins(a * b, b - a), [mins(a * b, a + b), mins(b - a), mins(a)], [
        `The drain is faster. Net part emptied in a minute = 1/${a} − 1/${b} = ${frac(b - a, a * b)}.`,
        `Time = ${mixed(a * b, b - a)} minutes.`,
      ]);
    },
  ],
  [
    (r) => {
      const [a, b] = sorted(r);
      return q(`A pipe fills a tank in ${a} hours, but a leak that alone would empty the full tank in ${b} hours is open all the time. How many hours longer than usual does filling take?`, hrs(a * a, b - a), [hrs(a * b, b - a), hrs(b - a), hrs(a * b, a + b)], [
        `Net part filled in an hour = 1/${a} − 1/${b} = ${frac(b - a, a * b)}.`,
        `Time with the leak = ${mixed(a * b, b - a)} hours.`,
        `Longer than usual = ${mixed(a * b, b - a)} − ${a} = ${mixed(a * a, b - a)} hours.`,
      ]);
    },
    (r) => {
      const [a, b] = sorted(r),
        t = (a * b) / (b - a);
      if (!Number.isInteger(t)) return null;
      return q(`Because of a leak, a pipe takes ${t} hours to fill a tank instead of ${a} hours. The tank is now full and the pipe is closed. In how many hours does the leak empty half of it?`, hrs(b, 2), [hrs(b), hrs(t - a, 2), hrs(t, 2)], [
        `Leak's rate = 1/${a} − 1/${t} = 1/${b}.`,
        `It empties the whole tank in ${b} hours, so half in ${mixed(b, 2)} hours.`,
      ]);
    },
  ],
  [
    (r) => {
      const [a, b] = pair(r);
      const list = Array.from({ length: Math.ceil((a * b) / (a + b)) }, (_, i) => i + 1).filter((k) => (k * a) % b === 0 && k * (a + b) < a * b);
      if (!list.length) return null;
      const k = r.pick(list),
        T = a - (k * a) / b;
      return q(`Pipes A and B can fill a tank in ${a} minutes and ${b} minutes. Both are opened together, and B is closed after some minutes. The tank is full in ${T} minutes in all. After how many minutes was B closed?`, mins(k), [mins(a - T), mins(a * b, a + b), mins(T - (a - T))], [
        `A is open all ${T} minutes and fills ${frac(T, a)}.`,
        `B fills the rest, ${frac(a - T, a)}, which takes it ${frac(a - T, a)} × ${b} = ${k} minutes.`,
      ]);
    },
    (r) => {
      const [a, b] = pair(r),
        k = r.int(2, 8),
        left = a * b - k * (a + b);
      if (left <= 0) return null;
      return q(`Pipes A and B can fill a tank in ${a} minutes and ${b} minutes. Both are opened together and B is closed after ${k} minutes. For how many more minutes must A run alone?`, mins(left, b), [mins(k * b + left, b), mins(left, a), mins(a - k)], [
        `In ${k} minutes both fill ${frac(k * (a + b), a * b)}.`,
        `A fills the remaining ${frac(left, a * b)} in ${mixed(left, b)} minutes.`,
      ]);
    },
  ],
  [
    (r) => {
      const [a, b] = pair(r),
        c = r.pick([2, 3, 4]) * Math.max(a, b),
        num = a * b * c,
        den = b * c + a * c - a * b,
        g = gcd(num, den),
        [n, d] = [num / g, den / g];
      return q(`Two pipes fill a cistern in ${a} hours and ${b} hours. With a third, emptying pipe also open, the empty cistern fills in ${mixed(n, d)} hours. In how many hours can the third pipe alone empty the full cistern?`, hrs(c), [hrs(a * b * n, b * n + a * n + a * b * d), hrs(a * b, a + b), hrs(n * (a + b) - a * b * d, d * (a + b)), hrs(a + b)], [
        `All three give ${mixed(d, n)} of the cistern an hour.`,
        `Emptying rate = 1/${a} + 1/${b} − ${mixed(d, n)} = 1/${c}.`,
        `So it takes ${c} hours.`,
      ]);
    },
    (r) => {
      const [a, b] = pair(r),
        c = r.pick([2, 3, 4]) * Math.max(a, b),
        k = r.int(2, Math.max(2, (a * b) / (a + b) - 1)),
        left = a * b - k * (a + b),
        den = b * c + a * c - a * b;
      if (left <= 0) return null;
      return q(`Two pipes fill a cistern in ${a} hours and ${b} hours, and a third empties it in ${c} hours. The two filling pipes are opened, and after ${k} hours the third is opened too. In how many hours in all is the empty cistern full?`, hrs(k * den + left * c, den), [hrs(a * b * c, den), hrs(left * c, den), hrs(a * b, a + b)], [
        `In ${k} hours the two pipes fill ${frac(k * (a + b), a * b)}; left = ${frac(left, a * b)}.`,
        `Net rate of all three = ${frac(den, a * b * c)} an hour.`,
        `Time for the rest = ${mixed(left * c, den)} hours; in all ${mixed(k * den + left * c, den)} hours.`,
      ]);
    },
  ],
];

const count = (r: Rand, list: number[]) => (list.length ? r.pick(list) : 0);
const workDays: Maker[][] = [
  [
    (r) => {
      const m = r.pick([6, 8, 9, 10, 12, 15]),
        d = r.pick([12, 15, 18, 20, 24]),
        D = count(r, [6, 8, 9, 10, 12, 15, 30].filter((x) => x !== d && (m * d) % x === 0));
      if (!D) return null;
      const n = (m * d) / D;
      return q(`${m} workers can finish a job in ${d} days. Working at the same rate, how many workers are needed to finish it in ${D} days?`, n + " workers", [mixed(m * D, d) + " workers", Math.abs(m + d - D) + " workers", m + " workers"], [
        `Work = ${m} × ${d} = ${m * d} worker-days.`,
        `Workers for ${D} days = ${m * d} ÷ ${D} = ${n}.`,
      ]);
    },
    (r) => {
      const m = r.pick([12, 18, 20, 24, 30, 36]),
        d = r.pick([15, 18, 20, 24, 30]),
        e = count(r, [3, 4, 5, 6, 8, 9, 10, 12].filter((x) => x < d && (m * d) % (d - x) === 0));
      if (!e) return null;
      const n = (m * d) / (d - e);
      return q(`${m} workers can finish a job in ${d} days. It must now be finished ${e} days earlier. How many more workers are needed?`, n - m + " workers", [n + " workers", mixed(m * e, d) + " workers", e + " workers"], [
        `Work = ${m} × ${d} = ${m * d} worker-days.`,
        `Workers needed for ${d - e} days = ${m * d} ÷ ${d - e} = ${n}.`,
        `More workers = ${n} − ${m} = ${n - m}.`,
      ]);
    },
  ],
  [
    (r) => {
      const m = r.pick([8, 10, 12, 15, 18]),
        d = r.pick([10, 12, 15, 18, 20]),
        h = r.pick([6, 7, 8]),
        n = r.pick([6, 9, 12, 16, 20, 24]),
        D = r.pick([8, 9, 10, 12, 15, 18]),
        k = (m * d * h) / (n * D);
      if (!Number.isInteger(k) || k < 4 || k > 12 || k === h) return null;
      return q(`${m} workers working ${h} hours a day finish a job in ${d} days. How many hours a day must ${n} workers work to finish it in ${D} days?`, k + " hours", [mixed(n * D * h, m * d) + " hours", mixed(m * h, n) + " hours", h + " hours"], [
        `Work = ${m} × ${d} × ${h} = ${m * d * h} worker-hours.`,
        `Hours a day = ${m * d * h} ÷ (${n} × ${D}) = ${k}.`,
      ]);
    },
    (r) => {
      const m = r.pick([8, 10, 12, 15]),
        d = r.pick([10, 12, 18, 20]),
        h = r.pick([6, 8, 9]),
        n = r.pick([6, 9, 16, 18, 20]),
        k = count(r, [5, 6, 9, 10].filter((x) => x !== h && (m * d * h) % (n * x) === 0));
      if (!k) return null;
      const D = (m * d * h) / (n * k);
      return q(`Two teams do jobs of the same size. Use the table to find the days Team B needs.`, D + " days", [mixed(m * d * k, n * h) + " days", mixed(m * d, n) + " days", mixed(n * d * k, m * h) + " days"], [
        `Work = ${m} × ${h} × ${d} = ${m * d * h} worker-hours.`,
        `Team B gives ${n} × ${k} = ${n * k} worker-hours a day.`,
        `Days = ${m * d * h} ÷ ${n * k} = ${D}.`,
      ], ["Team", "Workers", "Hours a day", "Days"], [["A", m, h, d], ["B", n, k, "?"]]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        p = r.pick([20, 25, 50, 60]),
        b = count(r, [24, 30, 36, 40, 48, 60, 75].filter((v) => (v * 100) % (100 + p) === 0)),
        [j] = job(r),
        a = (b * 100) / (100 + p);
      if (!b) return null;
      return q(`${x} can ${j} in ${a} days and ${y} takes ${b} days for the same work. By what percent is ${x} more efficient than ${y}?`, p + "%", [mixed((b - a) * 100, b) + "%", b - a + "%", mixed(a * 100, b) + "%"], [
        `Efficiency is the other way round from days: ${x} : ${y} = ${b} : ${a}.`,
        `${x} is (${b} − ${a}) × 100/${a} = ${p}% more efficient.`,
      ]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        p = r.pick([20, 25, 50, 100]),
        b = r.pick([18, 22, 27, 33, 36, 44, 45]),
        [j] = job(r);
      return q(`${y} can ${j} in ${b} days. ${x} is ${p}% more efficient than ${y}. In how many days can they finish it working together?`, days(b * 100, 200 + p), [days(b * 100 * (200 + p), 200 * (100 + p)), days(b * 100, 100 + p), days(b, 2)], [
        `If ${y} does 100 units a day, ${x} does ${100 + p} units.`,
        `Work = ${b} × 100 = ${b * 100} units; together ${200 + p} units a day.`,
        `Days = ${mixed(b * 100, 200 + p)}.`,
      ]);
    },
  ],
  [
    (r) => {
      const [x, y] = people(r, 2),
        k = r.pick([2, 3, 4]),
        n = (k - 1) * r.pick([4, 5, 6, 8, 10, 12]),
        [j] = job(r),
        Y = (n * k) / (k - 1);
      return q(`${x} works ${k} times as fast as ${y} and so takes ${n} days less than ${y} to ${j}. How many days does ${y} take alone?`, days(Y), [days(Y - n), days(n * k), days(n + k)], [
        `Days are in the ratio 1 : ${k} for ${x} : ${y}.`,
        `The difference, ${k - 1} parts, is ${n} days, so one part is ${n / (k - 1)} days.`,
        `${y} takes ${k} parts = ${Y} days.`,
      ]);
    },
    (r) => {
      const [x, y] = people(r, 2),
        k = r.pick([2, 3, 4]),
        t = (k + 1) * r.pick([4, 6, 8, 9, 12]),
        [j] = job(r);
      return q(`${y} alone can ${j} in ${t} days. ${x} works ${k} times as fast as ${y}. In how many days can they finish it together?`, days(t, k + 1), [days(t, k), days(t, 2), days(t * (k + 1), 2 * k)], [
        `If ${y} does 1 unit a day, the work is ${t} units and ${x} does ${k} a day.`,
        `Together ${k + 1} units a day, so ${t} ÷ ${k + 1} = ${t / (k + 1)} days.`,
      ]);
    },
  ],
  [
    (r) => {
      const m = r.pick([20, 24, 30, 36, 40]),
        d = r.pick([20, 24, 30]),
        k = r.int(5, 10),
        more = r.pick([4, 6, 8, 10, 12, 20]),
        left = m * (d - k),
        e = left / (m + more);
      if (!Number.isInteger(e)) return null;
      return q(`${m} workers can finish a road in ${d} days. After ${k} days some more workers join them, and the road is finished in ${e} more days. How many workers joined?`, more + " workers", [m + more + " workers", mixed(m * d - m * e, e) + " workers", Math.abs(d - k - e) + " workers"], [
        `Work left = ${m} × (${d} − ${k}) = ${left} worker-days.`,
        `Team needed = ${left} ÷ ${e} = ${m + more}.`,
        `Joined = ${m + more} − ${m} = ${more}.`,
      ]);
    },
    (r) => {
      const m = r.pick([20, 24, 30, 36, 40]),
        d = r.pick([20, 24, 30]),
        k = r.int(5, 10),
        more = r.pick([6, 8, 10, 12, 20]),
        left = m * (d - k),
        e = left / (m + more);
      if (!Number.isInteger(e)) return null;
      return q(`${m} workers can finish a road in ${d} days. After ${k} days, ${more} more workers join. In how many days from the start is the road finished?`, k + e + " days", [e + " days", mixed(m * d, m + more) + " days", d + " days"], [
        `Work left = ${m} × (${d} − ${k}) = ${left} worker-days.`,
        `The team of ${m + more} needs ${e} more days.`,
        `From the start: ${k} + ${e} = ${k + e} days.`,
      ]);
    },
  ],
];

export const WORK = { "work-together": together, "work-leave": leave, "work-pipes": pipes, "work-days": workDays };
