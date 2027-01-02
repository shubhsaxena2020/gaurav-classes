import { UserError } from "@/lib/errors";
import { isRealDate } from "@/lib/money";
import type { Cell, CellType } from "../work";
import { empty, labels, lines, type DocumentSpec, type Grid, type Output } from "./spec";
import { shiftRows } from "./formula";
import { addCharts, type OfficeChart } from "./office-charts";

type Sheet = { title: string; note: string; labels: string[]; units: CellType[]; rows: Cell[][]; totals?: boolean[]; chart?: Grid; register?: boolean; dayTotals?: boolean; formulas?: Grid["formulas"] };
function sheets(doc: DocumentSpec) {
  const out: Sheet[] = [];
  let notes: string[] = [];
  for (const b of doc.blocks) {
    if (b.type === "table" || b.type === "chart") {
      out.push({ title: b.title, note: [...notes, b.basis].filter(Boolean).join("\n"), labels: labels(b),
        units: b.columns.map(c => c.type), rows: b.rows, chart: b.type === "chart" ? b : undefined, register: b.register, dayTotals: b.dayTotals, formulas: b.formulas,
        totals: b.columns.map(c => b.type === "table" && !b.formulas && (c.type === "rupees" || c.type === "number" &&
          !/^(rank|score|maximum|percent|participants|rating|instalment|.*average|avg_|min_|max_)/.test(c.key))) });
    } else if (b.type === "stats") {
      out.push({ title: "Summary", note: notes.join("\n"), labels: b.items.map(i => i.label),
        units: b.items.map(i => i.unit), rows: [b.items.map(i => i.value)] });
    } else {
      if (b.type === "heading" || b.type === "paragraph" || b.type === "list") notes.push(...lines(b));
      continue;
    }
    notes = [];
  }
  if (notes.length || !out.length) out.push({ title: "Notes", note: "", labels: ["Notes"], units: ["text"], rows: notes.map(n => [n]) });
  return out;
}

function field(v: Cell) {
  if (typeof v === "number") return String(v);
  const s = v ?? "";
  const trigger = /^[\s\p{Cc}\p{Cf}]*[=+\-@]/u.test(s.normalize("NFKC")) || /^[\t\r\n]/.test(s);
  return '"' + (trigger ? "'" : "") + s.replaceAll('"', '""') + '"';
}
export function csv(doc: DocumentSpec): Output {
  const parts = sheets(doc);
  const rows: Cell[][] = [];
  for (const sheet of parts) {
    if (parts.length > 1 || sheet.note) rows.push([sheet.title, sheet.note]);
    rows.push(sheet.labels, ...sheet.rows);
  }
  return { bytes: Buffer.from("\ufeff" + rows.map(row => row.map(field).join(",")).join("\r\n") + "\r\n") };
}

