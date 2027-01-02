import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Tab,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ISectionOptions,
} from "docx";
import { strToU8, unzipSync, zipSync } from "fflate";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { generate, type Book, type Fit } from "./author";
import type { Face } from "./covers";
import { drawFigure, type Figure } from "./figures";
import { Ink } from "./ink";
import { checkingReport, compose, words, type Block, type Section } from "./layout";
import { typeset } from "./math";
import { printBook } from "./pdf";
import { theme } from "./themes";

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const LETTERS = "ABCD";
const choices = (list: string[]) => list.map((o, i) => "(" + LETTERS[i] + ") " + typeset(o));
const WIDTH = 330;
const font = (weight: string) => readFileSync(join(process.cwd(), "src/server/ai/agent/documents/Hind-" + weight + ".ttf"));

/** Figures of blocks, including those inside a worked example or a solution. */
const drawings = (b: Block): Figure[] => (b.t === "figure" ? [b.figure] : b.t === "example" || b.t === "solution" ? (b.figures ?? []) : []);
// Data printed with a question is always a table, which each edition writes as a table of its own.
type Art = Map<Figure, { svg: string; h: number }>;

/** Figures for the reflowable editions: the same drawing as the page, as a picture of its own. */
function pictures(book: Book, sections: Section[]) {
  const scratch = new Ink({ title: "figures", author: "figures" });
  scratch.d.addPage();
  const t = theme(book.spec);
  const out: Art = new Map();
  for (const s of sections)
    for (const figure of s.groups?.flatMap((g) => g.blocks.flatMap(drawings)) ?? []) {
      // A table is written as a table.
      if (figure.type === "table") continue;
      scratch.record();
      const h = drawFigure(scratch, figure, 6, 6, WIDTH, t) + 12;
      out.set(figure, { svg: scratch.take(WIDTH + 12, h), h });
    }
  scratch.d.end();
  return out;
}

/** One reflowable edition: what it is called and which sections it holds. */
type Edition = { title: string; sections: Section[]; cover: Buffer; front: string[]; how: boolean };
const sized = (n: number) => (n <= 11 ? 4 : n <= 28 ? 2 : 1);
const columns = (options: string[]) => sized(Math.max(...options.map((o) => o.length)));

/* ---------- EPUB ---------- */

