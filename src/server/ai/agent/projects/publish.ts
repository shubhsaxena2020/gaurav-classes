import { Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";
import { strToU8, unzipSync, zipSync } from "fflate";
import sharp from "sharp";
import { generate, type Book } from "./author";
import type { Face } from "./covers";
import { drawFigure, type Figure } from "./figures";
import { Ink } from "./ink";
import { checkingReport, compose, words, type Block, type Section } from "./layout";
import { typeset } from "./math";
import { printBook } from "./pdf";
import { theme } from "./themes";

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const LETTERS = "ABCD";
const choices = (list: string[]) => list.map((o, i) => "(" + LETTERS[i] + ") " + o);
const WIDTH = 330;

/** Figures for the reflowable editions: the same drawing as the page, as a picture of its own. */
function pictures(book: Book, sections: Section[]) {
  const scratch = new Ink({ title: "figures", author: "figures" });
  scratch.d.addPage();
  const t = theme(book.spec);
  const out = new Map<Figure, { svg: string; h: number }>();
  for (const s of sections)
    for (const b of s.groups?.flatMap((g) => g.blocks) ?? [])
      if (b.t === "figure") {
        scratch.record();
        const h = drawFigure(scratch, b.figure, 6, 6, WIDTH, t) + 12;
        out.set(b.figure, { svg: scratch.take(WIDTH + 12, h), h });
      }
  scratch.d.end();
  return out;
}

/** One block as lines of plain text, each marked when it should stand out. */
function flat(block: Block, book: Book): { text: string; bold?: boolean; heading?: boolean }[] {
  const w = words(book.spec.hindi);
  const line = (text: string, bold = false) => ({ text: typeset(text), bold });
  switch (block.t) {
    case "chapter":
      return [line(w.learn, true), ...block.learn.map((s) => line("• " + s))];
    case "passage":
      return [line(block.label, true), line(block.text)];
    case "topic":
      return [{ ...line(block.n + "  " + block.text, true), heading: true }];
    case "head":
      return [{ ...line(block.text, true), heading: true }];
    case "p":
      return [line(block.text)];
    case "list":
      return block.items.map((s, i) => line((block.mark === "num" ? i + 1 + ". " : "• ") + s));
    case "box":
      return [line(block.label, true), ...block.lines.map((s) => line(s))];
    case "example":
      return [
        line(block.label + " · " + w.levels[block.level - 1], true),
        line(block.question, true),
        ...choices(block.options).map((s) => line(s)),
        ...block.steps.map((s, i) => line(i + 1 + ". " + s)),
        line(block.answer, true),
      ];
    case "level":
      return [line(block.label, true)];
    case "mcq":
      return [line(block.n + ". " + block.question), ...choices(block.options).map((s) => line(s))];
    case "solution":
      return [line(block.n + ". " + block.answer, true), line(block.text)];
    default:
      return [];
  }
}

function epub(book: Book, sections: Section[], face: Face, art: Map<Figure, { svg: string; h: number }>, honest: string) {
  const lang = book.spec.hindi ? "hi" : "en",
    title = xml(book.plan.title),
    w = words(book.spec.hindi);
  const header = '<?xml version="1.0" encoding="utf-8"?>';
  const html = (body: string) =>
    strToU8(
      header +
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="' +
        lang +
        '"><head><title>' +
        title +
        '</title><link rel="stylesheet" type="text/css" href="book.css"/></head><body>' +
        body +
        "</body></html>",
    );
  const images: Record<string, Uint8Array> = {};
  const para = (s: { text: string; bold?: boolean; heading?: boolean }) => {
    const inner = xml(s.text).replaceAll("\n", "<br/>");
    return s.heading ? "<h2>" + inner + "</h2>" : "<p>" + (s.bold ? "<strong>" + inner + "</strong>" : inner) + "</p>";
  };
  const body = (b: Block) => {
    if (b.t === "figure") {
      const name = "f" + Object.keys(images).length + ".svg";
      images[name] = strToU8(art.get(b.figure)!.svg);
      return '<p class="figure"><img src="' + name + '" alt="Diagram"/></p>';
    }
    if (b.t === "grid") return "<p>" + b.entries.map(([n, l]) => n + " " + l).join(" · ") + "</p>";
    const inner = flat(b, book).map(para).join("");
    return ["box", "example", "mcq"].includes(b.t) ? '<div class="' + b.t + '">' + inner + "</div>" : inner;
  };
  const chapters = sections
    .filter((s) => s.groups || s.kind === "cover")
    .map((s, i) => {
      const name = s.kind === "cover" ? book.plan.title : s.title;
      const content =
        s.kind === "cover"
          ? "<p><strong>" + xml(face.centre) + "</strong></p><p>" + xml(book.plan.subtitle) + "</p>" +
            (book.spec.kind === "mock" ? "" : "<ol>" + w.steps.map((x) => "<li>" + xml(x) + "</li>").join("") + "</ol>") +
            "<p>" + xml(honest) + "</p>"
          : s.groups!.flatMap((g) => g.blocks.map(body)).join("");
      return { id: "p" + i, name: xml(name), content };
    });
  const manifest =
    chapters.map((c) => '<item id="' + c.id + '" href="' + c.id + '.xhtml" media-type="application/xhtml+xml"/>').join("") +
    Object.keys(images)
      .map((n) => '<item id="' + n.replace(".", "-") + '" href="' + n + '" media-type="image/svg+xml"/>')
      .join("") +
    '<item id="css" href="book.css" media-type="text/css"/>';
  const files = zipSync({
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(
      header +
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    "book.opf": strToU8(
      header +
        `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:${crypto.randomUUID()}</dc:identifier><dc:title>${title}</dc:title><dc:creator>${xml(face.centre)}</dc:creator><dc:language>${lang}</dc:language><meta property="dcterms:modified">${new Date().toISOString().split(".")[0]}Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${manifest}</manifest><spine>${chapters.map((c) => '<itemref idref="' + c.id + '"/>').join("")}</spine></package>`,
    ),
    "book.css": strToU8(
      "body{line-height:1.5}.box,.example{border-left:4px solid #556;padding:0 .8em;margin:1em 0;background:#f3f4f8}.mcq{margin:1em 0}.mcq p{margin:.2em 0}.figure img{max-width:100%}",
    ),
    "nav.xhtml": html(
      '<nav epub:type="toc"><h1>' +
        title +
        "</h1><ol>" +
        chapters.map((c) => '<li><a href="' + c.id + '.xhtml">' + c.name + "</a></li>").join("") +
        "</ol></nav>",
    ),
    ...images,
    ...Object.fromEntries(chapters.map((c) => [c.id + ".xhtml", html("<h1>" + c.name + "</h1>" + c.content)])),
  });
  if (!unzipSync(files)["book.opf"]) throw Error("Invalid EPUB");
  return Buffer.from(files);
}

async function word(book: Book, sections: Section[], face: Face, art: Map<Figure, { svg: string; h: number }>, honest: string) {
  const w = words(book.spec.hindi);
  const para = (s: { text: string; bold?: boolean; heading?: boolean }) =>
    new Paragraph({
      spacing: { after: s.heading ? 160 : 100 },
      ...(s.heading ? { heading: HeadingLevel.HEADING_2 } : {}),
      children: s.text.split("\n").map((text, j) => new TextRun({ text, break: j ? 1 : 0, bold: s.bold, size: 23 })),
    });
  const children: (Paragraph | Table)[] = [
    new Paragraph({ text: book.plan.title, heading: HeadingLevel.TITLE }),
    para({ text: book.plan.subtitle }),
    para({ text: face.centre, bold: true }),
    para({ text: honest }),
  ];
  for (const section of sections.filter((s) => s.groups)) {
    children.push(new Paragraph({ text: section.title, heading: HeadingLevel.HEADING_1, pageBreakBefore: true }));
    for (const b of section.groups!.flatMap((g) => g.blocks)) {
      if (b.t === "figure") {
        const { svg, h } = art.get(b.figure)!;
        children.push(
          new Paragraph({
            children: [
              new ImageRun({
                type: "png",
                data: await sharp(Buffer.from(svg), { density: 220 }).png().toBuffer(),
                transformation: { width: 420, height: Math.round((420 * h) / (WIDTH + 12)) },
              }),
            ],
          }),
        );
      } else if (b.t === "grid") {
        const rows: [number, string][][] = [];
        for (let i = 0; i < b.entries.length; i += 10) rows.push(b.entries.slice(i, i + 10));
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: rows.map(
              (row) =>
                new TableRow({
                  children: Array.from({ length: 10 }, (_, i) => {
                    return new TableCell({ children: [para({ text: row[i] ? row[i][0] + ". " + row[i][1] : "" })] });
                  }),
                }),
            ),
          }),
        );
      } else children.push(...flat(b, book).map(para));
    }
  }
  const bytes = await Packer.toBuffer(
    new Document({ creator: face.centre, title: book.plan.title, sections: [{ children }] }),
  );
  if (!unzipSync(bytes)["word/document.xml"]) throw Error("Invalid Word file");
  return bytes;
}

