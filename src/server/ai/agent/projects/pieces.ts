import { drawFigure, type Figure } from "./figures";
import type { Ink } from "./ink";
import type { Block } from "./layout";
import { drawLines, leading, textHeight, typeset, wrap, type Line } from "./math";
import type { Theme } from "./themes";

/** One unsplittable strip of a page. Blocks split only between pieces, so nothing can be cut. */
export type Piece = {
  h: number;
  gap: number;
  /** must stay in the same column as the next piece */
  keep?: boolean;
  anchor?: string;
  /** room that must remain under this piece on the same page */
  need?: number;
  /** a box or picture that may move up to fill a gap an unbreakable block left */
  float?: boolean;
  /** set on every strip of a block that must stay whole, for the page check */
  block?: object;
  /** text that must be found on the printed page */
  mark?: string;
  /** a solved example may break after this strip, between its question and its steps, under this heading */
  carry?: () => { foot: Piece; head: Piece };
  /** set on the strips after that break */
  second?: object;
  /** the foot of a box, which can be drawn taller to end level with the box beside it */
  grows?: boolean;
  /** running text: spare room put above it reads as a loose paragraph */
  text?: boolean;
  draw: (x: number, y: number) => void;
};
export type Style = { ink: Ink; t: Theme; pt: number; hindi?: boolean };
const LETTERS = "ABCD";

function lines(s: Style, list: Line[], pt: number, color: string, bold: boolean, indent: number, gap = 0): Piece[] {
  return list.map((line, i) => ({
    h: leading(line, pt),
    gap: i ? 0 : gap,
    // No single line of a paragraph is left alone at the foot or head of a column.
    keep: list.length > 1 && (i === 0 || i === list.length - 2),
    draw: (x, y) => void drawLines(s.ink, [line], x + indent, y, pt, color, bold),
  }));
}

/** The four options in one row, a 2 × 2 grid, or one to a line, whichever fits without wrapping awkwardly. */
function options(s: Style, list: string[], w: number, pt: number) {
  const labelled = list.map((o, i) => "(" + LETTERS[i] + ")  " + o);
  const fits = (cols: number) => {
    const cell = labelled.map((o) => wrap(s.ink, o, w / cols - 8, pt));
    return cell.every((l) => l.length === 1) ? cell : null;
  };
  const cols = fits(4) ? 4 : fits(2) ? 2 : 1;
  const cells = fits(cols) ?? labelled.map((o) => wrap(s.ink, o, w, pt));
  const rows: Line[][][] = [];
  for (let i = 0; i < cells.length; i += cols) rows.push(cells.slice(i, i + cols));
  const heights = rows.map((r) => Math.max(...r.map((c) => textHeight(c, pt))) + 1);
  return {
    h: heights.reduce((a, b) => a + b, 0),
    draw(x: number, y: number) {
      rows.forEach((row, i) => {
        // Beside a stacked fraction the other options are set down to its line.
        const tall = row.some((cell) => cell[0].tall);
        row.forEach((cell, j) => drawLines(s.ink, cell, x + (j * w) / cols, y + (tall && !cell[0].tall ? pt * 0.48 : 0), pt, s.t.body));
        y += heights[i];
      });
    },
  };
}

const dots = (s: Style, level: number, x: number, y: number, color: string, r = 2.6) => {
  for (let i = 0; i < 3; i++) s.ink.circle(x + i * r * 3, y, r, { fill: i < level ? color : undefined, stroke: color, width: 0.8 });
};

