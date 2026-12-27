import { AlignmentType, BorderStyle, Document, Footer, Header, HeadingLevel, Packer, PageNumber, Paragraph,
  Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType } from "docx";
import { cells, centre, display, empty, labels, numeric, type DocumentSpec, type Output, type Paper } from "./spec";
import { instructions, sheetRows } from "./paper";

const navy = "173951", teal = "00796F", muted = "52697B";
const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
function table(rows: string[][], align: boolean[] = [], questions = false) {
  const count = rows[0].length;
  const widths = Array(count).fill(Math.floor(9870 / count));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, layout: TableLayoutType.FIXED, columnWidths: widths,
    borders: { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none },
    margins: { top: 85, bottom: 85, left: 90, right: 90 },
    rows: rows.map((row, i) => {
      const head = !questions && i === 0;
      return new TableRow({ tableHeader: head, cantSplit: true, children: row.map((s, j) => new TableCell({
        width: { size: widths[j], type: WidthType.DXA },
        shading: { fill: head ? navy : questions || i % 2 ? "FFFFFF" : "EDF4F6" },
        children: s.split("\n").map((line, n) => new Paragraph({
          alignment: align[j] ? AlignmentType.RIGHT : AlignmentType.LEFT, spacing: { after: 0 },
          children: [new TextRun({ text: line, bold: head || questions && n === 0, size: questions ? 21 : count > 6 ? 17 : 19, color: head ? "FFFFFF" : navy })],
        })),
      })) });
    }),
  });
}

export async function word(doc: DocumentSpec): Promise<Output> {
  const children: (Paragraph | Table)[] = [];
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
        const pair = next && q.section === next.section && [q, next].every(a => a.stem.length < 115 && a.options.every(o => o.length < 42));
        const row = pair ? [q, next] : [q];
        children.push(table([row.map(a => [a.stem, ...a.options].join("\n"))], [], true));
        i += row.length;
      }
      if (p.sheet) {
        heading("Answer sheet", true);
        note(p.title);
        note(instructions(p)[1]);
        children.push(table([Array(4).fill("Answer"), ...sheetRows(p)]));
      }
    }
    if (p.questions[0]?.solution) {
      heading("Answer key and solutions", !p.keyOnly);
      note(p.title);
      for (const q of p.questions) {
        const [answer, ...steps] = q.solution!.split("\n");
        children.push(new Paragraph({ children: [new TextRun({ text: answer, bold: true })], keepNext: true, spacing: { after: 30 } }));
        steps.forEach(paragraph);
      }
    }
  }
  children.push(new Paragraph({ text: doc.title, heading: HeadingLevel.TITLE }));
  if (doc.subtitle) note(doc.subtitle);
  for (const b of doc.blocks) {
    switch (b.type) {
      case "heading": heading(b.text); break;
      case "paragraph": b.text.split("\n").forEach(paragraph); break;
      case "list": b.items.forEach(text => children.push(new Paragraph({ text, bullet: { level: 0 } }))); break;
      case "page_break": children.push(new Paragraph({ pageBreakBefore: true })); break;
      case "paper": paper(b); break;
      case "stats":
        for (let i = 0; i < b.items.length; i += 3) {
          const row = b.items.slice(i, i + 3);
          children.push(table([row.map(s => s.label), row.map(s => display(s.value, s.unit))]));
        }
        break;
      case "chart": case "table":
        heading(b.title);
        if (b.basis) note(b.basis);
        if (!b.rows.length) note(empty);
        else children.push(table([labels(b), ...b.rows.map(row => cells(b, row))], b.columns.map(c => numeric(c.type))));
        break;
    }
  }
  const file = new Document({
    creator: centre, title: doc.title, styles: { default: {
      document: { run: { font: "Calibri", size: 22, color: navy }, paragraph: { spacing: { after: 125, line: 280 } } },
      title: { run: { size: 46, bold: true, color: navy }, paragraph: { spacing: { after: 140 } } },
      heading1: { run: { size: 28, bold: true, color: teal }, paragraph: { spacing: { before: 230, after: 85 } } },
    } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1200, bottom: 1100, left: 1018, right: 1018, header: 520, footer: 480 } } },
      headers: { default: new Header({ children: [new Paragraph({ children: [new TextRun({ text: centre, bold: true, color: teal }),
        new TextRun({ text: "     /     " + doc.date, color: muted, size: 18 })], border: { bottom: { style: BorderStyle.SINGLE, color: "B2D3D6", size: 7, space: 5 } } })] }) },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT,
        children: [new TextRun({ children: ["Page ", PageNumber.CURRENT, " of ", PageNumber.TOTAL_PAGES], size: 18, color: muted })] })] }) },
      children,
    }],
  });
  return { bytes: await Packer.toBuffer(file) };
}
