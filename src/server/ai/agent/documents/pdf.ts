import { mathRuns } from "./notation";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import { UserError } from "@/lib/errors";
import { cells, display, empty, labels, lines, numeric, type DocumentSpec, type Grid, type Output, type Paper } from "./spec";
import { fields, instructions, keyRows, longQuestion, optionLines, signatures } from "./paper";

// Hind, SIL OFL 1.1 (google/fonts, ofl/hind). Literal paths also let Next trace the assets.
let regular: Buffer, bold: Buffer;
const navy = "#153651", teal = "#00796F", muted = "#486477", light = "#EFF5F7";
const palette = [teal, "#3160A4", "#BF642C", "#7C5698", "#517229", "#A03755"];

export async function pdf(doc: DocumentSpec): Promise<Output> {
  const extra = (doc.marginMm ?? 0) * 72 / 25.4, margin = 38 + extra;
  const size = doc.paperSize === "legal" ? "LEGAL" : "A4";
  const centre = doc.centre ?? "";
  const logo = doc.logo; // PDFKit reuses the same image resource for a data URL.
  const signature = doc.signature ? doc.signature + " __________________" : "";
  const d = new PDFDocument({ autoFirstPage: false, bufferPages: true, margin: 0, info: { Title: doc.title, Author: centre } });
  regular ??= readFileSync(join(process.cwd(), "src/server/ai/agent/documents/Hind-Regular.ttf"));
  bold ??= readFileSync(join(process.cwd(), "src/server/ai/agent/documents/Hind-SemiBold.ttf"));
  d.registerFont("r", regular).registerFont("b", bold);
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    d.on("data", chunk => chunks.push(chunk)).on("error", reject).on("end", () => resolve(Buffer.concat(chunks)));
  });
  let y = 0, w = 0, bottom = 0, wide = false;
  const face = (size: number, strong = false) => d.font(strong ? "b" : "r").fontSize(Math.max(9, size));
  let questionText = false;
  const measured = new Map<string, number>();
  function height(text: string, width: number, size: number, strong = false) {
    const key = [strong, size, width, text].join("/");
    if (!measured.has(key)) measured.set(key, face(size, strong).heightOfString(text || " ", { width }));
    return measured.get(key)!;
  }
  function text(s: string, x: number, top: number, width: number, size: number, strong = false, color = navy, right = false) {
    if (s.includes("\n")) {
      for (const line of s.split("\n")) {
        text(line, x, top, width, size, strong, color, right);
        top += height(line, width, size, strong);
      }
      return;
    }
    // The font has no subscript digits, so they are set small and low in any text, not only in papers.
    const runs = questionText || /[⁴-⁹⁰⁻⁺₀-₉]/.test(s) ? mathRuns(s, questionText) : [{ value: s, high: false, low: false }];
    d.fillColor(color);
    runs.forEach(({ value, high, low }, i) => {
      face(high || low ? size * .68 : size, strong);
      const opts: PDFKit.Mixins.TextOptions = {
        width, align: right ? "right" : "left", continued: i < runs.length - 1,
        baseline: high ? -size * .66 : low ? -size * 1.15 : "top",
      };
      if (i) d.text(value, opts);
      else d.text(value, x, top, opts);
    });
  }
  function rect(x: number, top: number, width: number, h: number, color: string) {
    d.rect(x, top, width, h).fill(color);
  }
  function page(landscape = wide) {
    if (!doc.studentPages && d.bufferedPageRange().count >= 500) throw new UserError("Please split this file into shorter reports.");
    wide = landscape;
    d.addPage({ size, layout: wide ? "landscape" : "portrait", margin: 0 });
    w = d.page.width - margin * 2;
    bottom = d.page.height - 61 - extra;
    masthead(0);
  }
  function masthead(offset: number) {
    const top = offset + extra + 30;
    if (logo) d.image(logo, margin, top, { fit: [30, 30] });
    else rect(margin, top + 4, 4, 15, teal);
    const indent = logo ? 37 : 11, font = centre.length > 48 ? 9 : 12;
    text(centre, margin + indent, top + 2, w - indent - 120, font, true);
    text(doc.date, margin + w - 110, top + 4, 110, 9, false, muted, true);
    y = top + Math.max(21, height(centre, w - indent - 120, font, true) + 2);
    if (doc.address) {
      text(doc.address, margin + indent, y, w - indent, 9, false, muted);
      y += height(doc.address, w - indent, 9);
    }
    y = Math.max(y, top + (logo ? 30 : 21)) + 5;
    rect(margin, y, w, 0.8, "#BCD3D8");
    y += 13;
  }
  function room(h: number) {
    if (y + h > bottom) page();
    if (y + h > bottom) throw new UserError("A row or question is too tall for a page. Use shorter text or fewer columns.");
  }
  function para(s: string, size = 11, strong = false, color = navy, gap = 6) {
    if (doc.studentPages) { size *= .93; gap = Math.min(gap, 3); }
    if (doc.onePage) { size *= .9; gap = Math.min(gap, 3); }
    const h = height(s, w, size, strong);
    if (h > bottom - 60 && s.length > 1) {
      const mid = Math.floor(s.length / 2);
      const split = Math.max(s.lastIndexOf(" ", mid), Math.floor(mid / 2), 1);
      para(s.slice(0, split), size, strong, color, 0);
      para(s.slice(split).trimStart(), size, strong, color, gap);
      return;
    }
    room(h);
    text(s, margin, y, w, size, strong, color);
    y += h + gap;
  }
  function table(headers: string[], rows: string[][], right: boolean[], title = "", basis = "", register = false) {
    const font = doc.studentPages || doc.onePage || register || headers.length > 6 ? 9 : 9.5;
    const headFont = doc.biggerHeadings ? font + 2 : font;
    const weights = headers.map((s, i) => Math.min(2.4, Math.max(1, ...rows.slice(0, 40).map(row => Math.max(row[i].length, s.length) / 14))));
    if (doc.studentPages) weights[0] = 2.5;
    if (headers[0] === "Time") weights[0] = 1.9;
    const widths = register ? weights.map((_, i) => i ? (w - 132) / (headers.length - 1) : 132) : weights.map(v => w * v / weights.reduce((a, b) => a + b));
    const pad = register ? 2 : 6;
    // A column is never narrower than its longest word; the room comes from the columns with spare width.
    if (!register) {
      const need = headers.map((s, i) => Math.max(...[[s, true] as const, ...rows.slice(0, 40).map(row => [row[i], false] as const)]
        .flatMap(([value, strong]) => value.split(/\s+/).map(word => face(strong ? headFont : font, strong).widthOfString(word) + 2 * pad + 1))));
      const short = widths.reduce((sum, v, i) => sum + Math.max(0, need[i] - v), 0);
      const spare = widths.reduce((sum, v, i) => sum + Math.max(0, v - need[i]), 0);
      if (short > 0 && short <= spare) widths.forEach((v, i) => { widths[i] = v < need[i] ? need[i] : v - (v - need[i]) * short / spare; });
    }
    const blank = basis === "Blank fields to fill in";
    if (blank) basis = "";
    const rowHeight = (row: string[], head = false) => blank && !head ? 34 :
      Math.max(register ? Math.min(48, 330 / (rows.length + 1)) : 0,
        Math.max(...row.map((v, i) => height(v, widths[i] - 2 * pad, head ? headFont : font, head))) + (register || doc.onePage ? 1 : doc.studentPages ? 2 : 6));
    function draw(row: string[], h: number, index: number) {
      rect(margin, y, w, h, index < 0 ? navy : index % 2 ? light : "#FFFFFF");
      if ((register || blank) && index >= 0) rect(margin, y + h - .5, w, .5, "#94A9B2");
      let x = margin;
      row.forEach((v, i) => {
        if ((register || blank) && i) rect(x, y, .5, h, "#94A9B2");
        const offset = register || doc.studentPages ? (h - height(v, widths[i] - 2 * pad, index < 0 ? headFont : font, index < 0)) / 2 : 3.5;
        if (v) text(v, x + pad, y + offset, widths[i] - 2 * pad, index < 0 ? headFont : font, index < 0, index < 0 ? "#FFFFFF" : navy, right[i]);
        x += widths[i];
      });
      y += h;
    }
    const head = rowHeight(headers, true);
    const daily = rows.at(-1)?.[0] === "Daily total";
    const whole = title === "Weekly timetable" || daily && rows.length <= 4 || rows.length <= 3;
    const totalHeight = whole ? rows.reduce((sum, row) => sum + rowHeight(row), 0) : 0;
    const first = totalHeight && totalHeight + head < bottom - 110 ? totalHeight : rows.length ? rowHeight(rows[0]) : 26;
    room((title ? height(title, w, 13, true) + 3 : 0) + (basis ? height(basis, w, 9) + 6 : 0) + head + first);
    if (title) para(title, 13, true, navy, 3);
    if (basis) para(basis, 9, false, muted);
    draw(headers, head, -1);
    if (!rows.length) para(empty);
    rows.forEach((row, i) => {
      const h = rowHeight(row);
      // The last row never goes over to a new page on its own.
      const keep = rows.length > 3 && i === rows.length - 2 ? rowHeight(rows[i + 1]) + 10 : 0;
      if (y + h + keep > bottom) {
        page();
        room(head + h + (title ? height(title, w, 13, true) + 3 : 0));
        if (title) para(title, 13, true, navy, 3);
        draw(headers, head, -1);
      }
      draw(row, h, i);
    });
    rect(margin, y, w, 0.7, "#BAD4D6");
    y += 9;
  }
  function chart(g: Grid) {
    const series = g.columns.slice(1);
    if (!g.rows.length) { para(g.title, 13, true); para(empty); return; }
    const unit = series[0].type;
    const title = g.title + (unit === "rupees" ? "  (₹)" : unit === "percent" ? "  (%)" : "");
    const key = series.map(c => c.label);
    const values = g.rows.map(r => r.slice(1) as number[]);
    const names = g.rows.map(r => display(r[0], g.columns[0].type));
    const stacked = g.kind === "stacked";
    const low = Math.min(0, ...values.map(row => stacked ? row.reduce((s, n) => s + Math.min(n, 0), 0) : Math.min(...row)));
    const high = Math.max(0, ...values.map(row => stacked ? row.reduce((s, n) => s + Math.max(n, 0), 0) : Math.max(...row)));
    const raw = Math.max(high, -low) / 4 || 1;
    const base = 10 ** Math.floor(Math.log10(raw));
    const step = unit === "percent" && raw <= 25 ? 25 : base * [1, 2, 2.5, 5, 10].find(n => n * base >= raw)!;
    const min = Math.floor(low / step) * step, max = unit === "percent" && high <= 100 ? 100 : Math.ceil(high / step) * step;
    const donut = g.kind === "donut";
    if (donut && names.length > 12) throw new UserError("Choose at most 12 categories for a doughnut.");
    const count = 12;
    for (let offset = 0; offset < names.length; offset += count) {
      const subset = names.slice(offset, offset + count);
      const legend = donut ? subset.map((n, i) => n + "   " + display(values[i][0], unit)) : key.length > 1 ? key : [];
      const legendW = donut ? w - 225 : w / (legend.length || 1);
      const heights = [0, ...legend.map(l => height(l, legendW - 17, 9) + 4)];
      const labelW = (w - 68) / subset.length;
      const labelH = Math.max(...subset.map(l => height(l, labelW - 4, 8)));
      const plot = 122;
      const h = donut ? Math.max(190, heights.reduce((a, b) => a + b)) : plot + 28 + labelH + Math.max(...heights);
      room(h + height(title, w, 13, true) + height(g.basis, w, 9) + 22);
      para(title, 13, true, navy, 2);
      if (g.basis) para(g.basis, 9, false, muted);
      let top = y;
      const color = (i: number) => palette[i % palette.length];
      legend.forEach((l, i) => {
        const x = margin + (donut ? 217 : i * legendW);
        rect(x, top + 3, 8, 8, color(i));
        text(l, x + 13, top, legendW - 15, 9);
        if (donut) top += heights[i + 1];
      });
      if (donut) {
        const sum = values.reduce((n, r) => n + r[0], 0);
        let angle = -Math.PI / 2;
        if (sum) values.forEach(([v], i) => {
          const end = angle + Math.PI * 2 * v / sum;
          if (v) {
            // PDFKit has arc() at runtime, but its separate type package omits it.
            const pen = d as typeof d & { arc(x: number, y: number, radius: number, start: number, end: number): typeof d };
            pen.moveTo(margin + 95, y + 92);
            pen.arc(margin + 95, y + 92, 83, angle, end).closePath().fill(color(i));
          }
          angle = end;
        });
        d.circle(margin + 95, y + 92, 49).fill("#FFFFFF");
        text(display(sum, unit), margin + 55, y + 83, 85, 11, true);
      } else {
        top += Math.max(...heights) + 11;
        const scale = (v: number) => top + plot * (max - v) / (max - min || 1);
        const x0 = margin + 68;
        for (let i = 0; i <= Math.round((max - min) / step); i++) {
          const v = min + step * i;
          if (i && max === min) break;
          rect(x0, scale(v), w - 68, 0.45, "#C4D5DA");
          text(display(v, unit), margin, scale(v) - 6, 62, 8, false, muted, true);
        }
        subset.forEach((label, i) => {
          const x = x0 + labelW * i;
          face(8, false).fillColor(navy).text(label, x + 2, top + plot + 6, { width: labelW - 4, align: "center" });
          let pos = 0, neg = 0;
          values[i + offset].forEach((v, j) => {
            if (g.kind === "line") {
              const cx = x + labelW / 2;
              if (i) d.moveTo(cx - labelW, scale(values[i + offset - 1][j])).lineTo(cx, scale(v)).lineWidth(1.7).stroke(color(j));
              d.circle(cx, scale(v), 2.8).fill(color(j));
            } else {
              const start = stacked ? (v >= 0 ? pos : neg) : 0;
              if (v >= 0) pos += v; else neg += v;
              const bw = Math.min(55, labelW * 0.75) / (stacked ? 1 : series.length);
              rect(x + (labelW - bw * (stacked ? 1 : series.length)) / 2 + (stacked ? 0 : j * bw),
                scale(Math.max(start, start + v)), bw, Math.abs(scale(start) - scale(start + v)), color(j));
            }
          });
        });
      }
      y += h + 12;
    }
  }
  const sets: { title: string; start: number; end: number }[] = [];
  function paper(p: Paper) {
    const startPage = d.bufferedPageRange().count - 1;
    if (!p.keyOnly && !p.sheetOnly) {
      if (p.title !== doc.title) para(p.title, 15, true);
      instructions(p).forEach(s => para(s, 10));
      questionText = true;
      let section = "";
      for (let i = 0; i < p.questions.length;) {
        const q = p.questions[i];
        const pair = p.questions[i + 1];
        if (q.hindi) {
          const width = (w - 24) / 2;
          const both = [q, q.hindi];
          const choices = both.map(item => item.options.join("\n"));
          const h = Math.max(...both.map((a, j) => height(a.stem, width, 10, true) + height(choices[j], width, 10))) + 12;
          if (section !== q.section || y + h > bottom) {
            section = q.section;
            room(h + 38);
            para(section, 12, true, teal);
          }
          room(h);
          rect(margin + w / 2, y, .55, h - 5, "#BCD3D8");
          both.forEach((a, j) => {
            const x = margin + j * (width + 24);
            text(a.stem, x, y, width, 10, true);
            text(choices[j], x, y + height(a.stem, width, 10, true) + 2, width, 10);
          });
          y += h;
          i++;
          continue;
        }
        if (longQuestion(q)) {
          room(90);
          if (section !== q.section) para(section = q.section, 12, true, teal);
          para(q.stem, 10.5, true);
          q.options.forEach(option => para(option, 10));
          if (!q.options.length) {
            room(66);
            for (let k = 1; k <= 3; k++) rect(margin, y + k * 18, w, .4, "#B5C9CF");
            y += 66;
          }
          i++;
          continue;
        }
        const two = pair && q.section === pair.section && !longQuestion(pair);
        const width = two ? (w - 24) / 2 : w;
        const group = two ? [q, pair] : [q];
        const choices = group.map(a => {
          const line = a.options.join("   ");
          return face(9.5).widthOfString(line) <= width ? line : optionLines(a.options).join("\n");
        });
        const h = Math.max(...group.map((a, j) => height(a.stem, width, 10, true) + (a.options.length ? height(choices[j], width, 9.5) : 48))) + 4;
        if (section !== q.section || y + h > bottom) {
          section = q.section;
          room(h + height(section, w, 12, true) + 6);
          para(section, 12, true, teal);
        }
        room(h);
        if (two) rect(margin + w / 2, y, 0.55, h - 3, "#BCD3D8");
        group.forEach((a, j) => {
          const x = margin + j * (width + 24);
          text(a.stem, x, y, width, 10, true);
          const top = y + height(a.stem, width, 10, true) + 1;
          if (a.options.length) text(choices[j], x, top, width, 9.5);
          else for (let k = 1; k <= 3; k++) rect(x, top + 15 * k, width, .4, "#B5C9CF");
        });
        i += group.length;
        y += h;
      }
      questionText = false;
      if (p.rough) {
        page(false);
        para("Rough work", 18, true);
        para(p.title, 11, true, teal);
        for (let line = y + 24; line < bottom; line += 24) rect(margin, line, w, .45, "#ADBDC6");
      }
    }
    if (p.sheet || p.sheetOnly) {
      for (let start = 0; start < p.questions.length; start += 100) {
        if (!p.sheetOnly || start) {
          page(false);
          para("Answer sheet", 19, true);
        }
        para(p.title, 11, true, teal);
        fields.forEach(s => para(s, 10));
        para("Fill the circle for each chosen option. Write numerical answers on the line.", 10);
        const entries = p.questions.slice(start, start + 100);
        const perCol = Math.ceil(entries.length / 4);
        const step = Math.min(30, (bottom - y - 42) / perCol);
        entries.forEach((q, i) => {
          const x = margin + Math.floor(i / perCol) * w / 4, top = y + (i % perCol) * step;
          if (i % 5 === 0) rect(x, top, w / 4 - 4, .5, "#BCD3D8");
          text(String(start + i + 1), x, top + 4, 20, 9, true);
          if (!q.options.length) rect(x + 23, top + 15, w / 4 - 32, .55, muted);
          else q.options.forEach((_, j) => {
            const cx = x + 30 + j * Math.min(8 * 72 / 25.4, (w / 4 - 30) / q.options.length);
            d.circle(cx, top + 11, 2.25 * 72 / 25.4).lineWidth(.75).stroke(muted);
            text(String.fromCharCode(65 + j), cx - 2.6, top + 4.5, 10, 9, false, muted);
          });
        });
        y += perCol * step + 18;
        para(signatures, 10);
      }
    }
    if (p.keyOnly && p.solutions !== "only") {
      para(p.title, 11, true, teal);
      para("Quick marking key", 14, true, teal);
      for (const row of keyRows(p)) {
        room(18);
        row.forEach((answer, j) => text(answer, margin + j * w / row.length, y, w / row.length - 4, 10, true));
        y += 18;
      }
    }
    if (p.keyOnly && p.solutions !== "separate") {
      if (p.solutions !== "only" && p.questions.length > 10) page(false);
      else y += 10;
      para(p.title + "  /  Solutions", 14, true, teal);
      questionText = true;
      const width = (w - 20) / 2;
      for (let i = 0; i < p.questions.length; i += 2) {
        const pair = p.questions.slice(i, i + 2);
        const h = Math.max(...pair.map(q => height(q.solution!, width, 9.5))) + 7;
        if (h > bottom - 60) {
          pair.forEach(q => para(q.solution!, 10));
          continue;
        }
        room(h);
        pair.forEach((q, j) => text(q.solution!, margin + j * (width + 20), y, width, 9.5));
        y += h;
      }
      questionText = false;
    }
    sets.push({ title: p.title, start: startPage, end: d.bufferedPageRange().count });
  }

  if (doc.print?.ids) {
    const mm = 72 / 25.4, width = 85.6 * mm, cardHeight = 53.98 * mm, gap = 4 * mm;
    doc.print.ids.forEach(([name, batch, roll], i) => {
      if (i % 8 === 0) d.addPage({ size, margin: 0 });
      const x = (d.page.width - 2 * width - gap) / 2 + (i % 2) * (width + gap);
      const top = (d.page.height - 4 * cardHeight - 3 * gap) / 2 + Math.floor(i % 8 / 2) * (cardHeight + gap);
      if (x < 29 + extra || top < 29 + extra) throw new UserError("Choose standard margins for eight ID cards per page.");
      d.rect(x, top, width, cardHeight).lineWidth(.65).stroke(navy);
      const label = centre + "   /   Student ID";
      const details = [batch, roll].filter(Boolean).join("\n");
      const col = width - 92, h = height(name, col, 13, true);
      if (height(label, width - 20, 10, true) > 23 || h + height(details, col, 10) > 76)
        throw new UserError("Shorten the centre, student or batch name to fit the ID card.");
      text(label, x + 10, top + 6, width - 20, 10, true);
      rect(x, top + 31, width, 1, teal);
      text(name, x + 10, top + 40, col, 13, true);
      text(details, x + 10, top + 44 + h, col, 10);
      d.rect(x + width - 72, top + 40, 62, 78).lineWidth(.5).stroke(muted);
      text("Photo", x + width - 53, top + 72, 40, 9, false, muted);
      text("Student signature __________________    Centre seal", x + 10, top + 129, width - 20, 9);
    });
    const parts = d.bufferedPageRange().count;
    d.end();
    return { bytes: await done, parts };
  }
  if (doc.print) {
    const { pages, framed, landscape } = doc.print;
    const start = () => {
      d.addPage({ size, layout: landscape ? "landscape" : "portrait", margin: 0 });
      w = d.page.width - 88 - extra * 2;
      y = 44 + extra;
      if (logo) d.image(logo, y, y - 6, { fit: [28, 28] });
      if (doc.address) text(doc.address, y + (logo ? 33 : 0), y, w - 33, 9, false, muted);
      if (logo || doc.address) y += Math.max(25, height(doc.address ?? "", w - 33, 9) + 3);
      if (signature) text(signature, 44 + extra, d.page.height - 49 - extra, w, 9, true, navy, true);
      if (framed) for (const inset of [30 + extra, 34 + extra]) d.rect(inset, inset, d.page.width - inset * 2, d.page.height - inset * 2).lineWidth(1).stroke(teal);
    };
    for (const rows of pages) {
      start();
      for (const row of rows) {
        const { style, values, centred } = row;
        let size = doc.onePage ? Math.max(8, row.size * .87) : row.size;
        // A wrapped recipient name must leave room for the signature on the same certificate.
        if (style === "name") {
          while (size > 12 && height(values[0], w - 12, size, true) + 6 > row.height) size--;
        }
        const strong = ["centre", "title", "name", "head", "section"].includes(style);
        const widths = values.map((_, i) => style === "photo" || style === "caption" ? i ? w * .19 : w * .81 : w / values.length);
        const heights = values.map((v, i) => height(v, widths[i] - 12, size, strong));
        const h = Math.max(doc.onePage ? row.height * .78 : row.height, ...heights.map(n => n + 6));
        if (y + h > d.page.height - extra - (signature ? 59 : 34)) start();
        let x = 44 + extra;
        values.forEach((value, i) => {
          const width = widths[i];
          if (style === "head") rect(x, y, width, h, navy);
          if (style === "cell" || style === "photo" && i) d.rect(x, y, width, h).lineWidth(.6).stroke("#A4BDC3");
          if (style === "field") rect(x + 5, y + h - 2, width - 10, .6, muted);
          if (style === "signature") rect(x + width * .19, y, width * .62, .7, muted);
          if (style === "photo" && !i && value) {
            const [name, ...details] = value.split("\n");
            const info = details.join("\n");
            const nameHeight = height(name, width - 12, size, true);
            const top = y + (h - nameHeight - height(info, width - 12, 11) - 4) / 2;
            face(size, true).fillColor(navy).text(name, x + 6, top, { width: width - 12, align: "center" });
            face(11).fillColor(navy).text(info, x + 6, top + nameHeight + 4, { width: width - 12, align: "center" });
            x += width;
            return;
          }
          face(size, strong).fillColor(style === "head" ? "#FFFFFF" : ["centre", "name", "section"].includes(style) ? teal : navy)
            .text(value, x + 6, y + (h - heights[i]) / 2, { width: width - 12, align: centred || style === "photo" && i ? "center" : "left" });
          x += width;
        });
        y += h;
      }
    }
    const parts = d.bufferedPageRange().count;
    d.end();
    return { bytes: await done, parts };
  }
  const landscape = !doc.letters && !doc.blocks.some(b => b.type === "paper") &&
    (doc.landscape ?? doc.blocks.some(b => b.type === "table" && b.columns.length > 6 || b.type === "chart" && b.rows.length > 9));
  page(landscape);
  const register = doc.blocks.some(b => b.type === "table" && b.register);
  if (!doc.letters && !doc.studentPages) para(doc.title, doc.biggerHeadings ? 28 : register ? 15 : 23, true, navy, 3);
  if (doc.subtitle) para(doc.subtitle, 11, false, muted);
  if (!doc.letters && !register) y += 7;
  let letter = 0;
  for (const [i, b] of doc.blocks.entries()) {
    switch (b.type) {
      case "heading": {
        const name = doc.studentPages && (!i || doc.blocks[i - 1].type === "page_break");
        if (doc.studentPages && b.text === "Teacher’s comments") {
          // Leave real writing space on quiet months without inventing advice or grades.
          if (bottom - y > 265) {
            const top = Math.max(y + 12, bottom - 290);
            for (const [i, label] of ["A question I want to ask", "What I will practise next"].entries()) {
              text(label, margin, top + i * 62, w, 12, true, teal);
              rect(margin, top + i * 62 + 43, w, .6, "#94A9B2");
            }
            y = top + 121;
          }
          const start = Math.max(y + 3, bottom - 149);
          const line = (bottom - start - 36) / 4;
          if (line < 10) throw new UserError("The comments area needs more space on this student report.");
          text(b.text, margin, start, w, 13, true, teal);
          for (let j = 1; j <= 4; j++) rect(margin, start + 16 + line * j, w, .6, "#94A9B2");
          text("Teacher’s signature ___________________________      Date __________________", margin, bottom - 12, w, 10, false, navy);
          break;
        }
        // A heading moves over together with the start of what it heads.
        const next = doc.blocks[i + 1]?.type;
        room(next === "chart" ? 320 : next === "table" ? 140 : next === "stats" || next === "paper" ? 110 : 75);
        para(b.text, name ? 22 : doc.biggerHeadings ? 18 : 14, true, name ? navy : teal);
        break;
      }
      case "paragraph": case "list":
        for (let line of lines(b)) {
          // Options typed after one another go on lines of their own.
          if (/\(?A[).]\s.*\s\(?B[).]\s.*\s\(?C[).]\s/.test(line)) line = line.replace(/\s+(?=\(?[A-D][).]\s)/g, "\n     ");
          if (/study plan/i.test(doc.title)) para(line, 10.5, false, navy, 3);
          else para(line);
        }
        break;
      case "table": table(labels(b), b.rows.map(r => cells(b, r)), b.columns.map(c => numeric(c.type)), b.title, b.basis, b.register); break;
      case "chart":
        chart(b);
        if (b.columns.length > 2) table(labels(b), b.rows.map(row => cells(b, row)), b.columns.map(c => numeric(c.type)), b.title);
        break;
      case "stats":
        for (let k = 0; k < b.items.length; k += b.items.length === 5 ? 5 : 3) {
          const row = b.items.slice(k, k + (b.items.length === 5 ? 5 : 3)), width = w / row.length;
          const valueSize = doc.studentPages ? 14 : 17;
          const h = Math.max(...row.map(s => height(s.label, width - 24, 10) + height(display(s.value, s.unit), width - 24, valueSize, true))) + (doc.studentPages ? 10 : 17);
          room(h);
          row.forEach((s, j) => {
            const x = margin + j * width;
            rect(x, y, width - 5, h, light);
            text(s.label, x + 9, y + 6, width - 24, 10, false, muted);
            text(display(s.value, s.unit), x + 9, y + 8 + height(s.label, width - 24, 10), width - 24, valueSize, true, teal);
          });
          y += h + 8;
        }
        break;
      case "paper": paper(b); break;
      case "page_break":
        if (doc.letters === "half" && ++letter % 2) {
          const mid = d.page.height / 2;
          if (y > mid - 8) throw new UserError("These letters need full pages.");
          if (signature) text(signature, margin, mid - 23, w, 9, true, navy, true);
          rect(margin, mid, w, .5, "#BCD3D8");
          masthead(mid);
        } else if (i < doc.blocks.length - 1 && y > 58) {
          page(landscape);
          if (doc.studentPages && d.bufferedPageRange().count % 8 === 0) await new Promise(resolve => setTimeout(resolve, 0));
        }
        break;
    }
  }
  const parts = d.bufferedPageRange().count;
  for (let i = 0; i < parts; i++) {
    if (doc.letters && !signature) break;
    d.switchToPage(i);
    const foot = d.page.height - 50 - extra;
    rect(margin, foot, d.page.width - 2 * margin, 0.6, "#BCD3D8");
    const set = sets.find(s => i >= s.start && i < s.end);
    const pageLabel = doc.studentPages ? "Student progress" : set ? set.title + " · Page " + (i + 1 - set.start) + " of " + (set.end - set.start) : "Page " + (doc.pageNumber ?? i + 1) + " of " + (doc.pageCount ?? parts);
    if (!doc.letters) text(pageLabel, margin, foot + 6, d.page.width - margin * 2, 9, false, muted, true);
    if (signature || !set) text(signature || centre, margin, foot + 6, d.page.width - 2 * margin - 120, 9, false, muted);
  }
  d.end();
  return { bytes: await done, parts };
}