/** A tinted box built strip by strip, so a long one continues cleanly in the next column. */
function boxed(
  s: Style,
  w: number,
  look: { fill: string; rail: string; label: string },
  body: { h: number; keep?: boolean; space?: number; draw: (x: number, y: number) => void }[],
  whole = false,
): Piece[] {
  const { ink, t } = s,
    classic = t.family === "classic";
  const strip = (x: number, y: number, h: number) => {
    ink.rect(x, y, w, h + 0.4, { fill: look.fill });
    if (classic) {
      ink.line(x, y, x, y + h, look.rail, 1);
      ink.line(x + w, y, x + w, y + h, look.rail, 1);
    } else ink.rect(x, y, t.family === "studio" ? 5 : 3, h + 0.4, { fill: look.rail });
  };
  const size = s.pt - 1,
    names = wrap(ink, look.label, w - 52, size, true),
    tab = Math.max(...names.map((l) => l.w)) + 18,
    high = textHeight(names, size) + size * 0.3;
  const head: Piece = {
    h: high + 9,
    gap: 9,
    keep: true,
    draw(x, y) {
      strip(x, y, this.h);
      if (t.family === "exam") {
        ink.rect(x, y, tab, high + 2, { fill: look.rail });
        drawLines(ink, names, x + 9, y + 3, size, "#FFFFFF", true);
      } else if (classic) {
        ink.line(x, y, x + w, y, look.rail, 1);
        drawLines(ink, names, x, y + 5, size, look.rail, true, "center", w);
      } else {
        ink.rect(x + 12, y + 5, tab, high, { fill: look.rail }, size * 0.85);
        drawLines(ink, names, x + 21, y + 7, size, "#FFFFFF", true);
      }
    },
  };
  const strips = body.map((b, i): Piece => ({
    h: b.h + (b.space ?? 0),
    gap: 0,
    keep: b.keep || i === body.length - 2,
    draw(x, y) {
      strip(x, y, this.h);
      b.draw(x + 12, y + (b.space ?? 0));
    },
  }));
  const foot: Piece = {
    h: 7,
    gap: 0,
    grows: true,
    draw(x, y) {
      strip(x, y, this.h);
      if (classic) ink.line(x, y + this.h, x + w, y + this.h, look.rail, 1);
    },
  };
  if (strips.length) strips[strips.length - 1].keep = true;
  // A whole box (a solved example) never breaks over two columns or pages.
  if (whole) for (const strip of strips) strip.keep = true;
  return [head, ...strips, foot];
}

export function compile(s: Style, block: Block, w: number): Piece[] {
  const pieces = build(s, block, w);
  // Solved examples and questions are the blocks the page check watches.
  if (["example", "mcq", "solution", "passage"].includes(block.t)) for (const piece of pieces) piece.block = block;
  return pieces;
}

