import PDFDocument from "pdfkit";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Paint = { fill?: string; stroke?: string; width?: number; dash?: number };
type Glyphs = {
  unitsPerEm: number;
  layout(s: string): {
    glyphs: { id: number; path: { toSVG(): string } }[];
    positions: { xAdvance: number; xOffset: number; yOffset: number }[];
  };
};

const fonts = () =>
  ["Regular", "SemiBold"].map((w) => readFileSync(join(process.cwd(), "src/server/ai/agent/documents/Hind-" + w + ".ttf")));
const f = (n: number) => Math.round(n * 100) / 100;
/** Hind sits on a baseline this far (in ems) below the top of a PDFKit line. */
export const ASCENT = 1.055;

/** One drawing surface: everything goes to the PDF and, while recording, to SVG with text as outlines. */
export class Ink {
  readonly d: PDFKit.PDFDocument;
  private svg: string[] | null = null;
  private defs = new Map<string, string>();
  constructor(info: { title: string; author: string }) {
    this.d = new PDFDocument({ autoFirstPage: false, margin: 0, info: { Title: info.title, Author: info.author } });
    const [r, b] = fonts();
    this.d.registerFont("r", r);
    this.d.registerFont("b", b);
    this.d.font("r");
  }
  record() {
    this.svg = [];
    this.defs.clear();
  }
  take(w: number, h: number) {
    const body = this.svg?.join("") ?? "";
    this.svg = null;
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${f(w)} ${f(h)}" width="${f(w)}" height="${f(h)}">` +
      `<defs>${[...this.defs].map(([id, path]) => `<path id="${id}" d="${path}"/>`).join("")}</defs>${body}</svg>`
    );
  }
  private paint(p: Paint) {
    const d = this.d;
    if (p.dash) d.dash(p.dash, { space: p.dash });
    d.lineWidth(p.width ?? 1);
    if (p.fill && p.stroke) d.fillAndStroke(p.fill, p.stroke);
    else if (p.fill) d.fill(p.fill);
    else d.stroke(p.stroke ?? "#000000");
    if (p.dash) d.undash();
    return (
      ` fill="${p.fill ?? "none"}"` +
      (p.stroke ? ` stroke="${p.stroke}" stroke-width="${p.width ?? 1}"` : "") +
      (p.dash ? ` stroke-dasharray="${p.dash}"` : "")
    );
  }
  rect(x: number, y: number, w: number, h: number, p: Paint, radius = 0) {
    if (radius) this.d.roundedRect(x, y, w, h, radius);
    else this.d.rect(x, y, w, h);
    const a = this.paint(p);
    this.svg?.push(`<rect x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="${radius}"${a}/>`);
  }
  circle(x: number, y: number, r: number, p: Paint) {
    this.d.circle(x, y, r);
    const a = this.paint(p);
    this.svg?.push(`<circle cx="${f(x)}" cy="${f(y)}" r="${f(r)}"${a}/>`);
  }
  path(path: string, p: Paint) {
    this.d.path(path);
    const a = this.paint(p);
    this.svg?.push(`<path d="${path}"${a}/>`);
  }
  line(x1: number, y1: number, x2: number, y2: number, stroke: string, width = 1, dash = 0) {
    this.path(`M${f(x1)} ${f(y1)} L${f(x2)} ${f(y2)}`, { stroke, width, dash });
  }
  arrow(x1: number, y1: number, x2: number, y2: number, stroke: string, width = 1, head = 4) {
    const a = Math.atan2(y2 - y1, x2 - x1);
    this.line(x1, y1, x2 - Math.cos(a) * head * 0.7, y2 - Math.sin(a) * head * 0.7, stroke, width);
    const wing = (s: number) => `${f(x2 - Math.cos(a + s) * head)} ${f(y2 - Math.sin(a + s) * head)}`;
    this.path(`M${f(x2)} ${f(y2)} L${wing(0.45)} L${wing(-0.45)} Z`, { fill: stroke });
  }
  width(s: string, pt: number, bold = false) {
    return this.d
      .font(bold ? "b" : "r")
      .fontSize(pt)
      .widthOfString(s);
  }
  /** A single line; y is the top of the line, never wrapped or paginated by PDFKit. */
  text(s: string, x: number, y: number, pt: number, color: string, bold = false) {
    if (!s) return;
    this.d
      .font(bold ? "b" : "r")
      .fontSize(pt)
      .fillColor(color)
      .text(s, x, y, { lineBreak: false });
    if (!this.svg) return;
    const font = (this.d as unknown as { _font: { font: Glyphs } })._font.font;
    const run = font.layout(s),
      k = pt / font.unitsPerEm;
    let cx = x;
    for (const [i, g] of run.glyphs.entries()) {
      const at = run.positions[i],
        id = (bold ? "b" : "r") + g.id,
        path = g.path.toSVG();
      if (path) {
        this.defs.set(id, path);
        this.svg.push(
          `<use xlink:href="#${id}" fill="${color}" transform="translate(${f(cx + at.xOffset * k)} ${f(y + ASCENT * pt - at.yOffset * k)}) scale(${k.toFixed(5)} ${(-k).toFixed(5)})"/>`,
        );
      }
      cx += at.xAdvance * k;
    }
  }
  image(data: string, x: number, y: number, size: number) {
    this.d.image(data, x, y, { fit: [size, size] });
    this.svg?.push(`<image href="${data}" x="${x}" y="${y}" width="${size}" height="${size}"/>`);
  }
}
