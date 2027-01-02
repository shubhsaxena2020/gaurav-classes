import { notation } from "./notation";
import { AlignmentType, BorderStyle, Document, Footer, Header, HeadingLevel, ImageRun, Packer, PageNumber, Paragraph,
  Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType } from "docx";
import { cells, display, empty, labels, numeric, type DocumentSpec, type Output, type Paper } from "./spec";
import { fields, instructions, keyRows, longQuestion, optionLines, sheetRows, signatures } from "./paper";
import { addCharts, type OfficeChart } from "./office-charts";

const navy = "173951", teal = "00796F", muted = "52697B";
const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
function table(rows: string[][], align: boolean[] = [], questions = false, omr = false, register = false, blank = false, bigger = false) {
  const count = rows[0].length;
  const rule = { style: BorderStyle.SINGLE, size: 4, color: "B2D3D6" };
  const marks = new Map<string, TableCell>();
  const widths = register ? [2400, ...Array(count - 1).fill(Math.floor(12300 / (count - 1)))] : Array(count).fill(Math.floor(9870 / count));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED, columnWidths: widths,
    borders: { top: none, bottom: blank ? rule : none, left: none, right: none, insideHorizontal: blank ? rule : none,
      insideVertical: questions || blank ? rule : none },
    margins: { top: blank ? 210 : questions ? 45 : 85, bottom: blank ? 210 : questions ? 45 : 85, left: register ? 20 : 90, right: register ? 20 : 90 },
    rows: rows.map((row, i) => {
      const head = !questions && i === 0;
      // The last row never goes over to a new page on its own.
      const withNext = !questions && rows.length > 3 && i === rows.length - 2;
      return new TableRow({ tableHeader: head, cantSplit: true, children: row.map((s, j) => {
        const key = register && !head && j ? (i % 2) + s : "";
        if (key && marks.has(key)) return marks.get(key)!;
        const cell = new TableCell({
          width: { size: widths[j], type: WidthType.DXA },
          shading: { fill: head ? navy : questions || i % 2 ? "FFFFFF" : "EDF4F6" },
          children: s.split("\n").map((line, n) => new Paragraph({ keepNext: withNext,
            alignment: align[j] ? AlignmentType.RIGHT : AlignmentType.LEFT, spacing: { after: 0, line: questions ? 244 : 270 },
            children: [new TextRun({ text: questions && !omr ? notation(line) : line, font: omr ? "Segoe UI Symbol" : undefined, bold: head || questions && !omr && n === 0, size: head && bigger ? 25 : register ? 14 : questions ? 21 : count > 6 ? 17 : 19, color: head ? "FFFFFF" : navy })],
          })),
        });
        if (key) marks.set(key, cell);
        return cell;
      }) });
    }),
  });
}