function epub(book: Book, edition: Edition, face: Face, art: Art) {
  const lang = book.spec.hindi ? "hi" : "en",
    title = xml(edition.title),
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
  const p = (text: string, as = "") => "<p" + (as ? ' class="' + as + '"' : "") + ">" + xml(typeset(text)).replaceAll("\n", "<br/>") + "</p>";
  const table = (head: string[], rows: string[][]) =>
    "<table>" +
    (head.length ? "<thead><tr>" + head.map((c) => "<th>" + xml(typeset(c)) + "</th>").join("") + "</tr></thead>" : "") +
    "<tbody>" +
    rows.map((r) => "<tr>" + r.map((c) => "<td>" + xml(typeset(c)) + "</td>").join("") + "</tr>").join("") +
    "</tbody></table>";
  const figure = (f: Figure) => {
    if (f.type === "table") return table(f.head, f.rows);
    const name = "f" + Object.keys(images).length + ".svg";
    images[name] = strToU8(art.get(f)!.svg);
    return '<p class="figure"><img src="' + name + '" alt="Diagram"/></p>';
  };
  const list = (options: string[]) =>
    '<ul class="options c' + columns(options) + '">' + choices(options).map((o) => "<li>" + xml(o) + "</li>").join("") + "</ul>";
  const box = (as: string, inner: string) => '<div class="' + as + '">' + inner + "</div>";
  const body = (b: Block): string => {
    switch (b.t) {
      case "chapter":
        return p(w.learn, "label") + "<ul>" + b.learn.map((x) => "<li>" + xml(x) + "</li>").join("") + "</ul>";
      case "passage":
        return box("passage", p(b.label, "label") + p(b.text));
      case "topic":
        return "<h2>" + xml(b.n + "  " + b.text) + "</h2>";
      case "head":
        return "<h2>" + xml(b.text) + "</h2>";
      case "p":
        return p(b.text);
      case "list":
        return (b.mark === "num" ? "<ol>" : "<ul>") + b.items.map((x) => "<li>" + xml(typeset(x)) + "</li>").join("") + (b.mark === "num" ? "</ol>" : "</ul>");
      case "box":
        return box("box " + b.tone, p(b.label, "label") + b.lines.map((x) => p(x)).join(""));
      case "example":
        return box(
          "example",
          p(b.label + " · " + w.levels[b.level - 1], "label") +
            (b.rule ? p(b.rule, "rule") : "") +
            p(b.question, "q") +
            list(b.options) +
            "<ol>" + b.steps.map((x) => "<li>" + xml(typeset(x)) + "</li>").join("") + "</ol>" +
            (b.figures ?? []).map(figure).join("") +
            p(b.answer, "label"),
        );
      case "figure":
        return figure(b.figure);
      case "level":
        return p(b.label, "level");
      case "mcq":
        return box("mcq", p(b.n + ". " + b.question) + list(b.options));
      case "grid": {
        const rows: string[][] = [];
        for (let i = 0; i < b.entries.length; i += 5) rows.push(Array.from({ length: 5 }, (_, j) => (b.entries[i + j] ? b.entries[i + j][0] + ". " + b.entries[i + j][1] : "")));
        return table([], rows);
      }
      case "solution":
        return box("solution", p(b.n + ". " + b.answer, "label") + p(b.text) + (b.figures ?? []).map(figure).join(""));
    }
  };
  const how = edition.how ? "<h2>" + xml(w.how) + "</h2><ol>" + w.steps.map((x) => "<li>" + xml(x) + "</li>").join("") + "</ol>" : "";
  const chapters = [
    { name: edition.sections.some((x) => x.title === edition.title && x.groups) ? (book.spec.hindi ? "मुखपृष्ठ" : "Cover") : xml(edition.title), content: '<p class="cover"><img src="cover.png" alt="' + title + '"/></p>' + edition.front.map((x) => p(x)).join("") + how },
    ...edition.sections.filter((s) => s.groups).map((s) => ({ name: xml(s.title), content: "<h1>" + xml(s.title) + "</h1>" + s.groups!.flatMap((g) => g.blocks.map(body)).join("") })),
  ].map((c, i) => ({ ...c, id: "p" + i }));
  const manifest =
    chapters.map((c) => '<item id="' + c.id + '" href="' + c.id + '.xhtml" media-type="application/xhtml+xml"/>').join("") +
    Object.keys(images)
      .map((n) => '<item id="' + n.replace(".", "-") + '" href="' + n + '" media-type="image/svg+xml"/>')
      .join("") +
    '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>' +
    '<item id="regular" href="Hind-Regular.ttf" media-type="font/ttf"/><item id="semibold" href="Hind-SemiBold.ttf" media-type="font/ttf"/>' +
    '<item id="css" href="book.css" media-type="text/css"/>';
  const colour = theme(book.spec);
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
      '@font-face{font-family:Hind;src:url("Hind-Regular.ttf")}@font-face{font-family:Hind;font-weight:bold;src:url("Hind-SemiBold.ttf")}' +
        "body{font-family:Hind,sans-serif;line-height:1.5}h1,h2{color:" + colour.ink + ";line-height:1.25}h1{border-bottom:3px solid " + colour.accent + "}" +
        ".box,.example,.passage{border-left:4px solid " + colour.ink + ";padding:.2em .8em;margin:1em 0;background:" + colour.tint + "}.trap{border-color:#A3322B;background:#FCEDEB}" +
        ".label,.q{font-weight:bold}.level{font-weight:bold;background:" + colour.tint + ";padding:.1em .6em}.mcq,.solution{margin:1em 0;page-break-inside:avoid}.mcq p{margin:.2em 0}" +
        ".options{list-style:none;padding:0 0 0 1em;overflow:hidden}.options li{float:left;width:100%;box-sizing:border-box;padding-right:.6em}.options.c2 li{width:50%}.options.c4 li{width:25%}" +
        "table{border-collapse:collapse;margin:.8em auto}th,td{border:1px solid #9AA6B8;padding:.2em .7em}th{background:" + colour.tint + "}.figure img,.cover img{max-width:100%}.figure,.cover{text-align:center}",
    ),
    "nav.xhtml": html(
      '<nav epub:type="toc"><h1>' + xml(w.contents) + "</h1><ol>" + chapters.map((c) => '<li><a href="' + c.id + '.xhtml">' + c.name + "</a></li>").join("") + "</ol></nav>",
    ),
    "cover.png": new Uint8Array(edition.cover),
    "Hind-Regular.ttf": new Uint8Array(font("Regular")),
    "Hind-SemiBold.ttf": new Uint8Array(font("SemiBold")),
    ...images,
    ...Object.fromEntries(chapters.map((c) => [c.id + ".xhtml", html(c.content)])),
  });
  if (!unzipSync(files)["book.opf"]) throw Error("Invalid EPUB");
  return Buffer.from(files);
}

