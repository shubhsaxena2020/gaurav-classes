import { extractPdfText } from "../../testgen/extract";
import type { Book } from "./author";
import { backCover, cover, fit, motif, type Face } from "./covers";
import { Ink } from "./ink";
import { words, type Section } from "./layout";
import { drawLines, textHeight, typeset, wrap } from "./math";
import { compile, type Piece, type Style } from "./pieces";
import { theme } from "./themes";

type Placed = { piece: Piece; x: number; y: number };
type Sheet = { section: Section; items: Placed[]; custom?: () => void; notes?: { y: number; h: number } };
export type Printed = {
  bytes: Buffer;
  previews: string[];
  pages: number;
  /** share of the text area used on each flowing page */
  fill: number[];
};

const mm = 72 / 25.4;

export async function printBook(
  book: Book,
  sections: Section[],
  face: Face,
  options: { print?: boolean; previews?: boolean; size?: "A4" | "A5" } = {},
): Promise<Printed> {
  const size = options.size ?? book.spec.size,
    print = !!options.print,
    t = theme(book.spec),
    w = words(book.spec.hindi);
  const W = (size === "A4" ? 210 : 148) * mm,
    H = (size === "A4" ? 297 : 210) * mm,
    bleed = print ? 3 * mm : 0;
  const pt = size === "A4" ? 11.5 : 10.8,
    binding = print ? 12 : 0,
    inner = (size === "A4" ? 52 : 38) + binding,
    outer = size === "A4" ? 44 : 32,
    top = size === "A4" ? 64 : 52,
    bottom = H - (size === "A4" ? 56 : 44);
  const room = W - inner - outer,
    gutter = size === "A4" ? 24 : 16;
  const ink = new Ink({ title: book.plan.title, author: face.centre });
  const style: Style = { ink, t, pt };
  const sheets: Sheet[] = [],
    anchors = new Map<string, number>();
  const left = (page: number) => (page % 2 === 0 ? inner : outer);

  function flow(section: Section) {
    let sheet: Sheet = { section, items: [] };
    sheets.push(sheet);
    let y = top,
      startY = top,
      low = top,
      col = 0,
      cols = 1;
    const key = section.kind + (section.chapter ?? "");
    if (!anchors.has(key)) anchors.set(key, sheets.length);
    /** The line between two columns, drawn on every page a two-column group reaches. */
    const divide = () => {
      if (cols !== 2 || t.family !== "exam" || low <= startY) return;
      const x = left(sheets.length - 1) + room / 2,
        to = low;
      sheet.items.push({ x, y: startY, piece: { h: 0, gap: 0, draw: (px, py) => ink.line(px, py + 6, px, to, "#C4CCD8", 0.7) } });
    };
    const advance = () => {
      if (col + 1 < cols) {
        col++;
        y = startY;
        return;
      }
      divide();
      sheet = { section, items: [] };
      sheets.push(sheet);
      col = 0;
      y = startY = low = top;
    };
    const head = (title: string) => {
      const size = pt + 9,
        lines = wrap(ink, title, room, size, true),
        h = textHeight(lines, size) + 12;
      sheet.items.push({
        x: left(sheets.length - 1),
        y,
        piece: {
          h,
          gap: 0,
          mark: title,
          draw(x, py) {
            drawLines(ink, lines, x, py, size, t.ink, true, t.family === "classic" ? "center" : "left", room);
            if (t.family === "classic") ink.line(x + room / 2 - 40, py + h - 5, x + room / 2 + 40, py + h - 5, t.accent, 2.5);
            else ink.rect(x, py + h - 7, t.family === "studio" ? 90 : 46, 4, { fill: t.accent }, t.family === "studio" ? 2 : 0);
          },
        },
      });
      y += h;
      startY = low = y;
    };
    if (section.kind !== "body") head(section.title);
    for (const group of section.groups ?? []) {
      y = low;
      startY = y;
      col = 0;
      cols = group.cols;
      const width = (room - gutter * (cols - 1)) / cols;
      const pieces = group.blocks.flatMap((b) => compile(style, b, width));
      for (let i = 0; i < pieces.length; ) {
        let end = i;
        while (pieces[end].keep && end + 1 < pieces.length) end++;
        let chain = pieces.slice(i, end + 1);
        const tall = (list: Piece[]) => list.reduce((a, p, j) => a + p.h + (j ? p.gap : 0), 0);
        // A chain longer than a column is placed piece by piece.
        if (tall(chain) > bottom - top) chain = [pieces[i]];
        // No space above what opens a page or the second column.
        const opens = () => y === top || (col > 0 && y === startY);
        const gap = opens() ? 0 : chain[0].gap;
        if (y + gap + tall(chain) + (chain[0].need ?? 0) > bottom + 0.1 && y > top) {
          advance();
          if (y + tall(chain) + (y > top ? (chain[0].need ?? 0) : 0) > bottom + 0.1) {
            if (y > top) {
              cols = group.cols;
              col = cols - 1;
              advance();
            }
            if (y + tall(chain) > bottom + 0.1) throw Error("A block is taller than the page");
          }
        }
        for (const piece of chain) {
          if (!opens()) y += piece.gap;
          const page = sheets.length - 1;
          sheet.items.push({ piece, x: left(page) + col * (width + gutter), y });
          if (piece.anchor && !anchors.has(piece.anchor)) anchors.set(piece.anchor, page + 1);
          y += piece.h;
          low = Math.max(low, y);
        }
        i += chain.length;
      }
      divide();
    }
    // A chapter that ends high on its page leaves ruled space for the student's own notes, never a blank page.
    if (["body", "key"].includes(section.kind) && bottom - low > (bottom - top) * 0.22)
      sheet.notes = { y: low + 18, h: bottom - low - 18 };
  }

  const full = (section: Section, draw: () => void) => sheets.push({ section, items: [], custom: draw });

  function contents(section: Section) {
    const entries: { label: string; key: string; sub?: string }[] = [];
    for (const s of sections) {
      if (s.kind === "opener") {
        const c = s.chapter!;
        entries.push({ label: s.title, key: s.kind + c, sub: w.chapter + " " + (c + 1) });
        book.plan.chapters[c].topics.forEach((topic, i) =>
            entries.push({ label: topic, key: "topic:" + (c + 1) + "." + (i + 1) }),
          );
      } else if (["key", "summary", "sources"].includes(s.kind)) entries.push({ label: s.title, key: s.kind, sub: "" });
    }
    const pieces = entries.map((e): Piece => {
      const main = e.sub !== undefined,
        size = main ? pt + 1.5 : pt,
        indent = main ? 0 : 20,
        lines = wrap(ink, e.label, room - indent - 40, size, main),
        over = main && e.sub ? pt * 1.35 : 0;
      return {
        h: textHeight(lines, size) + over + 2,
        gap: main ? 14 : 1,
        keep: main && !!e.sub,
        draw(x, y) {
          if (over) ink.text(e.sub!.toLocaleUpperCase("en-IN"), x, y, pt - 2, t.family === "exam" ? "#8A6100" : t.accent, true);
          y += over;
          drawLines(ink, lines, x + indent, y, size, main ? t.ink : t.body, main);
          const page = String(anchors.get(e.key) ?? ""),
            last = lines.at(-1)!,
            ly = y + textHeight(lines.slice(0, -1), size),
            from = x + indent + last.w + 6,
            to = x + room - ink.width(page, size, main) - 6;
          for (let dx = from; dx < to; dx += 5) ink.circle(dx, ly + size * 0.96, 0.6, { fill: "#8B95A5" });
          ink.text(page, x + room - ink.width(page, size, main), ly - size * 0.08, size, t.ink, main);
        },
      };
    });
    // Contents is sized from its own entries; page numbers are read when it is drawn.
    let sheet: Sheet = { section, items: [] };
    sheets.push(sheet);
    const title = fit(ink, section.title, room, 60, pt + 11);
    const heading: Piece = {
      h: textHeight(title.lines, title.pt) + 8,
      gap: 0,
      draw(x, y) {
        drawLines(ink, title.lines, x, y, title.pt, t.ink, true);
        ink.rect(x, y + this.h - 5, 46, 4, { fill: t.accent });
      },
    };
    sheet.items.push({ piece: heading, x: left(sheets.length - 1), y: top });
    let y = top + heading.h;
    for (let i = 0; i < pieces.length; i++) {
      const need = pieces[i].h + pieces[i].gap + (pieces[i].keep ? (pieces[i + 1]?.h ?? 0) + 1 : 0);
      if (y + need > bottom) {
        sheet = { section, items: [] };
        sheets.push(sheet);
        y = top;
      } else y += pieces[i].gap;
      sheet.items.push({ piece: pieces[i], x: left(sheets.length - 1), y });
      y += pieces[i].h;
    }
  }

  function opener(section: Section) {
    const c = section.chapter!,
      n = String(c + 1),
      page = sheets.length,
      x = left(page);
    anchors.set("opener" + c, page + 1);
    full(section, () => {
      const label = w.chapter + " " + n;
      let y: number;
      if (t.family === "exam") {
        const title = fit(ink, section.title, room, H * 0.16, pt + 20);
        const band = H * 0.42;
        ink.rect(-bleed, -bleed, W + 2 * bleed, band + bleed, { fill: t.ink });
        ink.rect(-bleed, band, W + 2 * bleed, 7, { fill: t.accent });
        ink.text(n, x + room - ink.width(n, pt * 11, true), top - pt * 4, pt * 11, t.accent, true);
        ink.text(label, x, top, pt + 2, t.accent, true);
        drawLines(ink, title.lines, x, band - textHeight(title.lines, title.pt) - 20, title.pt, "#FFFFFF", true);
        y = band + 34;
      } else if (t.family === "studio") {
        ink.rect(-bleed, -bleed, W + 2 * bleed, H * 0.36 + bleed, { fill: t.tint });
        for (let i = 0; i < 9; i++)
          for (let j = 0; j < 7; j++) ink.circle(x + room - 100 + i * 12, top + j * 12, 1.5, { fill: t.accent });
        ink.circle(x + 38, top + 40, 38, { fill: t.accent });
        ink.text(n, x + 38 - ink.width(n, 40, true) / 2, top + 10, 40, "#FFFFFF", true);
        ink.text(label, x + 90, top + 28, pt + 2, t.ink, true);
        const title = fit(ink, section.title, room, H * 0.16, pt + 18);
        drawLines(ink, title.lines, x, top + 100, title.pt, t.ink, true);
        y = Math.max(H * 0.36, top + 100 + textHeight(title.lines, title.pt)) + 26;
      } else {
        ink.rect(x - 12, top - 14, room + 24, bottom - top + 22, { stroke: t.ink, width: 1.4 });
        ink.rect(x - 8, top - 10, room + 16, bottom - top + 14, { stroke: t.accent, width: 0.6 });
        const centred = (s: string, cy: number, size: number, color: string) =>
          ink.text(s, x + (room - ink.width(s, size, true)) / 2, cy, size, color, true);
        centred(label, top + 24, pt + 3, t.accent);
        ink.circle(x + room / 2, top + 88, 30, { fill: t.ink });
        centred(n, top + 64, 30, "#FFFFFF");
        const title = fit(ink, section.title, room - 20, H * 0.14, pt + 17);
        drawLines(ink, title.lines, x + 10, top + 134, title.pt, t.ink, true, "center", room - 20);
        y = top + 134 + textHeight(title.lines, title.pt) + 30;
      }
      const margin = t.family === "classic" ? 10 : 0,
        width = room - margin * 2;
      const draw = (size: number, paint: boolean) => {
        let cy = y;
        const put = (s: string, indent: number, fs: number, color: string, bold = false, right = 0) => {
          const lines = wrap(ink, s, width - indent - right, fs, bold);
          if (paint) drawLines(ink, lines, x + margin + indent, cy, fs, color, bold);
          cy += textHeight(lines, fs);
        };
        put(w.learn, 0, size + 1, t.ink, true);
        cy += 6;
        for (const item of section.learn!) {
          if (paint) {
            ink.rect(x + margin + 1, cy + size * 0.35, size * 0.8, size * 0.8, { stroke: t.ink, width: 1 }, 2);
          }
          put(item, size * 1.7, size, t.body);
          cy += 5;
        }
        cy += 18;
        put(w.topics, 0, size + 1, t.ink, true);
        cy += 6;
        section.topics!.forEach((topic, i) => {
          const key = n + "." + (i + 1),
            page = String(anchors.get("topic:" + key) ?? "");
          if (paint) {
            ink.text(key, x + margin, cy - size * 0.08, size, t.ink, true);
            ink.text(page, x + margin + width - ink.width(page, size, true), cy - size * 0.08, size, t.ink, true);
          }
          put(topic, 30, size, t.body, false, 34);
          if (paint) ink.line(x + margin, cy + 2, x + margin + width, cy + 2, "#C4CCD8", 0.6);
          cy += 7;
        });
        // The chapter's own takeaways, as far as the page has room for them.
        let first = true;
        for (const key of section.keys ?? []) {
          const need = textHeight(wrap(ink, key, width - 18, size), size) + (first ? size * 4 : 5);
          if (cy + need > bottom - 12) break;
          if (first) {
            cy += 16;
            put(w.keys, 0, size + 1, t.ink, true);
            cy += 6;
            first = false;
          }
          if (paint) ink.circle(x + margin + 6, cy + size * 0.75, 2.6, { fill: t.accent });
          put(key, 18, size, t.body);
          cy += 5;
        }
        return cy;
      };
      let size = pt + 1.5;
      while (size > 8 && draw(size, false) > bottom - 8) size -= 0.5;
      if (draw(size, false) > bottom + 4) throw Error("Chapter opening does not fit");
      draw(size, true);
    });
  }

  for (const section of sections) {
    if (section.kind === "cover") full(section, () => cover(ink, book, t, face, W, H, bleed));
    else if (section.kind === "back") full(section, () => backCover(ink, book, t, face, W, H, bleed));
    else if (section.kind === "title") {
      const page = sheets.length,
        x = left(page);
      full(section, () => {
        const title = fit(ink, book.plan.title, room, H * 0.25, pt + 22);
        let y = H * 0.16;
        y = drawLines(ink, title.lines, x, y, title.pt, t.ink, true, "center", room) + 14;
        ink.line(x + room / 2 - 36, y, x + room / 2 + 36, y, t.accent, 3);
        const sub = fit(ink, book.plan.subtitle, room - 20, 80, pt + 2.5, false);
        y = drawLines(ink, sub.lines, x + 10, y + 16, sub.pt, t.body, false, "center", room - 20);
        const s = Math.min(150, bottom - 120 - y - 40);
        if (s > 60) motif(ink, book, x + room / 2 - s / 2, y + 28, s, t.ink, t.accent, "#FFFFFF");
        const centre = fit(ink, face.centre, room, 40, pt + 5);
        if (face.logo) ink.image(face.logo, x + room / 2 - 22, bottom - 104, 44);
        drawLines(ink, centre.lines, x, bottom - 52, centre.pt, t.ink, true, "center", room);
        ink.text(face.edition, x + (room - ink.width(face.edition, pt - 1)) / 2, bottom - 22, pt - 1, t.body);
      });
    } else if (section.kind === "imprint") {
      const page = sheets.length,
        x = left(page);
      full(section, () => {
        const title = fit(ink, section.title, room, 60, pt + 9);
        let y = drawLines(ink, title.lines, x, top, title.pt, t.ink, true) + 6;
        ink.rect(x, y, 46, 4, { fill: t.accent });
        y += 22;
        const steps = book.spec.kind === "mock" ? w.mockSteps : w.steps;
        steps.forEach((step, i) => {
          const lines = wrap(ink, step, room - 34, pt + 0.5);
          ink.circle(x + 10, y + pt * 0.8, 10, { fill: t.tint });
          ink.text(String(i + 1), x + 10 - ink.width(String(i + 1), pt - 1, true) / 2, y - 1, pt - 1, t.ink, true);
          y = drawLines(ink, lines, x + 32, y, pt + 0.5, t.body) + 12;
        });
        // A short guide to the three level marks used through the book.
        if (book.spec.kind !== "mock" && book.spec.questions) {
          y += 8;
          w.levels.forEach((label, level) => {
            for (let i = 0; i < 3; i++)
              ink.circle(x + 6 + i * 9, y + pt * 0.75, 3, { fill: i <= level ? t.ink : undefined, stroke: t.ink, width: 0.8 });
            ink.text(label, x + 40, y, pt, t.body);
            y += pt * 1.8;
          });
        }
        const honest = wrap(ink, w.honest, room, pt - 1);
        let fy = bottom - textHeight(honest, pt - 1) - 44;
        ink.line(x, fy - 10, x + room, fy - 10, "#C4CCD8", 0.7);
        ink.text(book.plan.title, x, fy, pt - 1, t.ink, true);
        ink.text(face.centre + "  ·  " + face.edition, x, fy + 15, pt - 1.5, t.body);
        drawLines(ink, honest, x, fy + 34, pt - 1, t.body);
      });
    } else if (section.kind === "contents") contents(section);
    else if (section.kind === "opener") opener(section);
    else flow(section);
  }

  const data: Buffer[] = [],
    previews: string[] = [];
  const done = new Promise<Buffer>((resolve, reject) =>
    ink.d
      .on("data", (b) => data.push(b))
      .on("end", () => resolve(Buffer.concat(data)))
      .on("error", reject),
  );
  const firstBody = sheets.findIndex((s) => s.section.kind === "body");
  const plain = (s: Sheet) => !["cover", "back"].includes(s.section.kind);
  for (const [i, sheet] of sheets.entries()) {
    const width = W + 2 * bleed,
      height = H + 2 * bleed;
    ink.d.addPage({ size: [width, height], margin: 0 });
    if (print)
      Object.assign(ink.d.page.dictionary.data, {
        TrimBox: [bleed, bleed, width - bleed, height - bleed],
        BleedBox: [0, 0, width, height],
      });
    const preview = options.previews && (i === 0 || i === firstBody);
    if (preview) ink.record();
    ink.d.save().translate(bleed, bleed);
    if (preview) ink.rect(0, 0, W, H, { fill: "#FFFFFF" });
    sheet.custom?.();
    const x = left(i),
      recto = i % 2 === 0;
    for (const item of sheet.items) item.piece.draw(item.x, item.y);
    if (sheet.notes) {
      ink.text(book.spec.hindi ? "मेरे नोट्स" : "My notes", x, sheet.notes.y, pt - 0.5, t.ink, true);
      for (let y = sheet.notes.y + 34; y <= sheet.notes.y + sheet.notes.h; y += 22)
        ink.line(x, y, x + room, y, "#B9C2CF", 0.6, 1.5);
    }
    // Running head and page number sit on the outer side of the spread.
    if (plain(sheet) && !["title", "opener"].includes(sheet.section.kind)) {
      const outside = (s: string, y: number, size: number, bold: boolean) =>
        ink.text(s, recto ? x + room - ink.width(s, size, bold) : x, y, size, t.ink, bold);
      if (sheet.section.kind !== "imprint") {
        const running = sheet.section.kind === "body" ? sheet.section.title : book.plan.title;
        const head = typeset(running);
        let size = pt - 2;
        while (ink.width(head, size, true) > room - 30 && size > 6) size -= 0.5;
        outside(head, top - 30, size, true);
        ink.line(x, top - 12, x + room, top - 12, "#C4CCD8", 0.6);
      }
      outside(String(i + 1), bottom + 16, pt + 0.5, true);
    } else if (sheet.section.kind === "opener") {
      const n = String(i + 1);
      ink.text(n, recto ? x + room - ink.width(n, pt, true) : x, bottom + 16, pt, t.ink, true);
    }
    ink.d.restore();
    if (preview) previews.push(ink.take(W, H));
  }
  ink.d.end();
  const bytes = await done;
  const parsed = await extractPdfText(bytes);
  if (parsed.pageCount !== sheets.length || !bytes.includes(Buffer.from("/FontFile2")))
    throw Error("PDF page or embedded font check failed");
  const squash = (s: string) => s.replace(/[^a-z0-9.]/gi, "").toLowerCase();
  const fill: number[] = [];
  for (const [i, sheet] of sheets.entries()) {
    const text = squash(parsed.pages[i]);
    if (!book.spec.hindi && parsed.pages[i].trim().length < 12) throw Error("Empty page " + (i + 1));
    for (const { piece } of sheet.items) {
      // Fractions print stacked, and Devanagari does not extract in reading order.
      if (piece.mark && !/[/^*]|[^\x20-\x7e]/.test(piece.mark) && !text.includes(squash(piece.mark)))
        throw Error("Missing from page " + (i + 1) + ": " + piece.mark.slice(0, 40));
    }
    if (sheet.items.some((p) => p.y + p.piece.h > bottom + 1)) throw Error("Text runs past page " + (i + 1));
    if (["body", "key", "summary", "sources"].includes(sheet.section.kind))
      fill.push(
        sheet.notes ? 1 : Math.max(0, ...sheet.items.map((p) => (p.y + p.piece.h - top) / (bottom - top))),
      );
  }
  return { bytes, previews, pages: sheets.length, fill };
}
