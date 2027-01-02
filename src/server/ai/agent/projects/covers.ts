import type { Book } from "./author";
import type { Ink } from "./ink";
import { words } from "./layout";
import { drawLines, leading, textHeight, wrap } from "./math";
import { luminance, type Theme } from "./themes";

export type Face = { centre: string; logo?: string; edition: string };

/** The largest size at which the text fits the box. */
export function fit(ink: Ink, text: string, w: number, h: number, pt: number, bold = true) {
  for (; pt > 7; pt -= 0.5) {
    const lines = wrap(ink, text, w, pt, bold);
    if (textHeight(lines, pt) <= h && lines.every((l) => l.w <= w)) return { lines, pt };
  }
  throw Error("Text does not fit: " + text.slice(0, 40));
}

/** A picture that says what the book is about, drawn inside a square of side s. */
export function motif(ink: Ink, book: Book, x: number, y: number, s: number, fg: string, accent: string, back: string) {
  const u = s / 100;
  const at = (a: number, b: number) => [x + a * u, y + b * u] as const;
  const label = (t: string, cx: number, cy: number, pt: number, color: string) =>
    ink.text(t, x + cx * u - ink.width(t, pt * u, true) / 2, y + cy * u - pt * u * 0.75, pt * u, color, true);
  const hindi = book.spec.hindi;
  switch (book.plan.motif) {
    case "percent": {
      [28, 44, 60, 80].forEach((h, i) =>
        ink.rect(...at(6 + i * 23, 96 - h), 16 * u, h * u, { fill: i === 3 ? accent : fg }, 2 * u),
      );
      ink.circle(...at(28, 22), 21 * u, { fill: accent });
      label("%", 28, 22, 30, back);
      break;
    }
    case "reasoning": {
      const ring = ["A", "D", "G", "J", "M", "P", "S", "V"];
      ink.circle(...at(50, 50), 36 * u, { stroke: fg, width: 1.5 * u });
      ring.forEach((c, i) => {
        const a = -Math.PI / 2 + (i * Math.PI) / 4,
          px = 50 + 36 * Math.cos(a),
          py = 50 + 36 * Math.sin(a);
        ink.circle(...at(px, py), 10 * u, { fill: i === 7 ? accent : fg });
        label(i === 7 ? "?" : c, px, py, 11, back);
      });
      label("+3", 50, 50, 18, fg);
      break;
    }
    case "geometry": {
      ink.path(`M${at(8, 88)} L${at(52, 12)} L${at(52, 88)} Z`, { fill: fg });
      ink.circle(...at(70, 40), 24 * u, { fill: accent });
      ink.rect(...at(56, 58), 36 * u, 30 * u, { stroke: fg, width: 3 * u });
      ink.path(`M${at(42, 88)} L${at(42, 78)} L${at(52, 78)}`, { stroke: back, width: 1.5 * u });
      break;
    }
    case "test": {
      for (let row = 0; row < 5; row++) {
        label(String(row + 1), 8, 14 + row * 18, 9, fg);
        for (let col = 0; col < 4; col++)
          ink.circle(...at(28 + col * 20, 14 + row * 18), 6.5 * u, {
            fill: col === [1, 3, 0, 2, 1][row] ? accent : undefined,
            stroke: fg,
            width: 1.2 * u,
          });
      }
      break;
    }
    case "words": {
      const letters = hindi ? ["अ", "क", "म"] : ["A", "b", "C"];
      letters.forEach((c, i) => {
        ink.rect(...at(4 + i * 32, 26 + i * 10), 28 * u, 38 * u, { fill: i === 1 ? accent : fg }, 4 * u);
        label(c, 18 + i * 32, 45 + i * 10, 20, back);
      });
      break;
    }
    case "work": {
      // A clock beside a stack of finished jobs.
      ink.circle(...at(42, 46), 38 * u, { stroke: fg, width: 3 * u });
      for (let i = 0; i < 12; i++) {
        const a = (i * Math.PI) / 6;
        ink.circle(...at(42 + 31 * Math.sin(a), 46 - 31 * Math.cos(a)), 1.8 * u, { fill: fg });
      }
      ink.line(...at(42, 46), ...at(42, 20), fg, 3 * u);
      ink.line(...at(42, 46), ...at(60, 56), accent, 4 * u);
      [0, 1, 2].forEach((i) => ink.rect(...at(66, 82 - i * 13), 30 * u, 10 * u, { fill: i === 2 ? accent : fg }, 2 * u));
      break;
    }
    case "ratio": {
      // Two bars cut into parts: 2 : 3.
      [2, 3].forEach((parts, row) => {
        for (let i = 0; i < parts; i++)
          ink.rect(...at(6 + i * 30, 24 + row * 32), 27 * u, 22 * u, { fill: row ? accent : fg }, 3 * u);
      });
      label("2 : 3", 50, 90, 14, fg);
      break;
    }
    default: {
      const cells = ["2", "4", "8", "3", "9", "27", "5", "25", "?"];
      cells.forEach((c, i) => {
        const cx = 6 + (i % 3) * 30,
          cy = 6 + Math.floor(i / 3) * 30;
        ink.rect(...at(cx, cy), 28 * u, 28 * u, { fill: i === 8 ? accent : undefined, stroke: fg, width: 1.2 * u }, 3 * u);
        label(c, cx + 14, cy + 14, 13, i === 8 ? back : fg);
      });
    }
  }
}