/** What is wrong with a printing: a page count off the order by more than one, and pages under 60% full. */
export function wrong(spec: Book["spec"], printed: { pages: number; fill: { share: number }[] }) {
  // A paper's length is its questions; only a book has an ordered number of pages.
  const off = spec.kind === "mock" ? 0 : Math.max(0, Math.abs(printed.pages - spec.pages) - 1);
  return off * 10 + printed.fill.reduce((a, f) => a + Math.max(0, 0.6 - f.share) * 10 + Number(f.share < 0.6), 0);
}

/**
 * Finds the number of examples and practice questions at which the book has the ordered length and no thin page.
 * Only questions the program writes can be added or taken away; a book of AI questions is printed as it is.
 */
export async function fitted(book: Book, face: Face): Promise<Book> {
  const ours = book.parts.some((p) => p.skills?.length);
  if (!ours || book.spec.kind === "mock") return book;
  const practice = book.parts.filter((p) => p.topic === undefined && p.skills?.length);
  const resize = (extra: number, examples: number) => {
    let left = extra;
    const counts = new Map(practice.map((p) => [p, p.count]));
    for (let i = 0; left && practice.length && i < 400; i++) {
      const p = practice[i % practice.length],
        next = counts.get(p)! + Math.sign(left);
      if (next < 2) continue;
      counts.set(p, next);
      left -= Math.sign(left);
    }
    const parts = book.parts.map((p) =>
      !p.skills?.length ? p : p.topic === undefined ? { ...p, count: counts.get(p)! } : { ...p, count: examples },
    );
    const questions = parts.filter((p) => p.topic === undefined).reduce((a, p) => a + p.count, 0);
    return generate({ ...book, spec: { ...book.spec, questions }, parts });
  };
  const examples = book.parts.find((p) => p.topic !== undefined && p.skills?.length)?.count ?? 0;
  const seen = new Set<string>();
  let best: { book: Book; score: number; extra: number } | undefined,
    extra = 0,
    count = examples;
  for (let attempt = 0; attempt < 24; attempt++) {
    const next = resize(extra, count);
    const { sections } = compose(next);
    const printed = await printBook(next, sections, face);
    // The copy for the press has a binding margin and so its own page breaks: both have to be right.
    const press = await printBook(next, sections, face, { print: true });
    seen.add(extra + ":" + count);
    const score = wrong(book.spec, printed) + wrong(book.spec, press);
    if (!best || score < best.score) best = { book: next, score, extra };
    if (!score) break;
    const short = book.spec.pages - printed.pages;
    // Far from the ordered length: jump by the pages missing; near it: try the neighbours.
    const tries: [number, number][] =
      Math.abs(short) > 1
        ? [[extra + short * 3, count], [extra + short * 2, count], [extra, count + Math.sign(short)], [extra + short, count]]
        : [1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6].flatMap((d): [number, number][] => [[best!.extra + d, examples], [best!.extra + d, examples + 1]]);
    const untried = tries.find(
      ([e, c]) => !seen.has(e + ":" + c) && c >= 2 && c <= 5 && (!examples || c >= 2) && book.spec.questions + e >= practice.length * 2 && book.spec.questions + e <= 200,
    );
    if (!untried) break;
    [extra, count] = untried;
  }
  return best!.book;
}

