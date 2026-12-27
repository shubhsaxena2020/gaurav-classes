import PptxGenJS from "pptxgenjs";
import { UserError } from "@/lib/errors";
import { cells, centre, display, empty, labels, lines, numeric, type DocumentSpec, type Grid, type Output } from "./spec";

const navy = "153651", teal = "00796F", muted = "506D7F", white = "FFFFFF";
const colors = [teal, "346298", "D57837", "765D96", "60802D", "AA4965"];
const font = "Calibri";
const fit = { fontFace: font, fit: "shrink", margin: 0, valign: "middle" } as const;
const width = 12.05;
export async function slides(doc: DocumentSpec): Promise<Output> {
  const deck = new PptxGenJS();
  deck.layout = "LAYOUT_WIDE";
  deck.title = doc.title;
  deck.author = centre;
  deck.theme = { headFontFace: font, bodyFontFace: font };
  let parts = 0;
  function slide(title: string, note = "", cover = false) {
    if (++parts > 200) throw new UserError("Split this presentation into shorter reports.");
    const s = deck.addSlide();
    s.background = { color: cover ? navy : white };
    s.addText(centre.toUpperCase(), { ...fit, x: .64, y: .29, w: 5, h: .31, fontSize: 13, bold: true, charSpacing: 2, color: cover ? "7EE4CB" : teal });
    s.addText(doc.date, { ...fit, x: 9.5, y: .29, w: 3.2, h: .31, fontSize: 13, color: cover ? white : muted, align: "right" });
    s.addText(title, { ...fit, x: .64, y: cover ? 1.65 : .76, w: width, h: cover ? 2.1 : .86,
      fontSize: cover ? 48 : title.length > 65 ? 21 : 29, color: cover ? white : navy, bold: true });
    if (note) s.addText(note, { ...fit, x: .64, y: cover ? 4 : 1.65, w: width, h: cover ? 1.45 : .48,
      fontSize: cover ? 22 : 14, color: cover ? "BCE5E2" : muted });
    s.addShape(deck.ShapeType.line, { x: .64, y: 6.91, w: 11.34, h: 0, line: { color: cover ? "48CCB2" : "C6DADC", width: 1.2 } });
    s.addText(String(parts).padStart(2, "0"), { ...fit, x: 12.1, y: 6.71, w: .58, h: .38, align: "right", fontSize: 13, color: cover ? white : teal });
    return s;
  }
  function prose(title: string, value: string) {
    const chunks = value.match(/[\s\S]{1,380}(?:\s|$)|[\s\S]{1,380}/g) ?? [empty];
    for (const chunk of chunks) slide(title).addText(chunk.trim(), { ...fit, x: .64, y: 2, w: width, h: 4.3,
      fontSize: chunk.length > 180 ? 21 : 27, color: navy, paraSpaceAfter: 12 });
  }
  function table(g: Grid) {
    const n = g.columns.length;
    const size = n > 6 ? 12 : 15;
    const colW = width / n;
    const capacity = Math.max(5, Math.floor((colW - .22) * 72 / (size * .62)));
    const lineCount = (s: string) => s.split("\n").reduce((a, x) => a + Math.max(1, Math.ceil(x.length / capacity)), 0);
    const rowHeight = (row: string[]) => .18 + Math.max(...row.map(lineCount)) * size / 52;
    const header = labels(g);
    const rows = g.rows.map(r => cells(g, r));
    for (let i = 0; i < rows.length;) {
      const page = [header], rowH = [rowHeight(header)];
      let used = rowH[0];
      for (; i < rows.length; i++) {
        const h = rowHeight(rows[i]);
        if (used + h > 4.35) break;
        page.push(rows[i]);
        rowH.push(h);
        used += h;
      }
      if (page.length === 1) throw new UserError("Use fewer columns or shorter entries for this slide.");
      const s = slide(g.title, g.basis);
      s.addTable(page.map((row, r) => row.map((value, c) => ({ text: value, options: {
        bold: r === 0, fill: { color: !r ? navy : r % 2 ? "EFF5F7" : white }, color: r ? navy : white,
        align: numeric(g.columns[c].type) ? "right" as const : "left" as const,
      } }))), { x: .64, y: 2.25, w: width, colW: Array(n).fill(colW), rowH, margin: [.04, .09, .04, .09],
        fontFace: font, fontSize: size, autoPage: false, border: { type: "none" }, valign: "middle" });
    }
  }
  function chart(g: Grid) {
    const donut = g.kind === "donut", line = g.kind === "line";
    const unit = g.columns[1].type;
    const fmt = unit === "rupees" ? '"₹"#,##0' : unit === "percent" ? '0.0"%"' : "#,##0";
    if (donut && g.rows.length > 12) throw new UserError("Use at most 12 categories for a doughnut.");
    const chunk = donut ? 12 : 9;
    for (let i = 0; i < g.rows.length; i += chunk) {
      const rows = g.rows.slice(i, i + chunk);
      const labels = rows.map(r => display(r[0], g.columns[0].type));
      const series = g.columns.slice(1).map((c, j) => ({ name: c.label, labels, values: rows.map(r => r[j + 1] as number) }));
      const s = slide(g.title, g.basis);
      s.addChart(donut ? deck.ChartType.doughnut : line ? deck.ChartType.line : deck.ChartType.bar, series, {
        x: .65, y: 2.22, w: width, h: 4.38, chartColors: colors, showLegend: true, legendPos: donut ? "r" : "b",
        legendFontSize: 13, showPercent: donut, showValue: !donut && series.length === 1, dataLabelFormatCode: fmt, dataLabelPosition: line ? "t" : "outEnd",
        valAxisLabelFormatCode: fmt, catAxisLabelFontSize: 12, valAxisLabelFontSize: 12, lineSize: 3,
        barDir: labels.some(l => l.length > 15) ? "bar" : "col", barGrouping: g.kind === "stacked" ? "stacked" : "clustered",
      });
    }
  }
  slide(doc.title, doc.subtitle, true);
  let heading = "";
  for (const b of doc.blocks) {
    if (b.type === "heading") {
      if (heading) slide(heading);
      heading = b.text;
      continue;
    }
    if (b.type === "page_break") continue;
    if (b.type === "paragraph" || b.type === "list") prose(heading || doc.title, lines(b).join("\n"));
    if (b.type === "stats") {
      for (let i = 0; i < b.items.length; i += 3) {
        const s = slide(heading || "At a glance");
        const items = b.items.slice(i, i + 3), w = width / items.length;
        items.forEach((item, j) => {
          const x = .64 + j * w;
          s.addText(display(item.value, item.unit), { ...fit, x, y: 2.72, w: w - .22, h: 1, fontSize: 37, bold: true, color: teal });
          s.addText(item.label, { ...fit, x, y: 3.78, w: w - .22, h: 1.1, fontSize: 19, color: muted, valign: "top" });
        });
      }
    }
    if (b.type === "table" || b.type === "chart") {
      const grid = heading ? { ...b, title: heading, basis: [b.title, b.basis].join("  /  ") } : b;
      if (!grid.rows.length) prose(grid.title, empty);
      else if (b.type === "table") table(grid);
      else chart(grid);
    }
    heading = "";
  }
  if (heading) slide(heading);
  return { bytes: Buffer.from(await deck.write({ outputType: "nodebuffer", compression: true }) as Uint8Array), parts };
}
