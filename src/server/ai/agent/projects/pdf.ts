import PDFDocument from "pdfkit";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractPdfText } from "../../testgen/extract";
import type { Book } from "./author";
import type { Page } from "./pages";

const colours = {
  orbit: ["#12334A", "#64DFBF"],
  steps: ["#402B55", "#FFB26F"],
  grid: ["#172E65", "#B8DF65"],
  wave: ["#134744", "#FFCB70"],
};
const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export async function printBook(book: Book, pages: Page[], centre: string, logo?: string, print = false) {
  const { design, size, colour, hindi } = book.spec;
  const [ink, accent] = colours[design],
    cover = colour || ink;
  const [red, green, blue] = [1, 3, 5].map((i) => parseInt(cover.slice(i, i + 2), 16) / 255);
  const coverText = 0.2126 * red ** 2.2 + 0.7152 * green ** 2.2 + 0.0722 * blue ** 2.2 > 0.18 ? "black" : "white";
  const scale = size === "A5" ? 1 : 210 / 148,
    bleed = print ? (3 * 72) / 25.4 : 0;
  const W = (148 * 72) / 25.4,
    H = ((size === "A5" ? 210 : 297 / scale) * 72) / 25.4;
  const d = new PDFDocument({ autoFirstPage: false, margin: 0, info: { Title: book.plan.title, Author: centre } });
  d.registerFont("r", readFileSync(join(process.cwd(), "src/server/ai/agent/documents/Hind-Regular.ttf")));
  d.registerFont("b", readFileSync(join(process.cwd(), "src/server/ai/agent/documents/Hind-SemiBold.ttf")));
  const data: Buffer[] = [],
    previews: string[] = [];
  const finished = new Promise<Buffer>((resolve, reject) =>
    d
      .on("data", (b) => data.push(b))
      .on("end", () => resolve(Buffer.concat(data)))
      .on("error", reject),
  );
  for (const [idx, page] of pages.entries()) {
    const width = W * scale + 2 * bleed,
      height = H * scale + 2 * bleed;
    d.addPage({ size: [width, height], margin: 0 });
    if (print) {
      Object.assign(d.page.dictionary.data, {
        TrimBox: [bleed, bleed, width - bleed, height - bleed],
        BleedBox: [0, 0, width, height],
      });
    }
    const jacket = page.kind === "cover" || page.kind === "back";
    if (jacket) d.rect(0, 0, width, height).fill(cover);
    d.translate(bleed, bleed).scale(scale);
    const left = print && idx % 2 === 0 ? 46 : 32,
      room = W - 64 - (print ? 14 : 0);
    const svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + " " + H + '">'];
    const box = (x: number, y: number, w: number, h: number, c: string) => {
      d.rect(x, y, w, h).fill(c);
      svg.push('<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + c + '"/>');
    };
    box(0, 0, W, H, jacket ? cover : "#FFFFFF");
    const art = (y: number) => {
      for (let i = 0; i < 10; i++) {
        const x = left + 14 + i * 32,
          r = 72 - i * 6;
        const path =
          design === "orbit"
            ? `M210 ${y - r} a${r} ${r} 0 1 1 -0.1 0`
            : design === "steps"
              ? `M${x} ${y + 74} v-${15 + i * 13} h28`
              : design === "grid"
                ? `M${x} ${y - 60} l28 60 -28 60 -28 -60 Z`
                : `M32 ${y - 68 + i * 10} C165 ${y + 65 + i * 10} 226 ${y - 135 + i * 10} 385 ${y - 23 + i * 10}`;
        d.path(path)
          .lineWidth(design === "steps" ? 7 : 2)
          .stroke(accent);
        svg.push(
          '<path fill="none" stroke="' + accent + '" stroke-width="' + (design === "steps" ? 7 : 2) + '" d="' + path + '"/>',
        );
      }
    };
    // Wrap using the embedded font, then position each line explicitly. PDFKit must never add a page.
    function wrap(text: string, w: number, pt: number, bold = false) {
      d.font(bold ? "b" : "r").fontSize(pt);
      const lines: string[] = [];
      for (const paragraph of text.trim().split("\n")) {
        let line = "";
        for (const word of paragraph
          .split(/\s+/)
          .flatMap((s) => (s.startsWith("https://") ? (s.match(/.{1,42}/g) ?? []) : [s]))) {
          const next = line ? line + " " + word : word;
          if (d.widthOfString(next) > w && line) {
            lines.push(line);
            line = word;
          } else line = next;
        }
        if (line) lines.push(line);
      }
      return lines;
    }
    function put(text: string, x: number, y: number, w: number, h: number, pt: number, bold = false, c = ink) {
      for (; pt >= 7.5; pt -= 0.5) {
        const lines = wrap(text, w, pt, bold);
        if (lines.length * pt * 1.5 > h || lines.some((s) => d.widthOfString(s) > w)) continue;
        if (!lines.length || x < 0 || x + w > W + 0.1 || y + h > H + 0.1) throw Error("Invalid page bounds");
        for (const line of lines) {
          d.fillColor(c).text(line, x, y, { lineBreak: false });
          svg.push(
            '<text font-family="sans-serif" font-size="' +
              pt +
              '" fill="' +
              c +
              '" x="' +
              x +
              '" y="' +
              (y + pt) +
              '">' +
              xml(line) +
              "</text>",
          );
          y += pt * 1.5;
        }
        return;
      }
      throw Error("Text does not fit page " + (idx + 1) + ": " + text.slice(0, 36));
    }
    if (jacket) {
      if (logo) {
        d.image(logo, left, 30, { fit: [36, 36] });
        svg.push('<image href="' + logo + '" x="' + left + '" y="30" width="36" height="36"/>');
      }
      put(centre, left + (logo ? 48 : 0), 36, room - (logo ? 48 : 0), 40, 13, true, coverText);
      put(page.title, left, 90, room, 145, page.kind === "cover" ? 40 : 28, true, coverText);
      art(322);
      const foot = page.blocks.slice(1).join("\n\n");
      put(foot || centre, left, 425, room, 140, page.kind === "cover" ? 20 : 12, true, coverText);
    } else {
      const chapter = page.chapter === undefined ? "" : String(page.chapter + 1).padStart(2, "0") + "   /   ";
      const name = page.kind === "practice" ? (hindi ? "अभ्यास" : "Practice") : book.plan.title;
      put(name, left, 19, room, 26, 9, true);
      put(centre, left, H - 34, room - 44, 26, 9);
      put(String(idx + 1), left + room - 24, H - 34, 24, 25, 11, true);
      if (design === "steps") box(left, 45, room * 0.26, 8, ink);
      if (design === "grid") for (let j = 0; j < 24; j++) box(left + (j * room) / 24, 45, 6, 6, ink);
      if (design === "wave") box(left - 14, 46, 5, H - 98, accent);
      if (design === "orbit") box(left, 45, room, 3, accent);
      put(chapter + page.title, left, 59, room, 60, design === "grid" ? 18 : 22, true);
      const top = 124,
        bottom = H - 50,
        gap = 14,
        cols = page.columns ? 2 : 1;
      const colW = (room - gap * (cols - 1)) / cols,
        rows = Math.ceil(page.blocks.length / cols);
      const weights = page.kind === "chapter" ? (rows === 4 ? [39, 17, 17, 27] : [50, 25, 25]) : Array(rows).fill(1);
      const total = weights.reduce((a, b) => a + b, 0);
      if (!rows) throw Error("Empty page");
      for (const [i, text] of page.blocks.entries()) {
        const row = i % rows,
          x = left + Math.floor(i / rows) * (colW + gap);
        const y = top + ((bottom - top) * weights.slice(0, row).reduce((a, b) => a + b, 0)) / total;
        const h = ((bottom - top) * weights[row]) / total;
        const label = page.labels?.[i];
        const fill = label || page.kind === "contents" || (design === "grid" && row % 2 === 0);
        if (fill) box(x, y, colW, h - 5, i === 2 && label ? "#FFF1E5" : "#EDF4F5");
        if (label) {
          box(x, y, 3, h - 5, ink);
          put(label, x + 9, y + 3, colW - 16, 17, 10, true);
        } else if (!fill) box(x, y, design === "steps" ? 24 : colW, design === "steps" ? 3 : 1, accent);
        const inset = fill ? 9 : 1,
          offset = label ? 20 : 6;
        put(
          text,
          x + inset,
          y + offset,
          colW - 2 * inset,
          h - offset - 7,
          ["contents", "title", "imprint"].includes(page.kind) ? 17 : page.columns ? 11 : 12,
          page.kind === "contents",
        );
      }
    }
    if (
      idx === 0 ||
      (idx === pages.findIndex((p) => p.kind === "chapter" || p.kind === "practice") && idx > 0) ||
      (idx === 1 && pages[0].kind === "chapter")
    )
      previews.push(svg.join("") + "</svg>");
  }
  d.end();
  const bytes = await finished;
  const parsed = await extractPdfText(bytes);
  if (
    parsed.pageCount !== pages.length ||
    parsed.pages.some((t) => t.length < 15) ||
    !bytes.includes(Buffer.from("/FontFile2"))
  )
    throw Error("PDF page or embedded font check failed");
  for (const [i, page] of pages.entries()) {
    if (page.kind === "contents")
      for (const block of page.blocks) {
        const [title, n] = block.split("  ·  ");
        if (pages[Number(n) - 1]?.title !== title || !parsed.pages[i].includes(n)) throw Error("Contents mismatch");
      }
    if (page.kind === "practice" || page.kind === "key")
      for (const block of page.blocks) {
        const id = block.match(/^\d+\./)?.[0];
        if (id && !parsed.pages[i].includes(id)) throw Error("Question or solution missing");
      }
  }
  return { bytes, previews };
}