function brand(ink: Ink, face: Face, x: number, y: number, w: number, color: string, align: "left" | "center" = "left") {
  let left = x;
  if (face.logo) {
    const size = 34;
    left = align === "center" ? x + w / 2 - size / 2 : x;
    ink.image(face.logo, left, y - 6, size);
    if (align === "center") y += 36;
    else left += size + 8;
  }
  const { lines, pt } = fit(ink, face.centre, w - (align === "left" ? left - x : 0), 24, 13);
  drawLines(ink, lines, align === "center" ? x : left, y, pt, color, true, align, w);
}

export function cover(ink: Ink, book: Book, t: Theme, face: Face, W: number, H: number, bleed: number) {
  const k = W / 419.5,
    base = book.spec.colour ?? t.ink,
    on = luminance(base) > 0.18 ? "#111111" : "#FFFFFF";
  const { title, subtitle, chapters } = book.plan;
  const full = (fill: string) => ink.rect(-bleed, -bleed, W + 2 * bleed, H + 2 * bleed, { fill });
  const topics = chapters.flatMap((c) => c.title.split(" · ")).slice(0, 6);
  if (t.family === "exam") {
    full(base);
    ink.path(`M${W * 0.42} ${H + bleed} L${W + bleed} ${H * 0.5} L${W + bleed} ${H + bleed} Z`, { fill: t.accent });
    ink.rect(34 * k, 36 * k, 46 * k, 5 * k, { fill: t.accent });
    brand(ink, face, 34 * k, 50 * k, W - 68 * k, on);
    const head = fit(ink, title, W - 68 * k, 190 * k, 46 * k);
    const y = drawLines(ink, head.lines, 34 * k, 100 * k, head.pt, on, true);
    const sub = fit(ink, subtitle, W - 100 * k, 66 * k, 14 * k, false);
    drawLines(ink, sub.lines, 34 * k, y + 10 * k, sub.pt, on);
    let ty = H - 34 * k - topics.length * 22 * k;
    for (const topic of topics) {
      ink.rect(34 * k, ty + 6 * k, 7 * k, 7 * k, { fill: t.accent });
      const line = fit(ink, topic, W * 0.47, 20 * k, 11 * k);
      drawLines(ink, line.lines, 48 * k, ty, line.pt, on, true);
      ty += 22 * k;
    }
    ink.circle(W - 92 * k, H - 100 * k, 72 * k, { fill: "#FFFFFF" });
    motif(ink, book, W - 142 * k, H - 150 * k, 100 * k, base, t.accent, "#FFFFFF");
  } else if (t.family === "studio") {
    full(t.tint);
    for (let i = 0; i < 12; i++)
      for (let j = 0; j < 5; j++) ink.circle(W - 140 * k + i * 11 * k, 26 * k + j * 11 * k, 1.4 * k, { fill: t.accent });
    brand(ink, face, 34 * k, 40 * k, W - 210 * k, t.ink);
    const head = fit(ink, title, W - 68 * k, 170 * k, 42 * k);
    const y = drawLines(ink, head.lines, 34 * k, 96 * k, head.pt, t.ink, true);
    const sub = fit(ink, subtitle, W - 80 * k, 60 * k, 13.5 * k, false);
    drawLines(ink, sub.lines, 34 * k, y + 8 * k, sub.pt, t.body);
    const py = Math.max(y + 82 * k, 300 * k),
      ph = H - py - 34 * k;
    ink.rect(28 * k, py, W - 56 * k, ph, { fill: base }, 22 * k);
    const s = Math.min(150 * k, ph - 100 * k);
    motif(ink, book, W / 2 - s / 2, py + 20 * k, s, on, t.accent, base);
    let cx = 46 * k,
      cy = py + s + 38 * k;
    for (const topic of topics) {
      const w = Math.min(ink.width(topic, 10 * k, true) + 18 * k, W - 92 * k);
      if (cx + w > W - 46 * k) {
        cx = 46 * k;
        cy += 24 * k;
      }
      if (cy > py + ph - 24 * k) break;
      ink.rect(cx, cy, w, 19 * k, { fill: "#FFFFFF" }, 9 * k);
      const chip = fit(ink, topic, w - 14 * k, 18 * k, 10 * k);
      drawLines(ink, chip.lines, cx + 9 * k, cy + 2 * k, chip.pt, t.ink, true);
      cx += w + 6 * k;
    }
  } else {
    full(base);
    ink.rect(18 * k, 18 * k, W - 36 * k, H - 36 * k, { stroke: on, width: 1.6 * k });
    ink.rect(24 * k, 24 * k, W - 48 * k, H - 48 * k, { stroke: t.accent, width: 0.8 * k });
    brand(ink, face, 40 * k, 50 * k, W - 80 * k, on, "center");
    const head = fit(ink, title, W - 80 * k, 150 * k, 40 * k);
    const y = drawLines(ink, head.lines, 40 * k, 105 * k, head.pt, on, true, "center", W - 80 * k);
    ink.line(W / 2 - 40 * k, y + 6 * k, W / 2 + 40 * k, y + 6 * k, t.accent, 3 * k);
    const sub = fit(ink, subtitle, W - 90 * k, 60 * k, 13.5 * k, false);
    drawLines(ink, sub.lines, 45 * k, y + 16 * k, sub.pt, on, false, "center", W - 90 * k);
    ink.circle(W / 2, H - 200 * k, 90 * k, { fill: "#FFFFFF" });
    motif(ink, book, W / 2 - 60 * k, H - 260 * k, 120 * k, base, t.accent, "#FFFFFF");
    const list = fit(ink, topics.join("  ·  "), W - 90 * k, 64 * k, 11 * k);
    drawLines(ink, list.lines, 45 * k, H - 92 * k, list.pt, on, true, "center", W - 90 * k);
  }
}

