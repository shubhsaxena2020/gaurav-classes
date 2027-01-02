import { z } from "zod";
import type { Ink } from "./ink";
import { drawLines, textHeight, typeset, wrap } from "./math";

const label = z.coerce.string().trim().min(1).max(28);
const num = z.coerce.number().finite();
const name = z.string().trim().min(1).max(14);
const amount = z.object({ label, value: num.positive() });
export const figureSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bar"), bars: z.array(amount).min(2).max(7) }),
  z.object({ type: z.literal("pie"), slices: z.array(amount).min(2).max(6) }),
  z.object({
    type: z.literal("parts"),
    rows: z
      .array(z.object({ label, filled: num.int().min(0), total: num.int().min(2).max(20) }))
      .min(1)
      .max(4),
  }),
  z.object({
    type: z.literal("numberline"),
    from: num,
    to: num,
    marks: z
      .array(z.object({ at: num, label }))
      .min(2)
      .max(7),
  }),
  z.object({
    type: z.literal("table"),
    head: z.array(label).min(2).max(5),
    rows: z.array(z.array(label).min(2).max(5)).min(1).max(8),
  }),
  z.object({
    type: z.literal("ladder"),
    start: num.positive(),
    money: z.boolean().default(false),
    changes: z.array(num.min(-90).max(300)).min(1).max(4),
  }),
  z.object({
    type: z.literal("letters"),
    word: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2,8}$/),
    shift: num.int().min(-12).max(12),
  }),
  z.object({ type: z.literal("alphabet") }),
  z.object({ type: z.literal("circle"), people: z.array(name).min(3).max(8) }),
  z.object({ type: z.literal("row"), people: z.array(name).min(3).max(8), ends: z.array(name).length(2).optional() }),
  // Drawn only by the program (puzzles.ts): syllogism loops and a walked path.
  z.object({ type: z.literal("sets"), names: z.array(name).min(2).max(4), cols: z.array(num.int().min(1).max(15)).min(1).max(6), caption: z.string().max(60) }),
  z.object({
    type: z.literal("path"),
    walks: z.array(z.array(z.array(num).length(2)).min(2).max(8)).min(1).max(2),
    legs: z.boolean(),
    caption: z.string().max(60),
  }),
  z.object({
    type: z.literal("family"),
    people: z
      .array(
        z.object({
          name,
          generation: num.int().min(0).max(3),
          spouse: name.nullish(),
          parent: name.nullish(),
        }),
      )
      .min(2)
      .max(8),
  }),
  z.object({
    type: z.literal("shape"),
    shape: z.enum(["rectangle", "square", "triangle", "circle"]),
    sides: z.array(label).min(1).max(3),
  }),
  z.object({ type: z.literal("flow"), steps: z.array(label).min(2).max(5) }),
]);
export type Figure = z.infer<typeof figureSchema>;

/** What the writer is told it may ask for. */
export const figureGuide =
  'A figure is one JSON object of these kinds: {"type":"bar","bars":[{"label":"Mon","value":40}]} | {"type":"pie","slices":[{"label":"Rent","value":30}]} | {"type":"parts","rows":[{"label":"25%","filled":1,"total":4}]} (shaded fraction bars) | {"type":"numberline","from":0,"to":100,"marks":[{"at":20,"label":"20%"}]} | {"type":"table","head":["Fraction","Percent"],"rows":[["1/4","25%"]]} | {"type":"ladder","start":800,"money":true,"changes":[-25,-10]} (successive percentage changes, the program computes each step) | {"type":"letters","word":"CAT","shift":1} (letter coding, program computes the code) | {"type":"alphabet"} (A to Z with positions) | {"type":"circle","people":["Asha","Ravi","Meena","Kabir"]} (clockwise seats) | {"type":"row","people":[...]} (left to right) | {"type":"family","people":[{"name":"Mohan","generation":0,"spouse":"Sita"},{"name":"Sita","generation":0},{"name":"Ravi","generation":1,"parent":"Mohan"}]} | {"type":"shape","shape":"rectangle","sides":["12 m","8 m"]} | {"type":"flow","steps":["Cost price","Add profit","Selling price"]}.';