const formats = { percent: "0.00%", rupees: '"₹"#,##0.00;[Red]-"₹"#,##0.00', date: "dd mmm yyyy", number: "General", text: "@" };
export async function xlsx(doc: DocumentSpec): Promise<Output> {
  const centre = doc.centre ?? "";
  // The bundled workbook build omits the Node streaming reader and CSV dependencies.
  const { default: Excel } = await import("exceljs/dist/exceljs.bare.min.js");
  const book = new Excel.Workbook();
  const charts: OfficeChart[] = [];
  book.creator = centre;
  book.title = doc.title;
  book.calcProperties.fullCalcOnLoad = true;
  const pages = sheets(doc);
  if (doc.onePage && (pages.length !== 1 || pages[0].rows.length > 60 || pages[0].labels.length > 12 || pages[0].chart))
    throw new UserError("Choose a single table with up to 60 rows and 12 columns for a legible one-page sheet.");
  const m = (doc.marginMm ?? 0) / 25.4;
  const logo = doc.logo && book.addImage({ base64: doc.logo, extension: "png" });
  for (const [index, data] of pages.entries()) {
    const name = (index + 1 + " " + data.title).replace(/[:\\/?*[\]']/g, " ").slice(0, 31).trim();
    const ws = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 3, xSplit: data.register ? 1 : 0, showGridLines: false }],
      pageSetup: { paperSize: doc.paperSize === "legal" ? 5 : 9,
        margins: { top: .65 + m, bottom: .7 + m, left: .5 + m, right: .5 + m, header: .43 + m, footer: .43 + m },
        orientation: (doc.landscape ?? (data.chart || data.labels.length > 5)) ? "landscape" : "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: doc.onePage ? 1 : 0, printTitlesRow: "1:3" } });
    if (data.chart && data.rows.length) charts.push({ grid: data.chart, index: index + 1, sheet: name });
    const n = data.labels.length;
    ws.headerFooter.oddFooter = "&L" + centre.replaceAll("&", "&&") +
      (doc.signature ? "&C" + doc.signature.replaceAll("&", "&&") + " __________" : "") + "&RPage &P of &N";
    if (typeof logo === "number") ws.addImage(logo, { tl: { col: 0, row: 0 }, ext: { width: 36, height: 36 } });
    ws.columns = data.labels.map((label, i) => {
      if (data.register && i) return { width: 5.5 };
      let width = Math.max(17, label.length + 5, (data.chart ? 48 : 65) / n);
      for (const row of data.rows) width = Math.max(width, String(row[i] ?? "").length + 4);
      return { width: Math.min(n === 1 ? 95 : 48, width) };
    });
    function banner(row: number, text: string, size: number, colour: string) {
      if (n > 1) ws.mergeCells(row, 1, row, n);
      const cell = ws.getCell(row, 1);
      cell.value = text;
      cell.font = { name: "Calibri", size, bold: row === 1, color: { argb: colour } };
      cell.alignment = { vertical: "middle", wrapText: true, indent: doc.logo && row === 1 ? 4 : 1 };
      ws.getRow(row).height = Math.min(400, (size + 6) * text.split("\n").reduce((sum, l) => sum + Math.max(1, Math.ceil(l.length / 55)), 0) + 8);
    }
    banner(1, data.title === doc.title ? doc.title : doc.title + "   /   " + data.title, doc.biggerHeadings ? 19 : 15, "FF173454");
    banner(2, [centre, doc.address, doc.subtitle, data.note, doc.date].filter(Boolean).join("   •   "), 10, "FF416375");
    ws.addRow(data.labels);
    if (!data.dayTotals) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + data.rows.length, column: n } };
    const subtotals = new Set<number>();
    let first = 4;
    for (const [index, row] of data.rows.entries()) {
      // ExcelJS writes primitive strings as shared strings. Only our totals below use formula objects.
      ws.addRow(row.map((v, i) => {
        const formula = data.formulas?.[index]?.[i];
        // The headings are row 3 of the sheet, two below the table's own row 1.
        if (formula) return { formula: shiftRows(formula, 2), result: v as number };
        if (data.units[i] === "date" && typeof v === "string" && isRealDate(v)) return new Date(v + "T00:00:00Z");
        return data.units[i] === "percent" && typeof v === "number" ? v / 100 : v;
      }));
      if (data.dayTotals && data.rows[index + 1]?.[0] !== row[0]) {
        const last = ws.rowCount;
        ws.addRow(data.units.map((unit, i) => {
          if (unit !== "rupees") return i === 1 ? "Day total" : null;
          const col = ws.getColumn(i + 1).letter;
          const sum = data.rows.slice(index - (last - first), index + 1).reduce((n, r) => n + Math.round(Number(r[i]) * 100), 0);
          return { formula: "SUBTOTAL(109," + col + first + ":" + col + last + ")", result: sum / 100 };
        }));
        subtotals.add(ws.rowCount);
        first = ws.rowCount + 1;
      }
    }
    if (!data.rows.length) ws.addRow([empty]);
    const total = data.rows.length && data.totals?.some(Boolean);
    if (total) {
      ws.addRow(data.units.map((u, i) => {
        if (!data.totals?.[i]) return i === 0 ? "Total" : null;
        const col = ws.getColumn(i + 1).letter;
        const result = data.rows.reduce((s, r) => s + (typeof r[i] === "number" ? r[i] : 0), 0);
        return { formula: "SUBTOTAL(109," + col + "4:" + col + ws.rowCount + ")", result };
      }));
    }
    ws.eachRow((row, r) => {
      if (r < 3) return;
      const header = r === 3, bold = header || subtotals.has(r) || !!total && r === ws.rowCount;
      row.height = header ? doc.biggerHeadings ? 33 : 26 : doc.onePage ? 17 : 20;
      data.units.forEach((u, i) => {
        const cell = row.getCell(i + 1);
        const len = typeof cell.value === "string" ? cell.value.length : 0;
        row.height = Math.min(409, Math.max(row.height, Math.ceil(len / (ws.getColumn(i + 1).width! - 4)) * 16 + 4));
        cell.font = { name: header && /[\u0900-\u097f]/.test(String(cell.value)) ? "Nirmala UI" : "Calibri", size: header && doc.biggerHeadings ? 14 : doc.onePage ? 10 : 11, bold, color: { argb: header ? "FFFFFFFF" : "FF173454" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: header ? "FF174660" : bold ? "FFD5F2EA" : r % 2 ? "FFEEF4F7" : "FFFFFFFF" } };
        cell.alignment = data.register && i ? { vertical: "middle", horizontal: "center", shrinkToFit: true } :
          { vertical: "middle", wrapText: true, indent: 1, horizontal: header || u === "text" ? "left" : "right" };
        if (!header) cell.numFmt = formats[u];
      });
    });
  }
  return { bytes: addCharts(Buffer.from(await book.xlsx.writeBuffer()), charts), parts: book.worksheets.length };
}