function build(s: Style, block: Block, w: number): Piece[] {
  const { ink, t, pt } = s;
  switch (block.t) {
    case "chapter": {
      const n = String(block.chapter + 1),
        label = (s.hindi ? "अध्याय " : "Chapter ") + n,
        title = wrap(ink, block.title, w - 70, pt + 8, true),
        band = textHeight(title, pt + 8) + pt * 1.6 + 18,
        learn = block.learn.map((item) => wrap(ink, item, w - 20, pt - 0.4));
      const heading = s.hindi ? "इस अध्याय के बाद आप कर सकेंगे" : "By the end of this chapter you can";
      const list = learn.reduce((a, l) => a + textHeight(l, pt - 0.4) + 3, pt * 1.7);
      return [
        {
          h: band + 10 + list,
          gap: 6,
          keep: true,
          anchor: "chapter" + block.chapter,
          mark: block.title,
          draw(x, y) {
            if (t.family === "classic") {
              ink.rect(x, y, w, band, { stroke: t.ink, width: 1.4 });
              ink.rect(x + 3, y + 3, w - 6, band - 6, { stroke: t.accent, width: 0.6 });
            } else {
              ink.rect(x, y, w, band, { fill: t.family === "exam" ? t.ink : t.tint }, t.family === "studio" ? 10 : 0);
              ink.rect(x, y + band - 5, w, 5, { fill: t.accent });
            }
            const dark = t.family === "exam";
            ink.text(label, x + 12, y + 8, pt, dark ? t.accent : t.ink, true);
            drawLines(ink, title, x + 12, y + 8 + pt * 1.6, pt + 8, dark ? "#FFFFFF" : t.ink, true);
            ink.text(n, x + w - 14 - ink.width(n, pt * 3, true), y + band / 2 - pt * 2.4, pt * 3, dark ? t.accent : t.ink, true);
            let cy = y + band + 10;
            ink.text(heading, x, cy, pt - 0.4, t.ink, true);
            cy += pt * 1.7;
            for (const item of learn) {
              ink.rect(x + 2, cy + pt * 0.35, pt * 0.7, pt * 0.7, { stroke: t.ink, width: 1 }, 1.5);
              drawLines(ink, item, x + 18, cy, pt - 0.4, t.body);
              cy += textHeight(item, pt - 0.4) + 3;
            }
          },
        },
      ];
    }
    case "passage": {
      const pieces = boxed(
        s,
        w,
        { fill: t.soft, rail: t.ink, label: block.label },
        wrap(ink, block.text, w - 26, pt - 0.4).map((line) => ({
          h: leading(line, pt - 0.4),
          draw: (x: number, y: number) => void drawLines(ink, [line], x, y, pt - 0.4, t.body),
        })),
        true,
      );
      // The text goes with its first question.
      pieces[pieces.length - 1].keep = true;
      return pieces;
    }
    case "p":
      return lines(s, wrap(ink, block.text, w, pt), pt, t.body, false, 0, 6).map((p) => ({ ...p, text: true }));
    case "head": {
      const list = wrap(ink, block.text, w, pt + 2, true),
        h = textHeight(list, pt + 2) + 5;
      return [
        {
          h,
          gap: 16,
          keep: true,
          // The level band and the first question go with the heading.
          need: 170,
          draw(x, y) {
            drawLines(ink, list, x, y, pt + 2, t.ink, true, t.family === "classic" ? "center" : "left", w);
            ink.line(x, y + h - 2, x + w, y + h - 2, t.accent, 1.5);
          },
        },
      ];
    }
    case "topic": {
      const size = pt + 4,
        inset = t.family === "classic" ? 0 : 42,
        list = wrap(ink, t.family === "classic" ? block.n + "   " + block.text : block.text, w - inset - 10, size, true),
        h = textHeight(list, size) + 10;
      return [
        {
          h,
          gap: 18,
          keep: true,
          need: 60,
          anchor: "topic:" + block.n,
          mark: block.text,
          draw(x, y) {
            if (t.family === "exam") {
              ink.rect(x, y, w, h, { fill: t.ink });
              ink.rect(x, y, 34, h, { fill: t.accent });
              ink.text(block.n, x + 17 - ink.width(block.n, pt, true) / 2, y + h / 2 - pt * 0.82, pt, "#14181F", true);
              drawLines(ink, list, x + 42, y + 5, size, "#FFFFFF", true);
            } else if (t.family === "studio") {
              ink.circle(x + 16, y + h / 2, 16, { fill: t.accent });
              ink.text(block.n, x + 16 - ink.width(block.n, pt, true) / 2, y + h / 2 - pt * 0.82, pt, "#FFFFFF", true);
              drawLines(ink, list, x + 42, y + 5, size, t.ink, true);
              ink.line(x + 42, y + h, x + w, y + h, t.accent, 1.5, 2);
            } else {
              ink.line(x, y, x + w, y, t.ink, 1.4);
              drawLines(ink, list, x, y + 5, size, t.ink, true, "center", w);
              ink.line(x, y + h, x + w, y + h, t.ink, 0.5);
            }
          },
        },
      ];
    }
    case "list": {
      return block.items.flatMap((item, i) => {
        const list = wrap(ink, item, w - 18, pt);
        return lines(s, list, pt, t.body, false, 18, 4).map((p) => ({ ...p, text: true })).map((p, j): Piece => {
          if (j) return p;
          return {
            ...p,
            draw(x, y) {
              p.draw(x, y);
              if (block.mark === "num") ink.text(i + 1 + ".", x + 2, y - pt * 0.08, pt, t.ink, true);
              else ink.circle(x + 6, y + pt * 0.75, 2.4, { fill: t.accent });
            },
          };
        });
      });
    }
    case "box": {
      const look = {
        rule: { fill: t.tint, rail: t.ink },
        idea: { fill: t.tint, rail: t.ink },
        fast: { fill: t.soft, rail: t.family === "classic" ? t.accent : "#8A6100" },
        trap: { fill: "#FCEDEB", rail: "#A3322B" },
      }[block.tone];
      const size = block.tone === "idea" ? pt - 1.2 : pt - 0.2;
      const pieces = boxed(
        s,
        w,
        { ...look, label: block.label },
        block.lines.flatMap((text, i) =>
          wrap(ink, text, w - 26, size, block.tone === "rule").map((line, j, all) => ({
            h: leading(line, size),
            keep: j < all.length - 1,
            space: j === 0 && i ? 4 : 0,
            draw: (x: number, y: number) => void drawLines(ink, [line], x, y, size, t.body, block.tone === "rule"),
          })),
        ),
        true,
      );
      if (block.tone === "fast" || block.tone === "trap") for (const piece of pieces) piece.float = true;
      return pieces;
    }
    case "example": {
      const inner = w - 24,
        column = 22;
      const rule = block.rule ? wrap(ink, block.rule, inner, pt - 0.8) : [];
      const figureStrip = (figure: Figure) => {
        const width = Math.min(inner, 320);
        return {
          h: drawFigure(ink, figure, 0, 0, width, t, false) + 8,
          keep: true,
          draw: (x: number, y: number) => void drawFigure(ink, figure, x + (inner - width) / 2, y + 4, width, t),
        };
      };
      const drawings = (block.figures ?? []).map((figure) => {
        const width = Math.min(inner, 320);
        return {
          h: drawFigure(ink, figure, 0, 0, width, t, false) + 6,
          draw: (x: number, y: number) => void drawFigure(ink, figure, x + (inner - width) / 2, y + 3, width, t),
        };
      });
      const question = wrap(ink, block.question, inner, pt, true);
      const choices = options(s, block.options, inner, pt - 0.6);
      const steps = block.steps.map((step) => wrap(ink, step, inner - column, pt - 0.2));
      const answer = wrap(ink, block.answer, inner - 12, pt, true);
      const label = block.label;
      const body = [
        ...rule.map((line, i) => ({
          h: leading(line, pt - 0.8) + (i === rule.length - 1 ? 3 : 0),
          keep: true,
          draw: (x: number, y: number) => void drawLines(ink, [line], x, y, pt - 0.8, t.ink),
        })),
        ...question.map((line) => ({
          h: leading(line, pt),
          keep: true,
          draw: (x: number, y: number) => void drawLines(ink, [line], x, y, pt, t.body, true),
        })),
        ...(block.data ? [figureStrip(block.data)] : []),
        { h: choices.h, keep: true, space: 3, draw: (x: number, y: number) => choices.draw(x, y) },
        ...steps.map((list, i) => ({
          h: textHeight(list, pt - 0.2) + 2,
          space: i ? 0 : 5,
          draw(x: number, y: number) {
            if (!i) ink.line(x, y - 2, x + inner, y - 2, t.accent, 0.8, 2);
            const dy = list[0]?.tall ? pt * 0.4 : 0;
            ink.circle(x + 7, y + dy + pt * 0.74, 7, { fill: "#FFFFFF", stroke: t.ink, width: 0.8 });
            const n = String(i + 1);
            ink.text(n, x + 7 - ink.width(n, 8, true) / 2, y + dy + pt * 0.74 - 6.6, 8, t.ink, true);
            drawLines(ink, list, x + column, y, pt - 0.2, t.body);
          },
        })),
        ...drawings,
        {
          h: textHeight(answer, pt) + 4,
          space: 3,
          draw(x: number, y: number) {
            ink.rect(x, y, Math.min(inner, Math.max(...answer.map((l) => l.w)) + 16), textHeight(answer, pt) + 3, { fill: t.soft }, 4);
            drawLines(ink, answer, x + 8, y + 1, pt, t.ink, true);
          },
        },
      ];
      const pieces = boxed(s, w, { fill: "#F8F9FB", rail: t.accent === "#F2A516" ? "#14284B" : t.ink, label }, body, true);
      const head = pieces[0],
        draw = head.draw.bind(head);
      head.draw = (x, y) => {
        draw(x, y);
        dots(s, block.level, x + w - 26, y + head.h / 2, t.ink);
      };
      head.mark = label;
      // The strip of the options: head, rule lines, question lines, any table, then this one.
      const at = rule.length + question.length + (block.data ? 1 : 0) + 1;
      if (steps.length > 1)
        pieces[at].carry = () => {
          // Each part is a closed box of its own.
          const [head, foot] = boxed(s, w, { fill: "#F8F9FB", rail: t.accent === "#F2A516" ? "#14284B" : t.ink, label: label + (s.hindi ? " (आगे)" : " (continued)") }, [], true);
          return { head, foot };
        };
      const after = {};
      for (const piece of pieces.slice(at + 1)) piece.second = after;
      return pieces;
    }
    case "figure": {
      const inner = Math.min(w - 12, 330),
        h = drawFigure(ink, block.figure, 0, 0, inner, t, false) + 10;
      return [{ h, gap: 8, float: true, draw: (x, y) => void drawFigure(ink, block.figure, x + (w - inner) / 2, y + 5, inner, t) }];
    }
    case "level": {
      return [
        {
          h: pt * 2,
          gap: 12,
          keep: true,
          draw(x, y) {
            ink.rect(x, y, w, pt * 1.9, { fill: t.tint }, 3);
            ink.text(block.label, x + 9, y + 2, pt, t.ink, true);
            dots(s, block.level, x + w - 24, y + pt * 0.95, t.ink);
          },
        },
      ];
    }
    case "mcq": {
      const column = 25,
        question = wrap(ink, block.question, w - column, pt),
        choices = options(s, block.options, w - column, pt - 0.6);
      const qh = textHeight(question, pt);
      const wide = Math.min(w - column, 320);
      const dh = block.data ? drawFigure(ink, block.data, 0, 0, wide, t, false) + 8 : 0;
      // Ruled lines for the student's working.
      const work = (block.space ?? 0) * pt * 1.6;
      return [
        {
          h: qh + dh + choices.h + 4 + work,
          gap: 11,
          keep: block.keep,
          mark: block.n + ".",
          draw(x, y) {
            ink.text(block.n + ".", x, y - pt * 0.08, pt, t.ink, true);
            drawLines(ink, question, x + column, y, pt, t.body);
            if (block.data) drawFigure(ink, block.data, x + column, y + qh + 4, wide, t);
            choices.draw(x + column, y + qh + dh + 3);
            for (let i = 1; i <= (block.space ?? 0); i++) {
              const ly = y + qh + dh + choices.h + 3 + i * pt * 1.6;
              ink.line(x + column, ly, x + w, ly, "#C4CCD8", 0.5, 1.5);
            }
          },
        },
      ];
    }
    case "grid": {
      const cols = 10,
        cell = w / cols,
        rows: [number, string][][] = [];
      for (let i = 0; i < block.entries.length; i += cols) rows.push(block.entries.slice(i, i + cols));
      return rows.map((row, i) => ({
        h: 21,
        gap: i ? 0 : 8,
        draw(x, y) {
          row.forEach(([n, letter], j) => {
            const cx = x + j * cell;
            ink.rect(cx, y, cell, 21, { fill: i % 2 ? "#FFFFFF" : t.tint, stroke: "#B9C2CF", width: 0.5 });
            const num = n + ".",
              total = ink.width(num, 9) + 3 + ink.width(letter, 10, true),
              left = cx + (cell - total) / 2;
            ink.text(num, left, y + 3.5, 9, t.body);
            ink.text(letter, left + ink.width(num, 9) + 3, y + 2.8, 10, t.ink, true);
          });
        },
      }));
    }
    case "solution": {
      const column = 25,
        size = pt - 0.8,
        answer = wrap(ink, typeset(block.answer), w - column, size, true),
        text = wrap(ink, block.text, w - column, size);
      const ah = textHeight(answer, size),
        th = textHeight(text, size);
      const width = Math.min(w - column, 320);
      const drawings = (block.figures ?? []).map((figure) => ({ figure, h: drawFigure(ink, figure, 0, 0, width, t, false) + 6 }));
      return [
        {
          h: ah + th + drawings.reduce((a, d) => a + d.h, 0) + 2,
          gap: 8,
          mark: block.n + ".",
          draw(x, y) {
            ink.text(block.n + ".", x, y - size * 0.08, size, t.ink, true);
            drawLines(ink, answer, x + column, y, size, t.ink, true);
            drawLines(ink, text, x + column, y + ah, size, t.body);
            let dy = y + ah + th;
            for (const d of drawings) {
              drawFigure(ink, d.figure, x + column + (w - column - width) / 2, dy + 3, width, t);
              dy += d.h;
            }
          },
        },
      ];
    }
  }
}