/* ---------- Word ---------- */

const hex = (colour: string) => colour.replace("#", "");

async function word(book: Book, edition: Edition, face: Face, art: Art) {
  const w = words(book.spec.hindi),
    t = theme(book.spec),
    a4 = book.spec.size === "A4";
  const page = { width: a4 ? 11906 : 8391, height: a4 ? 16838 : 11906 },
    margin = a4 ? 1020 : 794,
    width = page.width - 2 * margin,
    size = a4 ? 23 : 21;
  // Word measures pictures in pixels of 15 twentieths of a point.
  const pixels = Math.floor(width / 15);
  type Look = { bold?: boolean; color?: string; small?: boolean };
  type Keep = { keepNext?: boolean; indent?: number; hanging?: number; tabs?: number[]; after?: number; before?: number; center?: boolean };
  const p = (text: string, look: Look = {}, keep: Keep = {}) =>
    new Paragraph({
      keepNext: keep.keepNext,
      keepLines: true,
      spacing: { after: keep.after ?? 100, before: keep.before ?? 0 },
      ...(keep.indent ? { indent: { left: keep.indent, ...(keep.hanging ? { hanging: keep.hanging } : {}) } } : {}),
      ...(keep.tabs ? { tabStops: keep.tabs.map((position) => ({ type: "left" as const, position })) } : {}),
      ...(keep.center ? { alignment: AlignmentType.CENTER } : {}),
      // typeset() folds white space, so it works between the tabs, never across them.
      children: text.split("\n").map((line, i) => {
        const parts = line.split("\t").map(typeset);
        return new TextRun({ children: parts.flatMap((part, j) => (j ? [new Tab(), part] : [part])), break: i ? 1 : 0, bold: look.bold, color: look.color, size: look.small ? size - 2 : undefined });
      }),
    });
  const heading = (text: string, level: 1 | 2, before = false) =>
    new Paragraph({ text, heading: level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2, keepNext: true, ...(before ? { pageBreakBefore: true } : {}) });
  /** "n." or a bullet in the margin and the text beside it. */
  const hung = (mark: string, text: string, look: Look = {}, keep: Keep = {}) =>
    p(mark + "\t" + text, look, { indent: 400, hanging: 400, ...keep });
  const options = (list: string[], indent: number, more: boolean) => {
    const cols = columns(list),
      cells = choices(list),
      cell = Math.floor((width - indent - 200) / cols);
    return Array.from({ length: Math.ceil(4 / cols) }, (_, row) =>
      p(cells.slice(row * cols, (row + 1) * cols).join("\t"), {}, {
        indent,
        tabs: Array.from({ length: cols - 1 }, (_, i) => indent + cell * (i + 1)),
        keepNext: more || (row + 1) * cols < 4,
        after: 20,
      }),
    );
  };
  const edge = (color: string, sz = 4) => ({ style: BorderStyle.SINGLE, size: sz, color });
  const none = { style: BorderStyle.NONE, size: 0, color: "auto" };
  const gap = () => new Paragraph({ spacing: { after: 0 }, children: [] });
  /** A tinted box is a table of one cell, which moves to the next page as a whole. */
  const box = (fill: string, rail: string, children: (Paragraph | Table)[]) => [
    new Table({
      width: { size: width, type: WidthType.DXA },
      columnWidths: [width],
      borders: { top: none, bottom: none, right: none, left: edge(rail, 24), insideHorizontal: none, insideVertical: none },
      rows: [
        new TableRow({
          cantSplit: true,
          children: [new TableCell({ width: { size: width, type: WidthType.DXA }, shading: { fill, type: ShadingType.CLEAR, color: "auto" }, margins: { top: 100, bottom: 60, left: 160, right: 120 }, children })],
        }),
      ],
    }),
    gap(),
  ];
  const grid = (head: string[], rows: string[][]) => {
    const n = Math.max(head.length, ...rows.map((r) => r.length)),
      cell = Math.floor((width - 320) / n);
    const row = (values: string[], isHead: boolean) =>
      new TableRow({
        cantSplit: true,
        tableHeader: isHead,
        children: Array.from(
          { length: n },
          (_, i) =>
            new TableCell({
              width: { size: cell, type: WidthType.DXA },
              ...(isHead ? { shading: { fill: hex(t.tint), type: ShadingType.CLEAR, color: "auto" } } : {}),
              margins: { left: 80, right: 80 },
              children: [p(values[i] ?? "", { bold: isHead, small: true }, { center: true, after: 0, keepNext: true })],
            }),
        ),
      });
    return new Table({
      alignment: AlignmentType.CENTER,
      width: { size: cell * n, type: WidthType.DXA },
      columnWidths: Array.from({ length: n }, () => cell),
      rows: [...(head.length ? [row(head, true)] : []), ...rows.map((r) => row(r, false))],
    });
  };
  const image = (data: Buffer, w2: number, h: number) => new ImageRun({ type: "png", data, transformation: { width: w2, height: h } });
  const figure = async (f: Figure): Promise<(Paragraph | Table)[]> => {
    if (f.type === "table") return [grid(f.head, f.rows), gap()];
    const { svg, h } = art.get(f)!;
    const wide = Math.min(pixels - 60, 340);
    return [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 80 },
        children: [image(await sharp(Buffer.from(svg), { density: 220 }).png().toBuffer(), wide, Math.round((wide * h) / (WIDTH + 12)))],
      }),
    ];
  };
  const tint = hex(t.tint),
    ink = hex(t.ink);
  /** `hold` keeps a block with the one after it, so the last one never stands alone on a page. */
  const render = async (b: Block, hold = false): Promise<(Paragraph | Table)[]> => {
    switch (b.t) {
      case "chapter":
        return [p(w.learn, { bold: true, color: ink }, { keepNext: true }), ...b.learn.map((x, i) => hung("•", x, {}, { keepNext: i < b.learn.length - 1 }))];
      case "passage":
        return box(tint, ink, [p(b.label, { bold: true }), p(b.text)]);
      case "topic":
        return [heading(b.n + "  " + b.text, 2)];
      case "head":
        return [heading(b.text, 2)];
      case "p":
        return [p(b.text)];
      case "list":
        return b.items.map((x, i) => hung(b.mark === "num" ? i + 1 + "." : "•", x));
      case "box":
        return box(b.tone === "trap" ? "FCEDEB" : tint, b.tone === "trap" ? "A3322B" : ink, [
          p(b.label, { bold: true, color: ink }, { keepNext: true }),
          ...b.lines.map((x) => p(x, {}, { after: 60 })),
        ]);
      case "example": {
        const inside: (Paragraph | Table)[] = [
          p(b.label + " · " + w.levels[b.level - 1], { bold: true, color: ink }, { keepNext: true }),
          ...(b.rule ? [p(b.rule, { color: ink, small: true }, { keepNext: true })] : []),
          p(b.question, { bold: true }, { keepNext: true }),
          ...(b.data ? await figure(b.data) : []),
          ...options(b.options, 240, true),
          ...b.steps.map((x, i) => hung(i + 1 + ".", x, {}, { keepNext: true, after: 40 })),
        ];
        for (const f of b.figures ?? []) inside.push(...(await figure(f)));
        inside.push(p(b.answer, { bold: true, color: ink }, { before: 60 }));
        return box("F5F6FA", ink, inside);
      }
      case "figure":
        return figure(b.figure);
      case "level":
        return [p(b.label, { bold: true, color: ink }, { keepNext: true, before: 120 })];
      case "mcq":
        return [hung(b.n + ".", b.question, {}, { keepNext: true, before: 160, after: 40 }), ...(b.data ? await figure(b.data) : []), ...options(b.options, 400, !!b.keep)];
      case "grid": {
        const rows: string[][] = [];
        for (let i = 0; i < b.entries.length; i += 5) rows.push(Array.from({ length: 5 }, (_, j) => (b.entries[i + j] ? b.entries[i + j][0] + ". " + b.entries[i + j][1] : "")));
        return [grid([], rows), gap()];
      }
      case "solution": {
        const out: (Paragraph | Table)[] = [
          hung(b.n + ".", b.answer, { bold: true }, { keepNext: true, before: 120, after: 40 }),
          p(b.text, {}, { indent: 400, keepNext: hold || !!b.figures?.length }),
        ];
        for (const f of b.figures ?? []) out.push(...(await figure(f)));
        return out;
      }
    }
  };

  const meta = await sharp(edition.cover).metadata();
  // A little short of the page, so that the paragraph holding it cannot push a blank page after it.
  const coverHigh = Math.floor(page.height / 15) - 12,
    coverWide = Math.floor((coverHigh * meta.width!) / meta.height!);
  const listed = edition.sections.filter((s) => s.groups);
  // A paper has no contents to fill a page of its own: its few front lines head the first page.
  const short = listed.length < 2 && !edition.how;
  const front: (Paragraph | Table)[] = short && listed[0]?.title === edition.title ? [] : [p(edition.title, { bold: true, color: ink }, { center: true, after: 200 })];
  front.push(...edition.front.map((x) => p(x, { small: true }, { center: true })));
  if (listed.length > 1 || edition.how) {
    front.push(heading(w.contents, 2));
    for (const s of listed) {
      front.push(p(s.title, { bold: true }, { after: 40 }));
      const topics = s.groups!.flatMap((g) => g.blocks).filter((b) => b.t === "topic");
      if (topics.length > 1) for (const b of topics) front.push(p(b.n + "  " + b.text, {}, { indent: 400, after: 20 }));
    }
  }
  if (edition.how) front.push(heading(w.how, 2), ...w.steps.map((x, i) => hung(i + 1 + ".", x)));
  /** The rules at the end stand two to a row, as they do in print. */
  const pairs = (blocks: Extract<Block, { t: "box" }>[]) => {
    const half = Math.floor(width / 2),
      cell = (b?: Extract<Block, { t: "box" }>) =>
        new TableCell({
          width: { size: half, type: WidthType.DXA },
          ...(b ? { shading: { fill: tint, type: ShadingType.CLEAR, color: "auto" } } : {}),
          margins: { top: 80, bottom: 40, left: 120, right: 100 },
          children: b ? [p(b.label, { bold: true, color: ink }, { keepNext: true, after: 40 }), ...b.lines.map((x) => p(x, { small: true }, { after: 20 }))] : [gap()],
        });
    const white = { style: BorderStyle.SINGLE, size: 36, color: "FFFFFF" };
    return new Table({
      width: { size: half * 2, type: WidthType.DXA },
      columnWidths: [half, half],
      borders: { top: white, bottom: white, left: white, right: white, insideHorizontal: white, insideVertical: white },
      rows: Array.from({ length: Math.ceil(blocks.length / 2) }, (_, i) => new TableRow({ cantSplit: true, children: [cell(blocks[i * 2]), cell(blocks[i * 2 + 1])] })),
    });
  };
  const body: (Paragraph | Table)[] = [];
  for (const [i, section] of listed.entries()) {
    const blocks = section.groups!.flatMap((g) => g.blocks);
    // The first begins a page; a later chapter follows on, so that no page is left nearly empty.
    body.push(heading(section.title, 1, i === 0 && !short));
    const rules = blocks.filter((b) => b.t === "box");
    if (section.kind === "summary" && rules.length === blocks.length) body.push(pairs(rules), gap());
    else for (const [j, b] of blocks.entries()) body.push(...(await render(b, j === blocks.length - 2)));
  }
  const running = new Header({
    children: [new Paragraph({ alignment: AlignmentType.RIGHT, border: { bottom: edge("C4CCD8") }, children: [new TextRun({ text: edition.title, size: size - 4, color: ink, bold: true })] })],
  });
  const number = new Footer({
    children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], size: size - 2, color: ink })] })],
  });
  const sections: ISectionOptions[] = [
    {
      properties: { page: { size: page, margin: { top: 0, bottom: 0, left: 0, right: 0, header: 0, footer: 0 } } },
      children: [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 0 }, children: [image(edition.cover, coverWide, coverHigh)] })],
    },
    {
      properties: { page: { size: page, margin: { top: margin + 200, bottom: margin, left: margin, right: margin, header: 400, footer: 400 } } },
      headers: { default: running },
      footers: { default: number },
      children: [...front, ...body],
    },
  ];
  const family = { ascii: "Hind", cs: "Hind", eastAsia: "Hind", hAnsi: "Hind" };
  const bytes = await Packer.toBuffer(
    new Document({
      creator: face.centre,
      title: edition.title,
      fonts: [{ name: "Hind", data: font("Regular"), bold: font("SemiBold") }],
      styles: {
        default: {
          document: { run: { font: family, size, language: { value: book.spec.hindi ? "hi-IN" : "en-IN", bidirectional: "hi-IN" } } },
          heading1: { run: { font: family, size: size + 10, bold: true, color: ink }, paragraph: { spacing: { before: 240, after: 160 }, border: { bottom: edge(hex(t.accent), 18) } } },
          heading2: { run: { font: family, size: size + 4, bold: true, color: ink }, paragraph: { spacing: { before: 200, after: 120 } } },
        },
      },
      sections,
    }),
  );
  if (!unzipSync(bytes)["word/document.xml"]) throw Error("Invalid Word file");
  return bytes;
}