const numbers = (s: string) =>
  new Set(
    (s.replace(/(?<=\d),(?=\d)/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n))),
  );
const round = (n: number) => Math.round(n * 100) / 100;
export const ladderValues = (x: Extract<Figure, { type: "ladder" }>) =>
  x.changes.reduce((all, c) => [...all, round(all.at(-1)! * (1 + c / 100))], [x.start]);
export const coded = (x: Extract<Figure, { type: "letters" }>) =>
  [...x.word.toUpperCase()].map((c) => String.fromCharCode(((c.charCodeAt(0) - 65 + x.shift + 26) % 26) + 65)).join("");

/** A figure may only show what its text says. Values the program computes itself need no check. */
export function grounded(figure: Figure, text: string): boolean {
  const known = numbers(text),
    has = (...values: (string | number)[]) =>
      values.every((v) => [...numbers(String(v))].every((n) => known.has(n))),
    named = (people: string[]) => people.every((p) => text.toLowerCase().includes(p.toLowerCase()));
  switch (figure.type) {
    case "bar":
      return has(...figure.bars.map((b) => b.value));
    case "pie":
      return has(...figure.slices.map((b) => b.value));
    case "parts":
      return figure.rows.every((r) => {
        const percent = round((r.filled / r.total) * 100);
        return r.filled <= r.total && (has(r.filled, r.total) || has(percent));
      });
    case "numberline":
      return figure.to > figure.from && figure.marks.every((m) => m.at >= figure.from && m.at <= figure.to && has(m.at));
    case "table":
      return figure.rows.every((row) => {
        if (row.length !== figure.head.length) return false;
        // A fraction beside its percentage is checked by arithmetic; anything else must be in the text.
        const fr = row.join(" ").match(/(\d+)\/(\d+)/),
          pc = row.join(" ").match(/(\d+(?:\.\d+)?)\s?%/);
        if (fr && pc) return Math.abs((Number(fr[1]) / Number(fr[2])) * 100 - Number(pc[1])) < 0.51;
        return has(...row);
      });
    case "ladder":
      return has(figure.start, ...figure.changes.map(Math.abs));
    case "letters":
      return text.toUpperCase().includes(figure.word.toUpperCase());
    case "circle":
    case "row":
      return named(figure.people);
    case "family":
      return (
        named(figure.people.map((p) => p.name)) &&
        figure.people.every((p) => [p.spouse, p.parent].every((o) => !o || figure.people.some((x) => x.name === o)))
      );
    case "shape":
      return has(...figure.sides);
    case "sets":
    case "path":
      return false;
    default:
      return true;
  }
}

export type Colours = { ink: string; accent: string; tint: string; soft: string };
const rupees = (n: number) => n.toLocaleString("en-IN");