export async function publish(draft: Book, centre: string, logo?: string, now = new Date()) {  const face: Face = {
    centre,
    logo,
    edition: now.toLocaleDateString(draft.spec.hindi ? "hi-IN" : "en-IN", {
      month: "long",
      year: "numeric",
      timeZone: "Asia/Kolkata",
    }),
  };
  const book = await fitted(draft, face);
  const { sections, solutions, summary, checked, arithmetic, proved, honest } = compose(book);
  const main = await printBook(book, sections, face, { previews: true });
  const press = await printBook(book, sections, face, { print: true });
  const files: Record<string, Buffer> = {
    "book.pdf": main.bytes,
    "print.pdf": press.bytes,
  };
  if (solutions.length) files["solutions.pdf"] = (await printBook(book, solutions, face)).bytes;
  // The rules on one or two large sheets, for the classroom wall.
  if (summary) files["revision.pdf"] = (await printBook(book, [summary], face, { size: "A4" })).bytes;
  files["report.pdf"] = (await printBook(book, checkingReport(book), face, { size: "A4" })).bytes;
  for (const [i, s] of main.previews.entries()) files["preview" + i + ".svg"] = Buffer.from(s);
  const reflow = [...sections.filter((s) => s.kind !== "contents"), ...solutions];
  const art = pictures(book, reflow);
  files["book.epub"] = epub(book, reflow, face, art, honest);
  files["book.docx"] = await word(book, reflow, face, art, honest);
  return { files, book, pages: main.pages, fill: main.fill, press: press.fill, faults: main.faults, checked, arithmetic, proved };
}