/* ---------- Publishing ---------- */

/** What is wrong with a printing: pages off the order by more than one, and pages under 85% full before a chapter ends. */
export function wrong(spec: Book["spec"], printed: { pages: number; fill: { share: number; end?: boolean }[]; faults?: string[] }) {
  const off = Math.max(0, Math.abs(printed.pages - spec.pages) - 1);
  return off * 100 + (printed.faults?.length ?? 0) * 50 + printed.fill.reduce((a, f) => a + (f.end || f.share >= 0.85 ? 0 : 1 + (0.85 - f.share) * 10), 0);
}

/** The settings from the tightest to the roomiest. None shrinks the type or changes the number of questions. */
// Each is tried with a ruled line under the practice questions too: that moves the page breaks a little.
const TIGHT: Fit[] = [
  { per: 2, short: true, lean: true },
  { per: 2, short: true },
  { per: 3, short: true, lean: true },
  { per: 3, short: true },
  { per: 3, lean: true },
  { per: 3 },
  { per: 4, lean: true },
  { short: true, lean: true },
  { short: true },
  { lean: true },
].flatMap((fit) => [fit, { ...fit, space: 1 }]);
const ROOMY: Fit[] = [
  ...[1, 2, 3].map((space) => ({ space })),
  ...[1, 2, 3, 4, 5, 6].flatMap((extra) => [{ extra }, { extra, space: 1 }, { extra, space: 2 }, { extra, space: 4 }]),
  ...[6, 8, 10, 12].map((space) => ({ extra: 6, space })),
];
const PAPER: Fit[] = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12].map((space) => ({ space }));