/** Draws the figure inside width w at (x, y); returns its height. With paint false it only measures. */
export function drawFigure(ink: Ink, figure: Figure, x: number, y: number, w: number, c: Colours, paint = true): number {
  const pt = 9;
  const centre = (s: string, cx: number, top: number, p = pt, color = c.ink, bold = false) => {
    if (paint) ink.text(typeset(s), cx - ink.width(typeset(s), p, bold) / 2, top, p, color, bold);
  };
  const shade = [c.ink, c.accent, c.soft, "#8A97A5", "#C9D2DA", "#5B6B7C"];
  switch (figure.type) {
    case "bar": {
      const h = 132,
        max = Math.max(...figure.bars.map((b) => b.value)),
        slot = (w - 10) / figure.bars.length;
      if (paint) {
        ink.line(x + 4, y + 108, x + w - 4, y + 108, c.ink, 1);
        figure.bars.forEach((b, i) => {
          const bh = (b.value / max) * 88,
            bx = x + 5 + i * slot + slot * 0.2;
          ink.rect(bx, y + 108 - bh, slot * 0.6, bh, { fill: i % 2 ? c.accent : c.ink });
          centre(rupees(b.value), bx + slot * 0.3, y + 108 - bh - 14, pt, c.ink, true);
          centre(b.label, bx + slot * 0.3, y + 112);
        });
      }
      return h;
    }
    case "pie": {
      const r = 54,
        h = r * 2 + 8,
        total = figure.slices.reduce((a, s) => a + s.value, 0);
      if (paint) {
        const cx = x + Math.max(r + 4, w * 0.28),
          cy = y + r + 4;
        let from = -Math.PI / 2;
        figure.slices.forEach((s, i) => {
          const to = from + (s.value / total) * Math.PI * 2,
            at = (a: number) => `${(cx + r * Math.cos(a)).toFixed(2)} ${(cy + r * Math.sin(a)).toFixed(2)}`;
          ink.path(`M${cx} ${cy} L${at(from)} A${r} ${r} 0 ${to - from > Math.PI ? 1 : 0} 1 ${at(to)} Z`, {
            fill: shade[i],
            stroke: "#FFFFFF",
          });
          ink.rect(cx + r + 18, y + 12 + i * 17, 9, 9, { fill: shade[i] });
          ink.text(typeset(s.label + ": " + s.value), cx + r + 32, y + 9 + i * 17, pt, c.ink);
          from = to;
        });
      }
      return h;
    }
    case "parts": {
      const h = figure.rows.length * 34;
      if (paint)
        figure.rows.forEach((row, i) => {
          const top = y + i * 34,
            left = x + 62,
            cell = (w - 66) / row.total;
          ink.text(typeset(row.label), x + 2, top + 6, 10, c.ink, true);
          for (let j = 0; j < row.total; j++)
            ink.rect(left + j * cell, top + 4, cell, 20, {
              fill: j < row.filled ? c.accent : "#FFFFFF",
              stroke: c.ink,
              width: 0.8,
            });
        });
      return h;
    }
    case "numberline": {
      if (paint) {
        const at = (v: number) => x + 16 + ((v - figure.from) / (figure.to - figure.from)) * (w - 32);
        ink.arrow(x + 6, y + 24, x + w - 4, y + 24, c.ink, 1.2, 6);
        figure.marks.forEach((m) => {
          ink.circle(at(m.at), y + 24, 3.5, { fill: c.accent, stroke: c.ink });
          centre(String(m.at), at(m.at), y + 30);
          centre(m.label, at(m.at), y + 3, pt, c.ink, true);
        });
      }
      return 48;
    }
    case "table": {
      const cw = w / figure.head.length;
      let top = y;
      for (const [i, row] of [figure.head, ...figure.rows].entries()) {
        const cells = row.map((s) => wrap(ink, s, cw - 10, pt + 0.5, !i)),
          h = Math.max(...cells.map((l) => textHeight(l, pt + 0.5))) + 6;
        if (paint) {
          ink.rect(x, top, w, h, { fill: i ? (i % 2 ? "#FFFFFF" : c.tint) : c.ink, stroke: c.ink, width: 0.6 });
          cells.forEach((lines, j) =>
            drawLines(ink, lines, x + j * cw + 5, top + 3, pt + 0.5, i ? c.ink : "#FFFFFF", !i, "center", cw - 10),
          );
        }
        top += h;
      }
      return top - y;
    }
    case "ladder": {
      const values = ladderValues(figure),
        n = values.length,
        slot = w / n,
        bw = Math.min(70, slot - 26);
      if (paint) {
        const max = Math.max(...values);
        values.forEach((v, i) => {
          const h = 24 + (v / max) * 60,
            bx = x + i * slot + (slot - bw) / 2;
          ink.rect(bx, y + 100 - h, bw, h, { fill: i === n - 1 ? c.accent : c.tint, stroke: c.ink, width: 0.8 });
          centre((figure.money ? "₹" : "") + rupees(v), bx + bw / 2, y + 100 - h / 2 - 7, 10, c.ink, true);
          centre(i === 0 ? "Start" : "Step " + i, bx + bw / 2, y + 104);
          if (i < n - 1) {
            const change = figure.changes[i];
            ink.arrow(bx + bw + 3, y + 88, bx + slot - 3, y + 88, c.ink, 1.1, 5);
            centre((change < 0 ? "−" : "+") + Math.abs(change) + "%", bx + bw / 2 + slot / 2, y + 6, 10, c.ink, true);
          }
        });
      }
      return 122;
    }
    case "letters": {
      const word = figure.word.toUpperCase(),
        out = coded(figure),
        cell = Math.min(30, (w - 60) / word.length);
      if (paint) {
        const left = x + (w - cell * word.length) / 2;
        [...word].forEach((ch, i) => {
          const bx = left + i * cell;
          ink.rect(bx + 2, y + 2, cell - 4, 22, { fill: c.tint, stroke: c.ink, width: 0.8 });
          centre(ch, bx + cell / 2, y + 5, 12, c.ink, true);
          ink.arrow(bx + cell / 2, y + 27, bx + cell / 2, y + 44, c.ink, 1, 4);
          ink.rect(bx + 2, y + 48, cell - 4, 22, { fill: c.accent, stroke: c.ink, width: 0.8 });
          centre(out[i], bx + cell / 2, y + 51, 12, c.ink, true);
        });
        centre((figure.shift > 0 ? "+" : "−") + Math.abs(figure.shift), left - 20, y + 28, 11, c.ink, true);
      }
      return 74;
    }
    case "alphabet": {
      const cell = w / 13;
      if (paint)
        for (let i = 0; i < 26; i++) {
          const bx = x + (i % 13) * cell,
            by = y + Math.floor(i / 13) * 36;
          ink.rect(bx, by, cell, 32, { fill: i % 2 ? "#FFFFFF" : c.tint, stroke: c.ink, width: 0.5 });
          centre(String.fromCharCode(65 + i), bx + cell / 2, by + 2, 11, c.ink, true);
          centre(String(i + 1), bx + cell / 2, by + 17, 8);
        }
      return 72;
    }
    case "circle": {
      const R = 52,
        n = figure.people.length;
      if (paint) {
        const cx = x + w / 2,
          cy = y + R + 22;
        ink.circle(cx, cy, R - 16, { fill: c.tint, stroke: c.ink, width: 1 });
        centre("Table", cx, cy - 8, 9);
        figure.people.forEach((p, i) => {
          const a = -Math.PI / 2 + (i / n) * Math.PI * 2,
            px = cx + R * Math.cos(a),
            py = cy + R * Math.sin(a);
          ink.circle(px, py, 7, { fill: c.accent, stroke: c.ink });
          centre(p, cx + (R + 28) * Math.cos(a), cy + (R + 17) * Math.sin(a) - 8, 10, c.ink, true);
        });
      }
      return R * 2 + 48;
    }
    case "row": {
      const slot = w / figure.people.length;
      if (paint) {
        figure.people.forEach((p, i) => {
          ink.circle(x + i * slot + slot / 2, y + 14, 10, { fill: c.accent, stroke: c.ink });
          centre(p, x + i * slot + slot / 2, y + 28, 10, c.ink, true);
        });
        const [from, to] = figure.ends ?? ["Left", "Right"],
          wide = ink.width(to, 8);
        ink.text(from, x, y + 44, 8, c.ink);
        ink.arrow(x + ink.width(from, 8) + 5, y + 50, x + w - wide - 6, y + 50, c.ink, 0.8, 5);
        ink.text(to, x + w - wide, y + 44, 8, c.ink);
      }
      return 60;
    }
    case "sets": {
      // The things stand in one line; each group is one loop round the things that belong to it.
      const n = figure.cols.length,
        step = Math.min(64, w / n),
        left = x + (w - step * n) / 2,
        inset = 11;
      const spans = figure.names
        .map((name, g) => {
          const at = figure.cols.flatMap((v, i) => ((v >> g) & 1 ? [i] : []));
          return { name, from: at[0], to: at.at(-1)! };
        })
        .sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from);
      const tall = 30 + (spans.length - 1) * inset * 2,
        h = tall + 16;
      if (paint) {
        spans.forEach((s, k) => {
          const bx = left + s.from * step + 2 + k * 2.5,
            bw = (s.to - s.from + 1) * step - 4 - k * 5;
          ink.rect(bx, y + k * inset, bw, tall - k * inset * 2, { stroke: k % 2 ? c.accent : c.ink, width: 1.4 }, 9);
          ink.text(s.name, bx + 5, y + k * inset - 0.5, 8, c.ink, true);
        });
        figure.cols.forEach((_, i) => ink.circle(left + i * step + step / 2, y + tall / 2, 3, { fill: c.ink }));
        centre(figure.caption + " (each dot is one thing)", x + w / 2, y + tall + 2, 7.5);
      }
      return h;
    }
    case "path": {
      const points = figure.walks.flat(),
        xs = points.map((p) => p[0]),
        ys = points.map((p) => p[1]),
        spanX = Math.max(...xs) - Math.min(...xs) || 1,
        spanY = Math.max(...ys) - Math.min(...ys) || 1,
        high = 104,
        k = Math.min((w - 90) / spanX, high / spanY);
      const px = (p: number[]) => x + (w - spanX * k) / 2 + (p[0] - Math.min(...xs)) * k,
        py = (p: number[]) => y + 22 + (high - spanY * k) / 2 + (Math.max(...ys) - p[1]) * k;
      if (paint) {
        // North is always the top of the page.
        ink.arrow(x + 10, y + 34, x + 10, y + 12, c.ink, 1.1, 5);
        ink.text("N", x + 7, y, 9, c.ink, true);
        const numbered: { x: number; y: number; w: number }[] = [];
        figure.walks.forEach((walk, w2) => {
          const colour = w2 ? c.accent : c.ink;
          walk.slice(1).forEach((p, i) => {
            const q = walk[i];
            ink.arrow(px(q), py(q), px(p), py(p), colour, 1.5, 6);
            const length = Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]);
            if (!figure.legs || !length) return;
            const upright = p[0] === q[0];
            const n = { x: (px(p) + px(q)) / 2 + (upright ? 4 : -5), y: (py(p) + py(q)) / 2 - (upright ? 6 : 13), w: ink.width(String(length), 8) };
            numbered.push(n);
            ink.text(String(length), n.x, n.y, 8, colour);
          });
        });
        const start = figure.walks[0][0];
        ink.circle(px(start), py(start), 3.5, { fill: c.accent, stroke: c.ink });
        const ends = figure.walks.map((walk) => walk.at(-1)!);
        const [from, to] = ends.length > 1 ? ends : [start, ends[0]];
        ink.line(px(from), py(from), px(to), py(to), c.ink, 0.8, 2.5);
        // Start goes where no line and no length is: left of the dot, higher on the left, or on the right.
        const wide = ink.width("Start", 8, true),
          lines = [[from, to], ...figure.walks.flatMap((walk) => walk.slice(1).map((p, i) => [walk[i], p]))];
        const free = ([lx, ly]: number[]) =>
          !numbered.some((n) => n.x < lx + wide + 6 && n.x + n.w > lx - 6 && Math.abs(n.y - ly) < 8) &&
          !lines.some(([p, q]) =>
            Array.from({ length: 101 }, (_, i) => i / 100).some((t) => {
              const sx = px(p) + (px(q) - px(p)) * t,
                sy = py(p) + (py(q) - py(p)) * t;
              // The dot itself is where every line from the start begins.
              return Math.hypot(sx - px(start), sy - py(start)) > 5 && sx > lx && sx < lx + wide && sy > ly + 1 && sy < ly + 10;
            }),
          );
        const places = [
          [px(start) - wide - 5, py(start) - 2],
          [px(start) - wide - 5, py(start) - 13],
          [px(start) + 6, py(start) - 11],
        ];
        const [sx, sy] = places.find(free) ?? places[0];
        ink.text("Start", sx, sy, 8, c.ink, true);
        ends.forEach((e, i) => {
          ink.circle(px(e), py(e), 3, { fill: c.ink });
          // On the far side of the last leg, so the word never sits on the path.
          const west = e[0] < figure.walks[i].at(-2)![0];
          ink.text("End", west ? px(e) - ink.width("End", 8, true) - 5 : px(e) + 5, py(e) - 5, 8, c.ink, true);
        });
        centre(figure.caption, x + w / 2, y + high + 30, 7.5);
      }
      return high + 42;
    }
    case "family": {
      const rows = [0, 1, 2, 3].map((g) => figure.people.filter((p) => p.generation === g)).filter((r) => r.length);
      // Put spouses side by side.
      for (const row of rows)
        row.sort((a, b) => {
          const key = (p: (typeof row)[number]) => [p.name, p.spouse ?? ""].sort().reverse().join();
          return key(a).localeCompare(key(b));
        });
      const at = new Map<string, { x: number; y: number }>();
      rows.forEach((row, g) =>
        row.forEach((p, i) => at.set(p.name, { x: x + ((i + 0.5) * w) / row.length, y: y + g * 52 + 13 })),
      );
      if (paint) {
        for (const p of figure.people) {
          const me = at.get(p.name)!;
          const spouse = p.spouse && at.get(p.spouse);
          if (spouse) {
            ink.line(me.x, me.y - 2, spouse.x, spouse.y - 2, c.ink, 0.9);
            ink.line(me.x, me.y + 2, spouse.x, spouse.y + 2, c.ink, 0.9);
          }
          const parent = p.parent ? at.get(p.parent) : undefined;
          if (parent) {
            const mid = me.y - 26;
            ink.path(`M${parent.x} ${parent.y + 12} L${parent.x} ${mid} L${me.x} ${mid} L${me.x} ${me.y - 12}`, {
              stroke: c.ink,
              width: 0.9,
            });
          }
        }
        for (const p of figure.people) {
          const me = at.get(p.name)!,
            bw = Math.max(44, ink.width(p.name, 10, true) + 14);
          ink.rect(me.x - bw / 2, me.y - 12, bw, 24, { fill: c.tint, stroke: c.ink, width: 1 }, 5);
          centre(p.name, me.x, me.y - 8, 10, c.ink, true);
        }
      }
      return rows.length * 52 - 22;
    }
    case "shape": {
      if (paint) {
        const cx = x + w / 2,
          [a, b = a, d = b] = figure.sides;
        if (figure.shape === "triangle") {
          ink.path(`M${cx - 60} ${y + 86} L${cx + 70} ${y + 86} L${cx - 10} ${y + 8} Z`, {
            fill: c.tint,
            stroke: c.ink,
            width: 1.2,
          });
          centre(a, cx + 5, y + 91);
          centre(b, cx - 58, y + 36);
          centre(d, cx + 52, y + 36);
        } else if (figure.shape === "circle") {
          ink.circle(cx, y + 50, 44, { fill: c.tint, stroke: c.ink, width: 1.2 });
          ink.line(cx, y + 50, cx + 44, y + 50, c.ink, 1);
          centre(a, cx + 22, y + 52);
        } else {
          const rw = figure.shape === "square" ? 80 : 140;
          ink.rect(cx - rw / 2, y + 6, rw, 80, { fill: c.tint, stroke: c.ink, width: 1.2 });
          centre(a, cx, y + 90);
          ink.text(typeset(b), cx + rw / 2 + 7, y + 38, pt, c.ink);
        }
      }
      return 106;
    }
    case "flow": {
      const gap = 18,
        bw = (w - gap * (figure.steps.length - 1)) / figure.steps.length,
        cells = figure.steps.map((s) => wrap(ink, s, bw - 8, pt, true)),
        h = Math.max(...cells.map((l) => textHeight(l, pt))) + 12;
      if (paint)
        cells.forEach((lines, i) => {
          const bx = x + i * (bw + gap);
          ink.rect(bx, y, bw, h, { fill: c.tint, stroke: c.ink, width: 0.8 }, 5);
          drawLines(ink, lines, bx + 4, y + (h - textHeight(lines, pt)) / 2, pt, c.ink, true, "center", bw - 8);
          if (i < cells.length - 1) ink.arrow(bx + bw + 2, y + h / 2, bx + bw + gap - 2, y + h / 2, c.ink, 1.1, 5);
        });
      return h;
    }
  }
}