export function backCover(ink: Ink, book: Book, t: Theme, face: Face, W: number, H: number, bleed: number) {
  const k = W / 419.5,
    base = book.spec.colour ?? t.ink,
    on = luminance(base) > 0.18 ? "#111111" : "#FFFFFF",
    w = W - 68 * k;
  ink.rect(-bleed, -bleed, W + 2 * bleed, H + 2 * bleed, { fill: base });
  ink.rect(34 * k, 40 * k, 46 * k, 5 * k, { fill: t.accent });
  const head = fit(ink, book.plan.title, w, 90 * k, 24 * k);
  let y = drawLines(ink, head.lines, 34 * k, 58 * k, head.pt, on, true) + 12 * k;
  const blurb = fit(ink, book.plan.blurb, w, 140 * k, 13 * k, false);
  y = drawLines(ink, blurb.lines, 34 * k, y, blurb.pt, on) + 20 * k;
  ink.text(words(book.spec.hindi).inside, 34 * k, y, 11 * k, t.accent === base ? on : t.accent, true);
  y += 22 * k;
  for (const chapter of book.plan.chapters) {
    const line = wrap(ink, chapter.title, w - 16 * k, 11.5 * k);
    if (y + textHeight(line, 11.5 * k) > H - 100 * k) break;
    ink.circle(38 * k, y + 8 * k, 2.5 * k, { fill: t.accent });
    y = drawLines(ink, line, 48 * k, y, 11.5 * k, on) + 2 * k;
  }
  motif(ink, book, 34 * k, H - 92 * k, 58 * k, on, t.accent, base);
  const name = wrap(ink, face.centre, w - 80 * k, 14 * k, true);
  drawLines(ink, name, 106 * k, H - 62 * k - (name.length - 1) * leading(name[0], 14 * k), 14 * k, on, true);
}
