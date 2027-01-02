import { ASCENT, type Ink } from "./ink";

/** Plain typed mathematics becomes real signs: ×, ÷, −, →, ₹. Fractions are stacked when drawn. */
export function typeset(s: string) {
  return s
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/<?->|=>/g, "→")
    .replace(/(?<=[\d)%a-zA-Z] ?)\*(?= ?[\d(a-zA-Z])/g, "×")
    .replace(/(?<=\d) x (?=\d)/g, " × ")
    .replace(/(?<=[\d)%]) - (?=[\d(₹])/g, " − ")
    .replace(/(^|[\s(=:])-(?=\d)/g, "$1−")
    .replace(/\b(?:Rs\.?|INR) ?(?=\d)/g, "₹")
    .replace(/\^2\b/g, "²")
    .replace(/\^3\b/g, "³")
    .replace(/sqrt\(/g, "√(")
    .replace(/[^\S\n]+/g, " ")
    // A ratio is one word: "11 : 15" never breaks at the end of a line.
    .replace(/(?<=\d) : (?=\d)/g, "\u00a0:\u00a0")
    .trim();
}

type Seg = { t: string } | { n: string; d: string } | { arrow: true };
export type Word = { segs: Seg[]; w: number };
export type Line = { words: Word[]; w: number; tall: boolean };
// A trailing % stays outside: 16 2/3% is a mixed number of percent.
const side = String.raw`(?:\([^()]{1,26}\)|\d(?:,?\d)*(?:\.\d+)?)`;
const fraction = new RegExp(`(?<![\\d/.])(${side})\\s?/\\s?(${side})(?![\\d/])`, "g");
const bare = (s: string) => (s.startsWith("(") ? s.slice(1, -1) : s);
const small = 0.86;

function segWidth(ink: Ink, s: Seg, pt: number, bold: boolean) {
  if ("t" in s) return ink.width(s.t, pt, bold);
  if ("arrow" in s) return pt * 1.15;
  return Math.max(ink.width(s.n, pt * small, bold), ink.width(s.d, pt * small, bold)) + pt * 0.4;
}

export function wrap(ink: Ink, text: string, width: number, pt: number, bold = false): Line[] {
  const lines: Line[] = [];
  for (const paragraph of typeset(text).split("\n")) {
    const fractions: Seg[] = [];
    // One line never prints two kinds of fraction: beside 1/a or t/40, which stay on the line, none is stacked.
    const flat = /(?<![a-zA-Z])[a-zA-Z] ?\/ ?\d|\d ?\/ ?[a-zA-Z](?![a-zA-Z])/.test(paragraph);
    const held = paragraph.replace(fraction, (whole, n: string, d: string) => {
      if (flat) return whole;
      fractions.push({ n: bare(n), d: bare(d) });
      return "\u0001" + (fractions.length - 1) + "\u0001";
    });
    const words = held
      .split(/\s+/)
      .filter(Boolean)
      .flatMap((s) => (s.startsWith("http") ? (s.match(/.{1,36}/g) ?? []) : [s]))
      .map((raw): Word => {
        const segs = raw.split(/(\u0001\d+\u0001|→)/).flatMap((p): Seg[] => {
          if (!p) return [];
          if (p === "→") return [{ arrow: true }];
          return p.startsWith("\u0001") ? [fractions[Number(p.slice(1, -1))]] : [{ t: p }];
        });
        return { segs, w: segs.reduce((a, s) => a + segWidth(ink, s, pt, bold), 0) };
      });
    const space = ink.width(" ", pt, bold);
    let line: Line = { words: [], w: 0, tall: false };
    for (const word of words) {
      if (line.words.length && line.w + space + word.w > width) {
        lines.push(line);
        line = { words: [], w: 0, tall: false };
      }
      line.w += (line.words.length ? space : 0) + word.w;
      line.words.push(word);
      line.tall ||= word.segs.some((s) => "d" in s);
    }
    if (line.words.length) lines.push(line);
  }
  return lines;
}

export const leading = (line: Line, pt: number) => pt * (line.tall ? 2.35 : 1.48);
export const textHeight = (lines: Line[], pt: number) => lines.reduce((a, l) => a + leading(l, pt), 0);

export function drawLines(
  ink: Ink,
  lines: Line[],
  x: number,
  y: number,
  pt: number,
  color: string,
  bold = false,
  align: "left" | "center" = "left",
  width = 0,
) {
  for (const line of lines) {
    let cx = x + (align === "center" ? (width - line.w) / 2 : 0);
    // Keep the text's optical position the same in normal and tall lines.
    const top = y + (line.tall ? pt * 0.4 : -pt * 0.08);
    const axis = top + pt * (ASCENT - 0.3);
    for (const [i, word] of line.words.entries()) {
      if (i) cx += ink.width(" ", pt, bold);
      for (const s of word.segs) {
        const w = segWidth(ink, s, pt, bold);
        if ("t" in s) ink.text(s.t, cx, top, pt, color, bold);
        else if ("arrow" in s) ink.arrow(cx + pt * 0.08, axis, cx + w - pt * 0.08, axis, color, pt * 0.07, pt * 0.34);
        else {
          const p = pt * small;
          ink.text(s.n, cx + (w - ink.width(s.n, p, bold)) / 2, axis - p * (ASCENT + 0.24), p, color, bold);
          ink.line(cx + pt * 0.08, axis, cx + w - pt * 0.08, axis, color, pt * 0.065);
          ink.text(s.d, cx + (w - ink.width(s.d, p, bold)) / 2, axis - p * (ASCENT - 0.86), p, color, bold);
        }
        cx += w;
      }
    }
    y += leading(line, pt);
  }
  return y;
}