/** "1 page" and "1 question", with the verb that goes with one. */
const singular = (s: string) =>
  s
    .replace(/(?<![\d,])\b1 (question|page)s\b/g, "1 $1")
    .replace(/(?<![\d,])1 (प्रश्न|पृष्ठ)ों/g, "1 $1")
    .replace(/^1 question on these topics do not (fit|fill)(.*?): they (need|come)/, "1 question on these topics does not $1$2: it $3s")
    .replace(/^1 प्रश्न (.*?) नहीं आ सकते/, "1 प्रश्न $1 नहीं आ सकता");

/** The nearest two orders that do fit, said from the pages that were measured. */
export class CannotFit extends Error {
  constructor(
    spec: Book["spec"],
    readonly pages: number,
    readonly questions: number | null,
    /** the other order that does fit, where the ordered pages take no number of questions or no number fills them */
    readonly other?: { questions: number; pages: number },
  ) {
    const hi = spec.hindi,
      short = pages > spec.pages,
      // No book may be ordered longer than this, so a longer one is never suggested.
      tooLong = pages > 120;
    super(singular(
      short
        ? hi
          ? `${spec.questions} प्रश्न ${spec.pages} पृष्ठों में नहीं आ सकते: कम से कम ${pages} पृष्ठ लगते हैं।` +
              (tooLong
                ? questions === null
                  ? ` विषय घटाएँ।`
                  : ` ${spec.pages} पृष्ठों में ${questions} प्रश्न माँगें।`
                : questions === null
                ? other
                  ? ` ${spec.questions} प्रश्नों के साथ ${pages} पृष्ठ, या ${other.pages} पृष्ठों में ${other.questions} प्रश्न माँगें।`
                  : ` ${pages} पृष्ठ माँगें, या विषय घटाएँ।`
                : ` ${spec.questions} प्रश्नों के साथ ${pages} पृष्ठ, या ${spec.pages} पृष्ठों में ${questions} प्रश्न माँगें।`)
          : `${spec.questions} questions on these topics do not fit in ${spec.pages} pages: they need at least ${pages}. ` +
              (tooLong
                ? questions === null
                  ? `Order fewer topics.`
                  : `Order ${questions} questions in ${spec.pages} pages.`
                : questions === null
                ? other
                  ? `Order ${spec.questions} questions in ${pages} pages, or ${other.questions} question${other.questions === 1 ? "" : "s"} in ${other.pages} pages.`
                  : `Order ${pages} pages, or fewer topics.`
                : `Order ${spec.questions} questions in ${pages} pages, or ${questions} questions in ${spec.pages} pages.`)
        : hi
          ? `${spec.questions} प्रश्नों से ${spec.pages} पृष्ठ नहीं भरते: अधिक से अधिक ${pages} पृष्ठ बनते हैं। ` +
              (!other
                ? `${pages} पृष्ठ माँगें, या विषय बढ़ाएँ।`
                : other.pages === spec.pages
                  ? `${pages} पृष्ठ माँगें, या ${spec.pages} पृष्ठों में ${other.questions} प्रश्न।`
                  : `${pages} पृष्ठ माँगें। अधिकतम ${other.questions} प्रश्नों से भी केवल ${other.pages} पृष्ठ बनते हैं।`)
          : `${spec.questions} questions on these topics do not fill ${spec.pages} pages: they come to at most ${pages}. ` +
              (!other
                ? `Order ${pages} pages, or more topics.`
                : other.pages === spec.pages
                  ? `Order ${pages} pages, or ${other.questions} questions in ${spec.pages} pages.`
                  : `Order ${pages} pages; even ${other.questions} questions (the most) make only ${other.pages} pages.`),
    ));
  }
}

