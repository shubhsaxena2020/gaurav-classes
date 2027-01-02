import { extractPdfText } from "../../testgen/extract";
import type { Book } from "./author";
import { backCover, cover, fit, motif, type Face } from "./covers";
import { Ink } from "./ink";
import { words, type Section } from "./layout";
import { drawLines, textHeight, typeset, wrap } from "./math";
import { compile, type Piece, type Style } from "./pieces";
import { theme } from "./themes";

type Placed = { piece: Piece; x: number; y: number };
/** low: the foot of what is on a flowing page */
type Sheet = { section: Section; items: Placed[]; custom?: () => void; ended?: boolean; low?: number; notes?: { y: number; h: number } };
export type Printed = {
  bytes: Buffer;
  previews: string[];
  pages: number;
  /** share of the text area used on each flowing page, in page order, with the page number */
  /** end: the last page of a chapter or of the book, which may stop early */
  fill: { page: number; share: number; end?: boolean }[];
  /** what the program found wrong with the pages: split blocks, a passage printed twice */
  faults: string[];
};

const mm = 72 / 25.4;

/** No solved example, question or shared text may stand on two pages. */
function split(sheets: Sheet[]) {
  const owner = new Map<object, Set<string>>();
  sheets.forEach((sheet, page) =>
    sheet.items.forEach(({ piece, x }) => {
      if (!piece.block) return;
      // Every strip of one block stands on the same page, in the same column; a carried example has two parts.
      const key = piece.second ?? piece.block;
      (owner.get(key) ?? owner.set(key, new Set()).get(key)!).add(page + ":" + Math.round(x / 50));
    }),
  );
  return [...owner].filter(([, places]) => places.size > 1).map(([block]) => "A " + (block as { t: string }).t + " is split");
}

