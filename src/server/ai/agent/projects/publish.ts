import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { strToU8, unzipSync, zipSync } from "fflate";
import type { Book } from "./author";
import { paginate, type Page } from "./pages";
import { printBook } from "./pdf";

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const labels = (p: Page) => p.blocks.map((s, i) => (p.labels?.[i] ? p.labels[i] + "\n" : "") + s);
function epub(book: Book, pages: Page[], centre: string) {
  const lang = book.spec.hindi ? "hi" : "en",
    title = xml(book.plan.title);
  const chapters = pages.map((p, i) => ({ id: "p" + i, name: xml(p.title), paragraphs: labels(p) }));
  const header = '<?xml version="1.0" encoding="utf-8"?>';
  const html = (body: string) =>
    strToU8(
      header +
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="' +
        lang +
        '"><head><title>' +
        title +
        "</title></head><body>" +
        body +
        "</body></html>",
    );
  const manifest = chapters
    .map((c) => '<item id="' + c.id + '" href="' + c.id + '.xhtml" media-type="application/xhtml+xml"/>')
    .join("");
  const spine = chapters.map((c) => '<itemref idref="' + c.id + '"/>').join("");
  const contents = chapters.map((c) => '<li><a href="' + c.id + '.xhtml">' + c.name + "</a></li>").join("");
  const files = zipSync({
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(
      header +
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    "book.opf": strToU8(
      header +
        `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:${crypto.randomUUID()}</dc:identifier><dc:title>${title}</dc:title><dc:creator>${xml(centre)}</dc:creator><dc:language>${lang}</dc:language><meta property="dcterms:modified">${new Date().toISOString().split(".")[0]}Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${manifest}</manifest><spine>${spine}</spine></package>`,
    ),
    "nav.xhtml": html('<nav epub:type="toc"><h1>' + title + "</h1><ol>" + contents + "</ol></nav>"),
    ...Object.fromEntries(
      chapters.map((c) => [
        c.id + ".xhtml",
        html(
          "<h1>" + c.name + "</h1>" + c.paragraphs.map((t) => "<p>" + xml(t).replaceAll("\n", "<br/>") + "</p>").join(""),
        ),
      ]),
    ),
  });
  if (!unzipSync(files)["book.opf"]) throw Error("Invalid EPUB");
  return Buffer.from(files);
}

export async function publish(book: Book, centre: string, logo?: string) {
  const { pages, solutions, checked, arithmetic } = paginate(book, centre);
  const { bytes, previews } = await printBook(book, pages, centre, logo);
  const files: Record<string, Buffer> = {
    "book.pdf": bytes,
    "print.pdf": (await printBook(book, pages, centre, logo, true)).bytes,
  };
  if (solutions.length) files["solutions.pdf"] = (await printBook(book, solutions, centre, logo)).bytes;
  for (const [i, s] of previews.entries()) files["preview" + i + ".svg"] = Buffer.from(s);
  const sections = [...pages.filter((p) => p.kind !== "contents"), ...solutions];
  files["book.epub"] = epub(book, sections, centre);
  files["book.docx"] = await Packer.toBuffer(
    new Document({
      creator: centre,
      title: book.plan.title,
      sections: [
        {
          children: sections.flatMap((page, i) => [
            new Paragraph({ text: page.title, heading: HeadingLevel.HEADING_1, pageBreakBefore: i > 0 }),
            ...labels(page).map(
              (t) =>
                new Paragraph({
                  spacing: { after: 200 },
                  children: t.split("\n").map((text, j) => new TextRun({ text, break: j ? 1 : 0, size: 24 })),
                }),
            ),
          ]),
        },
      ],
    }),
  );
  if (!unzipSync(files["book.docx"])["word/document.xml"]) throw Error("Invalid Word file");
  return { files, pages: pages.length, checked, arithmetic };
}