export async function word(doc: DocumentSpec): Promise<Output> {
  const centre = doc.centre ?? "";
  const sheet = doc.paperSize === "legal" ? { width: 12240, height: 20160 } : { width: 11906, height: 16838 };
  const extra = Math.round((doc.marginMm ?? 0) * 1440 / 25.4);
  const logo = () => doc.logo ? [new ImageRun({ type: "png", data: Buffer.from(doc.logo.split(",")[1], "base64"),
    transformation: { width: 34, height: 34 } }), new TextRun("  ")] : [];
  const sign = () => doc.signature ? [new TextRun({ text: doc.signature + " __________________      ", size: 18 })] : [];
  if (doc.print) {
    const { pages, framed, landscape } = doc.print;
    const edge = { style: BorderStyle.SINGLE, size: 5, color: "A4BDC3" };
    const frame = { style: BorderStyle.DOUBLE, size: 14, space: 24, color: teal };
    const width = (landscape ? sheet.height : sheet.width) - 1760 - 2 * extra;
    const margin = 880 + extra;
    const sections = pages.map(rows => ({
      properties: { page: { size: { ...sheet, orientation: landscape ? "landscape" as const : "portrait" as const },
        margin: { top: margin, bottom: margin, left: margin, right: margin, footer: 440 + extra }, borders: framed ? {
          pageBorderTop: frame, pageBorderBottom: frame, pageBorderLeft: frame, pageBorderRight: frame } : undefined } },
      footers: framed && !doc.signature ? undefined : { default: new Footer({ children: [new Paragraph({ alignment: framed ? undefined : AlignmentType.RIGHT,
        children: [...sign(), ...framed ? [] : [new TextRun({ children: ["Page ", PageNumber.CURRENT, " of ", PageNumber.TOTAL_PAGES], size: 18, color: muted })]] })] }) },
      children: [
        ...doc.logo || doc.address ? [new Paragraph({ children: [...logo(), new TextRun({ text: doc.address ?? "", size: 18 })] })] : [],
        ...rows.map(({ values, height, size, style, centred }) => {
        const widths = values.map((_, i) => Math.floor(width * (style === "photo" || style === "caption" ? i ? .19 : .81 : 1 / values.length)));
        const head = style === "head", rule = style === "cell" || head ? edge : none;
        return new Table({
          layout: TableLayoutType.FIXED, columnWidths: widths, width: { size: width, type: WidthType.DXA },
          borders: { top: rule, bottom: rule, left: rule, right: rule, insideHorizontal: rule, insideVertical: rule },
          rows: [new TableRow({ cantSplit: true, height: { value: height * 20, rule: "atLeast" },
            children: values.map((value, i) => new TableCell({
              width: { size: widths[i], type: WidthType.DXA }, verticalAlign: "center",
              shading: head ? { fill: navy } : undefined,
              borders: style === "photo" && i ? { top: edge, bottom: edge, left: edge, right: edge } :
                style === "field" ? { bottom: edge } : undefined,
              children: style === "photo" && !i ? value.split("\n").map((line, index) => new Paragraph({
                alignment: AlignmentType.CENTER, spacing: { after: 0, before: 0 },
                children: [new TextRun({ text: line, bold: !index, size: index ? 22 : size * 2, color: navy })],
              })) : [new Paragraph({ alignment: centred || style === "photo" && i ? AlignmentType.CENTER : AlignmentType.LEFT,
                spacing: { after: 0, before: 0, line: style === "space" ? 20 : 250 },
                children: [...style === "signature" ? [new TextRun({ text: "________________________", size: 20, color: muted })] : [],
                  new TextRun({ text: value, break: style === "signature" ? 1 : undefined,
                  font: "Calibri", size: size * 2, color: head ? "FFFFFF" : ["section", "centre", "name"].includes(style) ? teal : navy,
                  bold: ["centre", "title", "name", "head", "section"].includes(style) })] })],
            })) })],
        });
      })],
    }));
    return { bytes: await Packer.toBuffer(new Document({ creator: centre, title: doc.title, styles: { default: { document: { run: { font: "Calibri" } } } }, sections })) };
  }
  let children: (Paragraph | Table)[] = [];
  const sections: { title?: string; children: typeof children }[] = [];
  const charts: OfficeChart[] = [];
  const heading = (text: string, pageBreakBefore = false) => children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, text, keepNext: true, pageBreakBefore }));
  const note = (text: string) => children.push(new Paragraph({ children: [new TextRun({ text, color: muted, size: 20 })] }));
  const paragraph = (text: string) => children.push(new Paragraph({ text }));
  function paper(p: Paper) {
    if (!p.keyOnly) {
      if (p.title !== doc.title) heading(p.title);
      instructions(p).forEach(note);
      let section = "";
      for (let i = 0; i < p.questions.length;) {
        const q = p.questions[i], next = p.questions[i + 1];
        if (section !== q.section) heading(section = q.section);
        if (q.hindi) {
          children.push(table([[q, q.hindi].map(a => [a.stem, ...a.options].join("\n"))], [], true));
          i++;
          continue;
        }
        if (longQuestion(q)) {
          q.stem.split("\n").map(notation).forEach(paragraph);
          (q.options.length ? q.options : Array(3).fill("____________________________________________________________")).map(notation).forEach(paragraph);
          i++;
          continue;
        }
        const pair = next && q.section === next.section && !longQuestion(next);
        const row = pair ? [q, next] : [q];
        children.push(table([row.map(a => [a.stem, ...a.options.length ? optionLines(a.options) : Array(3).fill("_______________________________")].join("\n"))], [], true));
        i += row.length;
      }
      if (p.rough) {
        heading("Rough work", true);
        note(p.title);
        for (let i = 0; i < 18; i++) note("________________________________________________________________");
      }
      if (p.sheet) {
        heading("Answer sheet", true);
        note(p.title);
        fields.forEach(note);
        note("Fill the circle for each chosen option. Write numerical answers on the line.");
        children.push(table(sheetRows(p), [], true, true));
        note(signatures);
      }
    }
    if (p.keyOnly && p.solutions !== "only") {
      note(p.title);
      heading("Quick marking key");
      children.push(table(keyRows(p), [], true));
    }
    if (p.keyOnly && p.solutions !== "separate") {
      heading(p.title + " · Solutions", p.solutions !== "only");
      for (let i = 0; i < p.questions.length; i += 2) {
        const row = p.questions.slice(i, i + 2).map(q => q.solution!);
        if (row.some(s => s.length > 700)) row.forEach(s => paragraph(notation(s)));
        else children.push(table([row], [], true));
      }
    }
  }
  const exam = doc.blocks.some(b => b.type === "paper");
  if (!doc.letters && !exam) children.push(new Paragraph({ text: doc.title, heading: HeadingLevel.TITLE }));
  const half = doc.letters === "half";
  const letters: TableRow[] = [];
  function finishLetter() {
    letters.push(new TableRow({ cantSplit: true, height: { value: 7350, rule: "atLeast" }, children: [new TableCell({
      children: [new Paragraph({ children: [...logo(), new TextRun([centre, doc.address, doc.date].filter(Boolean).join("     /     "))] }), ...children, ...(doc.signature ? [new Paragraph({ children: sign() })] : [])],
    })] }));
    children = [];
  }
  if (doc.subtitle) note(doc.subtitle);
  for (const b of doc.blocks) {
    switch (b.type) {
      case "heading": heading(b.text, doc.letters === "full" && children.length > 0); break;
      case "paragraph": b.text.split("\n").forEach(paragraph); break;
      case "list": b.items.forEach(text => children.push(new Paragraph({ text, bullet: { level: 0 } }))); break;
      case "page_break":
        if (half) finishLetter();
        else if (!exam && !doc.letters) children.push(new Paragraph({ pageBreakBefore: true }));
        break;
      case "paper":
        if (b.keyOnly) heading(doc.title);
        paper(b);
        sections.push({ title: b.title, children });
        children = [];
        break;
      case "stats":
        for (let i = 0; i < b.items.length; i += b.items.length === 5 ? 5 : 3) {
          const row = b.items.slice(i, i + (b.items.length === 5 ? 5 : 3));
          children.push(table([row.map(s => s.label), row.map(s => display(s.value, s.unit))]));
        }
        break;
      case "chart": case "table":
        heading(b.title);
        if (b.basis && b.basis !== "Blank fields to fill in") children.push(new Paragraph({ keepNext: true, children: [new TextRun({ text: b.basis, color: muted, size: 20 })] }));
        if (!b.rows.length) note(empty);
        else if (b.type === "chart") {
          const { xlsx } = await import("./sheets");
          const data = await xlsx({ ...doc, blocks: [{ ...b, type: "table", title: "Data" }] });
          charts.push({ grid: b, index: charts.length + 1, sheet: "1 Data", workbook: data.bytes });
          paragraph("rIdChart" + charts.length);
          if (b.columns.length > 2 || b.kind === "donut") children.push(table([labels(b), ...b.rows.map(row => cells(b, row))], b.columns.map(c => numeric(c.type))));
        } else children.push(table([labels(b), ...b.rows.map(row => cells(b, row))], b.columns.map(c => numeric(c.type)), false, false, b.register, b.basis === "Blank fields to fill in", doc.biggerHeadings));
        break;
    }
  }
  if (half) {
    finishLetter();
    children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: letters,
      borders: { top: none, bottom: none, left: none, right: none, insideVertical: none,
        insideHorizontal: { style: BorderStyle.DASHED, color: "B2D3D6", size: 5 } } }));
  }
  // Word adds a normal-height paragraph after the final table, sometimes on an otherwise empty page.
  if (children.at(-1) instanceof Table) children.push(new Paragraph({ spacing: { after: 0, line: 20, lineRule: "exact" } }));
  if (!exam) sections.push({ children });
  const landscape = !exam && !doc.letters && (doc.landscape ?? doc.blocks.some(b => b.type === "table" && b.columns.length > 6));
  const study = /study plan/i.test(doc.title);
  const file = new Document({
    creator: centre, title: doc.title, styles: { default: {
      document: { run: { font: "Calibri", size: study ? 21 : 22, color: navy }, paragraph: { spacing: { after: study ? 65 : 125, line: study ? 255 : 280 } } },
      title: { run: { size: doc.biggerHeadings ? 56 : 46, bold: true, color: navy }, paragraph: { spacing: { after: 140 } } },
      heading1: { run: { size: doc.biggerHeadings ? 36 : 28, bold: true, color: teal }, paragraph: { spacing: { before: study ? 130 : 230, after: 85 } } },
    } },
    sections: sections.map(({ children, title }) => ({
      properties: { page: { pageNumbers: { start: 1 }, size: { ...sheet, orientation: landscape ? "landscape" : "portrait" }, margin: { top: extra + (half ? 700 : doc.logo || doc.address ? 1540 : 1200), bottom: extra + (half ? 700 : 1100), left: 1018 + extra, right: 1018 + extra, header: 520 + extra, footer: 480 + extra } } },
      headers: half ? undefined : { default: new Header({ children: [new Paragraph({ children: [...logo(), new TextRun({ text: centre, bold: true, color: teal }),
        new TextRun({ text: (centre ? "     /     " : "") + doc.date, color: muted, size: 18 }), ...(doc.address ? [new TextRun({ text: doc.address, break: 1, size: 18 })] : [])], border: { bottom: { style: BorderStyle.SINGLE, color: "B2D3D6", size: 7, space: 5 } } })] }) },
      footers: half ? undefined : { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT,
        children: [...sign(), new TextRun({ children: [title ? title + " · Page " : "Page ", PageNumber.CURRENT, " of ", sections.length === 1 ? PageNumber.TOTAL_PAGES : PageNumber.TOTAL_PAGES_IN_SECTION], size: 18, color: muted })] })] }) },
      children,
    })),
  });
  return { bytes: addCharts(await Packer.toBuffer(file), charts) };
}