/**
 * Sets the book so that it has the ordered pages, within one, with no thin page: the same questions every time, with
 * more or less worked beside them. Throws CannotFit where no setting reaches the order.
 */
export async function fitted(book: Book, face: Face): Promise<Book> {
  // Only a book the program wrote whole can be set again; one with the model's writing keeps its own length.
  if (!book.parts.length || book.parts.some((p) => !p.skills?.length)) return book;
  const paper = book.spec.kind === "mock";
  const ladder = paper ? [{}, ...PAPER] : [...TIGHT, {}, ...ROOMY];
  const start = paper ? 0 : TIGHT.length;
  const tries = new Map<string, { book: Book; pages: number; score: number }>();
  const print = async (from: Book, fit: Fit) => {
    const key = from.spec.questions + JSON.stringify(fit);
    const known = tries.get(key);
    if (known) return known;
    const next = generate({ ...from, fit });
    const printed = await printBook(next, compose(next).sections, face, { notes: fit.notes });
    const made = { book: next, pages: printed.pages, score: wrong(book.spec, printed) };
    tries.set(key, made);
    return made;
  };
  let best = await print(book, ladder[start]);
  const first = best.pages > book.spec.pages ? -1 : 1;
  // Out from the usual setting, towards the ordered length first, until a printing has nothing wrong with it.
  for (const step of [first, -first])
    for (let i = start + step; best.score && ladder[i]; i += step) {
      let pages = 0;
      for (const notes of [false, true]) {
        const made = await print(book, notes ? { ...ladder[i], notes } : ladder[i]);
        pages = made.pages;
        const nearer = made.score < best.score || (made.score === best.score && Math.abs(made.pages - book.spec.pages) < Math.abs(best.pages - book.spec.pages));
        if (nearer) best = made;
        if (paper || made.pages >= book.spec.pages) break;
      }
      // Well past the order, further settings only move away from it.
      if ((pages - book.spec.pages) * step > 3) break;
    }
  if (Math.abs(best.pages - book.spec.pages) <= 1) return best.book;
  const all = [...tries.values()].map((t) => t.pages);
  // The same topics with another number of questions.
  const resized = (total: number): Book => {
    const practice = book.parts.filter((p) => p.topic === undefined);
    const counts = new Map(practice.map((p, i) => [p, Math.floor(total / practice.length) + Number(i < total % practice.length)]));
    return { ...book, spec: { ...book.spec, questions: total }, parts: book.parts.map((p) => (counts.has(p) ? { ...p, count: counts.get(p)! } : p)) };
  };
  if (Math.min(...all) <= book.spec.pages + 1) {
    if (Math.max(...all) >= book.spec.pages - 1) return best.book;
    // The fewest questions that fill the order, or what the most make of it.
    const roomy = ladder.at(-1)!,
      top = 200;
    const most = (await print(resized(top), roomy)).pages;
    let few = book.spec.questions,
      enough = top;
    while (most >= book.spec.pages && enough - few > 1) {
      const mid = Math.floor((few + enough) / 2);
      if ((await print(resized(mid), roomy)).pages >= book.spec.pages) enough = mid;
      else few = mid;
    }
    throw new CannotFit(book.spec, Math.max(...all), null, { questions: enough, pages: Math.min(most, book.spec.pages) });
  }
  const pages = Math.min(...all);
  // The most questions that go into the ordered pages, on the same topics.
  let low = 0,
    high = book.spec.questions;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if ((await print(resized(mid), ladder[0])).pages <= book.spec.pages) low = mid;
    else high = mid;
  }
  if (low) throw new CannotFit(book.spec, pages, low);
  // Not even a few questions go in: the other order is the smallest book on these topics.
  const fewest = book.parts.filter((p) => p.topic === undefined).length;
  const smallest = (await print(resized(fewest), ladder[0])).pages;
  throw new CannotFit(book.spec, pages, null, smallest < pages ? { questions: fewest, pages: smallest } : undefined);
}