export async function printBook(
  book: Book,
  sections: Section[],
  face: Face,
  options: { print?: boolean; previews?: boolean; size?: "A4" | "A5"; notes?: boolean } = {},
): Promise<Printed> {
  const size = options.size ?? book.spec.size,
    print = !!options.print,
    t = theme(book.spec),
    w = words(book.spec.hindi);
  const W = (size === "A4" ? 210 : 148) * mm,
    H = (size === "A4" ? 297 : 210) * mm,
    bleed = print ? 3 * mm : 0,
    // Outside the bleed of the press copy, room for the crop marks.
    slug = print ? 5 * mm : 0;
  const pt = size === "A4" ? 11.5 : 10.8,
    // The copy for the press moves the text away from the spine without narrowing it, so its pages break the same.
    binding = print ? 12 : 6,
    inner = (size === "A4" ? 52 : 38) + binding,
    outer = (size === "A4" ? 44 : 32) + 12 - binding,
    top = size === "A4" ? 64 : 52,
    bottom = H - (size === "A4" ? 56 : 44);
  const room = W - inner - outer,
    gutter = size === "A4" ? 24 : 16;
  const ink = new Ink({ title: book.plan.title, author: face.centre });
  const style: Style = { ink, t, pt, hindi: book.spec.hindi };
  const sheets: Sheet[] = [],
    anchors = new Map<string, number>();
  const left = (page: number) => (page % 2 === 0 ? inner : outer);

  function flow(section: Section) {
    // A chapter, the key or the summary starts on the page in hand while that page is less than 60% used.
    const last = sheets.at(-1);
    const carry = last && !last.custom && last.low !== undefined && last.low - top < (bottom - top) * 0.6;
    let sheet: Sheet = carry ? last : { section, items: [] };
    if (!carry) {
      if (last) last.ended = true;
      sheets.push(sheet);
    }
    let y = carry ? last.low! + 20 : top,
      startY = y,
      low = y,
      col = 0,
      cols = 1,
      /** where the column in hand begins among the page's items */
      from = sheet.items.length;
    const key = section.kind + (section.chapter ?? "");
    if (!anchors.has(key)) anchors.set(key, sheets.length);
    /** The line between two columns, drawn on every page a two-column group reaches. */
    const divide = () => {
      if (cols !== 2 || t.family !== "exam" || low <= startY) return;
      const x = left(sheets.length - 1) + room / 2,
        to = low;
      sheet.items.push({ x, y: startY, piece: { h: 0, gap: 0, draw: (px, py) => ink.line(px, py + 6, px, to, "#C4CCD8", 0.7) } });
    };
    /** A block that moved over leaves room: it goes between the blocks that stayed, not to the foot. */
    const spread = (columns: Placed[][]) => {
      const measured = columns.map((column) => {
        let foot = column.length ? column[0].y + column[0].piece.h : 0;
        const breaks: { y: number; most: number; easy: number }[] = [];
        for (const p of column.slice(1)) {
          // Paragraphs look loose when pulled apart; boxes and questions take more.
          if (p.y > foot + 0.5) breaks.push({ y: p.y, most: pt * (p.piece.text ? 0.8 : cols > 1 ? 2 : 2.6), easy: pt * (p.piece.text ? 0.8 : 1.6) });
          foot = Math.max(foot, p.y + p.piece.h);
        }
        return { column, foot, breaks };
      });
      // Two columns are opened out no further than they need to end level with one another.
      const level = Math.max(
        ...measured.map(({ foot, breaks }) => foot + breaks.reduce((a, b) => a + Math.min((bottom - foot) / breaks.length, b.easy), 0)),
      );
      const target = cols > 1 ? level : bottom;
      for (const { column, foot, breaks } of measured) {
        const share = (target - foot) / breaks.length;
        if (!breaks.length || share <= 0) continue;
        const added = (above: number) => breaks.reduce((a, b) => a + (b.y <= above ? Math.min(share, b.most) : 0), 0);
        for (const p of column) p.y += added(p.y);
        low = Math.max(low, foot + added(Infinity));
      }
    };
    /** The columns of this page that wait for the last one before they are opened out. */
    let waiting: Placed[][] = [];
    const stretch = () => {
      const column = sheet.items.slice(from).filter((p) => p.piece.h > 0).sort((a, b) => a.y - b.y);
      from = sheet.items.length;
      if (col + 1 < cols) {
        waiting.push(column);
        return;
      }
      spread([...waiting, column]);
      waiting = [];
    };
    const advance = () => {
      // Nothing of this section went on the page it was offered: that page ends the one before.
      if (carry && sheet === last && sheet.items.length === from) {
        sheet.ended = true;
        // Contents that stand alone after all have room for the instructions a tight fit left out.
        if (sheet.section.kind === "contents" && book.fit?.lean && book.spec.kind !== "mock") addHowTo(sheet);
      }
      stretch();
      if (col + 1 < cols) {
        col++;
        y = startY;
        return;
      }
      divide();
      sheet.low = low;
      sheet = { section, items: [] };
      sheets.push(sheet);
      col = 0;
      from = 0;
      y = startY = low = top;
    };
    const head = (title: string) => {
      const size = pt + 9,
        lines = wrap(ink, title, room, size, true),
        h = textHeight(lines, size) + 12;
      // A heading is never left at the foot of a page.
      if (y + h + 120 > bottom) advance();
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
      anchors.set(key, sheets.length);
      y += h;
      startY = low = y;
    };
    if (section.kind !== "body") head(section.title);
    const queue = [...(section.groups ?? [])];
    for (let g = 0; g < queue.length; g++) {
      const group = queue[g];
      cols = group.cols;
      // A little air under a heading before the columns open.
      y = startY = low = low + (cols > 1 && low > top ? 8 : 0);
      col = 0;
      if (cols > 1) from = sheet.items.length;
      waiting = [];
      let evened = false;
      const width = (room - gutter * (cols - 1)) / cols;
      const pieces = group.blocks.flatMap((b) => compile(style, b, width));
      const tall = (list: Piece[]) => list.reduce((a, p, j) => a + p.h + (j ? p.gap : 0), 0);
      const chains: Piece[][] = [];
      for (let i = 0; i < pieces.length; ) {
        let end = i;
        while (pieces[end].keep && end + 1 < pieces.length) end++;
        const chain = pieces.slice(i, end + 1);
        const at = chain.findIndex((p) => p.carry);
        // A chain longer than a column goes as its two parts where it has them, and otherwise piece by piece.
        const parts = at >= 0 ? chain[at].carry!() : undefined;
        if (tall(chain) > bottom - top && parts) chains.push([...chain.slice(0, at + 1), parts.foot], [parts.head, ...chain.slice(at + 1)]);
        else if (tall(chain) > bottom - top) chains.push(...chain.map((p) => [p]));
        else chains.push(chain);
        i = end + 1;
      }
      // A section heading takes at least three lines of its lesson with it.
      for (let i = 0; i < chains.length; i++) {
        const at = chains[i].findIndex((p) => p.anchor?.startsWith("topic:"));
        while (at >= 0 && chains[i + 1] && tall(chains[i].slice(at + 1)) < pt * 4.5 && tall(chains[i]) + tall(chains[i + 1]) < (bottom - top) * 0.6)
          chains[i] = [...chains[i], ...chains.splice(i + 1, 1)[0]];
      }
      if (group.split) {
        const pair = [group.blocks.slice(0, group.split), group.blocks.slice(group.split)].map((bs) => bs.flatMap((b) => compile(style, b, width)));
        const high = Math.max(...pair.map(tall)),
          over = y + high > bottom;
        // A pair too tall to stand here, where moving it over would leave the page thin, goes one under the other.
        if (high > bottom - top || (over && y - top < (bottom - top) * 0.7)) {
          low -= low > top ? 8 : 0;
          queue.splice(g + 1, 0, { cols: 1, blocks: group.blocks });
          continue;
        }
        if (over) {
          col = cols - 1;
          advance();
        }
        for (const [at, list] of pair.entries()) {
          // Two boxes side by side end level: the shorter one's foot is drawn down to the other's.
          const foot = list.at(-1)!;
          if (foot.grows) list[list.length - 1] = { ...foot, h: foot.h + high - tall(list) };
          let py = y;
          for (const [i, piece] of list.entries()) {
            if (i) py += piece.gap;
            sheet.items.push({ piece, x: left(sheets.length - 1) + at * (width + gutter), y: py });
            if (piece.anchor) anchors.set(piece.anchor, sheets.length);
            py += piece.h;
            low = Math.max(low, py);
          }
        }
        divide();
        continue;
      }
      // What this group has put on the page in hand, for evening out its two columns.
      let here: Piece[][] = [];
      // No space above what opens a page or a column: both columns start level.
      const opens = () => y === top || (cols > 1 ? y === startY : false);
      const fits = (chain: Piece[]) => y + (opens() ? 0 : chain[0].gap) + tall(chain) + (chain[0].need ?? 0) <= bottom + 0.1;
      const put = (chain: Piece[]) => {
        here.push(chain);
        for (const piece of chain) {
          if (!opens()) y += piece.gap;
          const page = sheets.length - 1;
          sheet.items.push({ piece, x: left(page) + col * (width + gutter), y });
          if (piece.anchor) anchors.set(piece.anchor, page + 1);
          y += piece.h;
          low = Math.max(low, y);
        }
      };
      for (let i = 0; i < chains.length; i++) {
        let chain = chains[i];
        // A solved example that would leave the page thin gives it the question and takes its steps over.
        const at = chain.findIndex((p) => p.carry);
        const parts = at >= 0 ? chain[at].carry!() : undefined;
        if (parts && !fits(chain) && y - top < (bottom - top) * 0.7 && fits([...chain.slice(0, at + 1), parts.foot])) {
          put([...chain.slice(0, at + 1), parts.foot]);
          chain = [parts.head, ...chain.slice(at + 1)];
          advance();
          if (col === 0) here = [];
        }
        if (!fits(chain) && y > top) {
          // A small box or picture from further on may fill the foot of the page first.
          if (cols === 1 && y - top < (bottom - top) * 0.8)
            for (let j = i + 1; j < Math.min(chains.length, i + 6); j++) {
              // Only within the topic: nothing jumps over the next heading.
              if (chains[j][0].anchor) break;
              if (chains[j][0].float && fits(chains[j])) put(...(chains.splice(j--, 1) as [Piece[]]));
            }
          advance();
          if (col === 0) here = [];
          if (!fits(chain) && y > top) {
            cols = group.cols;
            col = cols - 1;
            advance();
            here = [];
          }
          if (y + tall(chain) > bottom + 0.1) throw Error("A block is taller than the page");
        }
        put(chain);
      }
      // Questions that are kept together only to avoid a lone one may still stand in the two columns side by side.
      if (cols === 2 && here.length === 1) {
        const units: Piece[][] = [];
        const unit: Piece[] = [];
        // Strips of one block (a solved example) are one unit.
        for (const [i, piece] of here[0].entries()) {
          unit.push(piece);
          if (piece.block && here[0][i + 1]?.block !== piece.block) units.push(unit.splice(0));
        }
        if (unit.length) units.push(unit);
        here = units;
      }
      if (cols === 2 && here.length > 1) {
        // The last page of a two-column run: both columns end at about the same height.
        const count = here.reduce((a, c) => a + c.length, 0);
        const moved = sheet.items.splice(sheet.items.length - count, count);
        const total = here.reduce((a, c) => a + tall(c) + c[0].gap, 0);
        let limit = startY + total / 2;
        for (; ; limit += 6) {
          let cy = startY,
            c = 0;
          const done = here.every((chain) => {
            const h = tall(chain),
              gap = cy === startY ? 0 : chain[0].gap;
            if (cy + gap + h > limit && cy > startY) {
              if (c++) return false;
              cy = startY;
            }
            cy += (cy === startY ? 0 : chain[0].gap) + h;
            return cy <= limit + 0.1 || limit >= bottom;
          });
          if (done || limit >= bottom) break;
        }
        if (limit >= bottom) sheet.items.push(...moved);
        else {
          evened = true;
          col = 0;
          y = startY;
          low = startY;
          for (const chain of here) {
            if (y + (opens() ? 0 : chain[0].gap) + tall(chain) > limit + 0.1 && y > startY && col === 0) {
              col = 1;
              y = startY;
            }
            for (const piece of chain) {
              if (!opens()) y += piece.gap;
              const page = sheets.length - 1;
              sheet.items.push({ piece, x: left(page) + col * (width + gutter), y });
              y += piece.h;
              low = Math.max(low, y);
            }
          }
        }
      }
      // The last page of the run, where the columns were not set again.
      if (!evened) spread(waiting);
      divide();
    }
    sheet.low = low;
  }

  const full = (section: Section, draw: () => void) => sheets.push({ section, items: [], custom: draw });

  function contents(section: Section) {
    const entries: { label: string; key: string; sub?: string }[] = [];
    for (const s of sections) {
      if (s.kind === "body" && s.chapter !== undefined) {
        const c = s.chapter;
        entries.push({ label: s.title, key: "chapter" + c, sub: w.chapter + " " + (c + 1) });
        // A chapter of one lesson is listed once.
        const topics = book.plan.chapters[c].topics;
        if (topics.length > 1) topics.forEach((topic, i) => entries.push({ label: topic, key: "topic:" + (c + 1) + "." + (i + 1) }));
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
        gap: main ? 9 : 1,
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
    // How to use the book sits under the contents, so neither leaves a page half empty.
    if (book.spec.kind !== "mock" && !book.fit?.lean) pieces.push(...howTo());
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
      let need = pieces[i].h + pieces[i].gap;
      for (let j = i; pieces[j].keep && j + 1 < pieces.length; j++) need += pieces[j + 1].h + pieces[j + 1].gap + 1;
      if (y + need > bottom) {
        sheet = { section, items: [] };
        sheets.push(sheet);
        y = top;
      } else y += pieces[i].gap;
      sheet.items.push({ piece: pieces[i], x: left(sheets.length - 1), y });
      y += pieces[i].h;
    }
    sheet.low = y;
  }

  function addHowTo(sheet: Sheet) {
    const pieces = howTo();
    if (sheet.low! + pieces.reduce((a, p) => a + p.gap + p.h, 0) > bottom) return;
    for (const piece of pieces) {
      sheet.low! += piece.gap;
      sheet.items.push({ piece, x: left(sheets.indexOf(sheet)), y: sheet.low! });
      sheet.low! += piece.h;
    }
  }

  function howTo(): Piece[] {
    // The instructions and the key to the level marks are read together.
    const steps = compile(style, { t: "list", mark: "num", items: w.steps }, room).map((p): Piece => ({ ...p, keep: true }));
    const title: Piece = {
      h: pt * 2.4,
      gap: 14,
      keep: true,
      draw(x, y) {
        ink.text(w.how, x, y, pt + 2, t.ink, true);
        ink.line(x, y + pt * 2.1, x + room, y + pt * 2.1, t.accent, 1.2);
      },
    };
    // The three level marks used through the book.
    const marks: Piece[] = book.spec.questions
      ? w.levels.map((label, level) => ({
          h: pt * 1.5,
          gap: level ? 0 : 6,
          keep: level < 2,
          draw(x, y) {
            for (let i = 0; i < 3; i++)
              ink.circle(x + 6 + i * 9, y + pt * 0.75, 3, { fill: i <= level ? t.ink : undefined, stroke: t.ink, width: 0.8 });
            ink.text(label, x + 40, y, pt, t.body);
          },
        }))
      : [];
    return [title, ...steps, ...marks];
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
        const all = book.parts.flatMap((p) => p.accepted);
        const honest = wrap(ink, w.honest(all.filter((q) => q.proof === "code").length, all.length), room, pt - 2);
        const foot = bottom - textHeight(honest, pt - 2);
        drawLines(ink, honest, x, foot, pt - 2, t.body, false, "center", room);
        const s = Math.min(150, foot - 130 - y - 40);
        if (s > 60) motif(ink, book, x + room / 2 - s / 2, y + 28, s, t.ink, t.accent, "#FFFFFF");
        const centre = fit(ink, face.centre, room, 40, pt + 5);
        if (face.logo) ink.image(face.logo, x + room / 2 - 22, foot - 112, 44);
        drawLines(ink, centre.lines, x, foot - 60, centre.pt, t.ink, true, "center", room);
        ink.text(face.edition, x + (room - ink.width(face.edition, pt - 1)) / 2, foot - 30, pt - 1, t.body);
      });
    } else if (section.kind === "contents") contents(section);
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
  // The last flowing page may end early; ruled lines make the space the student's.
  const end = sheets.findLast((s) => !s.custom);
  if (end?.low !== undefined && ["body", "key", "summary"].includes(end.section.kind) && bottom - end.low > (bottom - top) * 0.4)
    end.notes = { y: end.low + 18, h: bottom - end.low - 18 };
  if (options.notes) {
    const back = sheets.findIndex((s) => s.section.kind === "back");
    if (back >= 0) sheets.splice(back, 0, { section: { kind: "summary", title: book.plan.title }, items: [], notes: { y: top, h: bottom - top } });
  }
  // A printer folds sheets of four pages: the press copy is filled up with ruled pages before the back cover.
  if (print) {
    const back = sheets.findIndex((s) => s.section.kind === "back");
    const blank = (): Sheet => ({ section: { kind: "summary", title: book.plan.title }, items: [], notes: { y: top, h: bottom - top } });
    while (back >= 0 && sheets.length % 4) sheets.splice(sheets.findIndex((s) => s.section.kind === "back"), 0, blank());
  }
  const plain = (s: Sheet) => !["cover", "back"].includes(s.section.kind);
  for (const [i, sheet] of sheets.entries()) {
    const edge = bleed + slug,
      width = W + 2 * edge,
      height = H + 2 * edge;
    ink.d.addPage({ size: [width, height], margin: 0 });
    if (print) {
      Object.assign(ink.d.page.dictionary.data, {
        TrimBox: [edge, edge, width - edge, height - edge],
        BleedBox: [slug, slug, width - slug, height - slug],
      });
      for (const x of [edge, width - edge])
        for (const y of [edge, height - edge]) {
          const out = (at: number, size: number) => (at === edge ? [0, slug] : [size - slug, size]);
          const [x0, x1] = out(x, width),
            [y0, y1] = out(y, height);
          ink.line(x0, y, x1, y, "#000000", 0.4);
          ink.line(x, y0, x, y1, "#000000", 0.4);
        }
    }
    const preview = options.previews && (i === 0 || i === firstBody);
    if (preview) ink.record();
    ink.d.save();
    if (print) ink.d.rect(slug, slug, width - 2 * slug, height - 2 * slug).clip();
    ink.d.translate(edge, edge);
    if (preview) ink.rect(0, 0, W, H, { fill: "#FFFFFF" });
    sheet.custom?.();
    const x = left(i),
      recto = i % 2 === 0;
    for (const item of sheet.items) item.piece.draw(item.x, item.y);
    if (sheet.notes) {
      ink.text(book.spec.kind === "mock" ? (book.spec.hindi ? "रफ़ कार्य" : "Rough work") : book.spec.hindi ? "मेरे नोट्स" : "My notes", x, sheet.notes.y, pt - 0.5, t.ink, true);
      for (let y = sheet.notes.y + 34; y <= sheet.notes.y + sheet.notes.h; y += 22)
        ink.line(x, y, x + room, y, "#B9C2CF", 0.6, 1.5);
    }
    // Running head and page number sit on the outer side of the spread.
    if (plain(sheet) && sheet.section.kind !== "title") {
      const outside = (s: string, y: number, size: number, bold: boolean) =>
        ink.text(s, recto ? x + room - ink.width(s, size, bold) : x, y, size, t.ink, bold);
      const running = sheet.section.kind === "body" ? sheet.section.title : book.plan.title;
      const head = typeset(running);
      let size = pt - 2;
      while (ink.width(head, size, true) > room - 30 && size > 6) size -= 0.5;
      outside(head, top - 30, size, true);
      ink.line(x, top - 12, x + room, top - 12, "#C4CCD8", 0.6);
      outside(String(i + 1), bottom + 16, pt + 0.5, true);
    }
    ink.d.restore();
    if (preview) previews.push(ink.take(W, H));
  }
  ink.d.end();
  const bytes = await done;
  // Every page of the program's own book is read back; the limits for an upload would stop at 120.
  const parsed = await extractPdfText(bytes, { hardMaxPages: 600, maxPages: 600, maxChars: 5_000_000, timeoutMs: 120_000 });
  if (parsed.pageCount !== sheets.length || !bytes.includes(Buffer.from("/FontFile2")))
    throw Error("PDF page or embedded font check failed");
  const squash = (s: string) => s.replace(/[^a-z0-9.]/gi, "").toLowerCase();
  const fill: Printed["fill"] = [],
    faults: string[] = [];
  for (const [i, sheet] of sheets.entries()) {
    const text = squash(parsed.pages[i]);
    if (!book.spec.hindi && parsed.pages[i].trim().length < 12) throw Error("Empty page " + (i + 1));
    for (const { piece } of sheet.items) {
      // Fractions print stacked, and Devanagari does not extract in reading order.
      if (piece.mark && !/[/^*]|[^\x20-\x7e]/.test(piece.mark) && !text.includes(squash(piece.mark)))
        throw Error("Missing from page " + (i + 1) + ": " + piece.mark.slice(0, 40));
    }
    if (sheet.items.some((p) => p.y + p.piece.h > bottom + 1)) throw Error("Text runs past page " + (i + 1));
    // The one page of ruled space at the end is a deliberate notes page.
    if (!sheet.custom && !sheet.notes)
      fill.push({
        page: i + 1,
        share: Math.max(0, ...sheet.items.map((p) => (p.y + p.piece.h - top) / (bottom - top))),
        ...(sheet.ended || sheet === end ? { end: true } : {}),
      });
  }
  return { bytes, previews, pages: sheets.length, fill, faults: [...faults, ...split(sheets)] };
}