export async function publish(draft: Book, centre: string, logo?: string, now = new Date()) {
  const face: Face = {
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
  const w = words(book.spec.hindi),
    paper = book.spec.kind === "mock";
  const notes = book.fit?.notes;
  const main = await printBook(book, sections, face, { previews: true, notes });
  const press = await printBook(book, sections, face, { print: true, notes });
  const files: Record<string, Buffer> = {
    "book.pdf": main.bytes,
    "print.pdf": press.bytes,
  };
  if (solutions.length) files["solutions.pdf"] = (await printBook(book, solutions, face)).bytes;
  // The rules on one or two large sheets, for the classroom wall.
  if (summary) files["revision.pdf"] = (await printBook(book, [summary], face, { size: "A4" })).bytes;
  files["report.pdf"] = (await printBook(book, checkingReport(book, { pages: main.pages }), face, { size: "A4" })).bytes;
  for (const [i, s] of main.previews.entries()) files["preview" + i + ".svg"] = Buffer.from(s);
  const art = pictures(book, [...sections, ...solutions]);
  const cover = main.previews.length ? await sharp(Buffer.from(main.previews[0]), { density: 200 }).png().toBuffer() : undefined;
  if (!cover) throw Error("No cover");
  // A paper and its answers are separate files in every format: nothing of the key goes to a student with the paper.
  const editions: [string, Edition][] = [
    ["book", { title: book.plan.title, sections, cover, front: [book.plan.subtitle, face.centre, honest], how: !paper }],
  ];
  if (solutions.length)
    editions.push(["solutions", { title: book.plan.title + " – " + w.key, sections: solutions, cover, front: [w.key, face.centre], how: false }]);
  for (const [name, edition] of editions) {
    files[name + ".epub"] = epub(book, edition, face, art);
    files[name + ".docx"] = await word(book, edition, face, art);
  }
  return { files, book, pages: main.pages, fill: main.fill, press: press.fill, faults: main.faults, checked, arithmetic, proved };
}
