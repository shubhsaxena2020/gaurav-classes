import PptxGenJS from "pptxgenjs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { UserError } from "@/lib/errors";
import { cells, display, labels, lines, numeric, type DocumentSpec, type Grid, type Output } from "./spec";

const navy = "153651", teal = "00796F", muted = "506D7F", white = "FFFFFF";
const colors = [teal, "346298", "D57837", "765D96", "60802D", "AA4965"];
const font = "Calibri";
const fit = { fontFace: font, fit: "shrink", margin: 0, valign: "middle" } as const;
const width = 12.05;
export async function slides(doc: DocumentSpec): Promise<Output> {
  const centre = doc.centre ?? "";
  const deck = new PptxGenJS();
  deck.layout = "LAYOUT_WIDE";
  deck.title = doc.title;
  deck.author = centre;
  deck.theme = { headFontFace: font, bodyFontFace: font };
  let parts = 0;
  let current: ReturnType<typeof deck.addSlide> | undefined;
  function slide(title: string, note = "", cover = false) {
    if (++parts > 200) throw new UserError("Split this presentation into shorter reports.");
    const s = current = deck.addSlide();
    s.addNotes(["Source", centre, note || doc.title, doc.date].filter(Boolean).join(" · "));
    s.background = { color: cover ? navy : white };
    if (cover) {
      // Keep the largest type clear of the cover illustration.
      for (const [i, h] of [1.45, 2.6, 3.95].entries())
        s.addShape(deck.ShapeType.roundRect, { x: 10.18 + i * .78, y: 5.7 - h, w: .56, h,
          rectRadius: .1, fill: { color: ["3C7382", "54B8AB", "89E3CB"][i] }, line: { transparency: 100 } });
    }
    if (doc.logo) s.addImage({ data: doc.logo, x: .64, y: .13, w: .52, h: .52 });
    const footer = [doc.address, doc.signature && doc.signature + " __________"].filter(Boolean).join("       ");
    if (footer) s.addText(footer, { ...fit, x: .64, y: 6.99, w: 11.34, h: .32, fontSize: 18, color: cover ? white : muted });
    s.addText(centre.toUpperCase(), { ...fit, x: doc.logo ? 1.25 : .64, y: .29, w: 7.95, h: .31, fontSize: 18, bold: true, charSpacing: 2, color: cover ? "7EE4CB" : teal });
    s.addText(doc.date, { ...fit, x: 9.5, y: .29, w: 3.2, h: .31, fontSize: 18, color: cover ? white : muted, align: "right" });
    s.addText(title, { ...fit, x: .64, y: cover ? 1.65 : .76, w: cover ? 9.1 : width, h: cover ? 2.1 : .86,
      fontSize: cover ? title.length > 43 ? 37 : 50 : title.length > 65 ? 24 : 34, color: cover ? white : navy, bold: true });
    if (note) s.addText(note, { ...fit, x: .64, y: cover ? 4 : 1.65, w: cover ? 9.1 : width, h: cover ? 1.45 : .48,
      fontSize: cover ? 22 : 18, color: cover ? "BCE5E2" : muted });
    s.addShape(deck.ShapeType.line, { x: .64, y: 6.91, w: 11.34, h: 0, line: { color: cover ? "48CCB2" : "C6DADC", width: 1.2 } });
    s.addText(String(parts).padStart(2, "0"), { ...fit, x: 12.1, y: 6.71, w: .58, h: .38, align: "right", fontSize: 18, color: cover ? white : teal });
    return s;
  }
  function prose(title: string, value: string) {
    const chunks = doc.slideLimit && value.length <= 650 ? [value] : value.match(/[\s\S]{1,380}(?:\s|$)|[\s\S]{1,380}/g) ?? [];
    for (const chunk of chunks.slice(0, doc.slideLimit ? doc.slideLimit - parts : undefined)) {
      const text = chunk.trim().replace(/\n{2,}/g, "\n");
      const paragraphs = text.split("\n");
      if (paragraphs.length === 2 && paragraphs[0].length <= 48 && paragraphs[1].length <= 160) {
        const s = slide(title);
        s.addShape(deck.ShapeType.rect, { x: .64, y: 2.1, w: 5.42, h: 3.95, fill: { color: "E1F4EF" }, line: { transparency: 100 } });
        s.addText(paragraphs[0], { ...fit, x: .96, y: 2.4, w: 4.78, h: 3.35, fontSize: 35, bold: true, color: teal, align: "center" });
        s.addText(paragraphs[1], { ...fit, x: 6.58, y: 2.18, w: 5.92, h: 3.8, fontSize: 25, color: navy });
        continue;
      }
      let size = text.length > 180 ? 21 : 27;
      const gap = paragraphs.length > 5 ? 3 : 10;
      // Office can let explicit paragraph breaks spill outside an auto-fit text box.
      for (; size >= 18; size--) {
        const capacity = Math.floor(width * 72 / (size * .58));
        const rows = paragraphs.reduce((n, p) => n + Math.max(1, Math.ceil(p.length / capacity)), 0);
        if (rows * size * 1.26 + paragraphs.length * gap <= 4.3 * 72) break;
      }
      if (size < 18) throw new UserError("Shorten the paragraphs or allow more slides to keep the text readable.");
      slide(title).addText(text, { ...fit, x: .64, y: 2, w: width, h: 4.3, fontSize: size, color: navy, paraSpaceAfter: gap });
    }
  }
  function table(g: Grid) {
    const n = g.columns.length;
    const size = 18;
    const colW = width / n;
    const capacity = Math.max(5, Math.floor((colW - .22) * 72 / (size * .62)));
    const lineCount = (s: string) => s.split("\n").reduce((a, x) => a + Math.max(1, Math.ceil(x.length / capacity)), 0);
    const rowHeight = (row: string[]) => .18 + Math.max(...row.map(lineCount)) * size / 52;
    const header = labels(g);
    const rows = g.rows.map(r => cells(g, r));
    for (let i = 0; i < rows.length;) {
      if (doc.slideLimit && parts >= doc.slideLimit) break;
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
      const extra = Math.min(.45, (4.3 - used) / rowH.length);
      if (extra > 0) rowH.forEach((h, j) => rowH[j] = h + extra);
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
    const chunk = donut ? 12 : 15;
    const ordered = line || donut || g.ordered ? g.rows : [...g.rows].sort((a, b) => Number(b[1]) - Number(a[1]));
    for (let i = 0; i < g.rows.length; i += chunk) {
      if (doc.slideLimit && parts >= doc.slideLimit) break;
      const rows = ordered.slice(i, i + chunk);
      const labels = rows.map(r => display(r[0], g.columns[0].type));
      const series = g.columns.slice(1).map((c, j) => ({ name: c.label, labels, values: rows.map(r => r[j + 1] as number) }));
      const primary = series[0], values = primary.values;
      const high = Math.max(...values), low = Math.min(...values);
      const leader = labels[values.indexOf(high)];
      const best = display(high, unit);
      const tied = values.filter(v => v === high).length > 1;
      const subject = primary.name === "Test average" ? leader.split(" · ")[0] : leader;
      const title = g.rows.length === 1 ? primary.name + " for " + subject + " was " + best :
        tied ? primary.name + " peaked at " + best :
        unit === "rupees" && /collect|net fees/i.test(primary.name) && g.kind !== "stacked" && /branch|batch|centre/i.test(g.columns[0].label)
          ? subject + " collected the most, " + best
          : subject + " had the highest " + primary.name.toLowerCase() + (g.rows.length > chunk ? " shown" : "") + ", " + best;
      const s = g.ordered && g.title ? slide(g.title, [primary.name, g.basis].filter(Boolean).join("   /   "))
        : slide(title, [g.title, g.basis].filter(Boolean).join("   /   "));
      const figures = rows.length === 1 ? series.map(a => [a.name, display(a.values[0], unit)]) :
        [[tied ? "Joint highest" : leader, best], [labels[values.indexOf(low)], display(low, unit)]];
      if (rows.length > 1 && unit === "rupees") figures.unshift(["Total shown", display(values.reduce((sum, n) => sum + Math.round(n * 100), 0) / 100, unit)]);
      s.addShape(deck.ShapeType.line, { x: 9.01, y: 2.3, w: 0, h: 4.15, line: { color: "B6D5D5", width: 1.5 } });
      figures.slice(0, 3).forEach(([label, value], index) => {
        const y = 2.34 + (index + .5) * 4.2 / Math.min(3, figures.length) - .7;
        s.addText(value, { ...fit, x: 9.4, y, w: 3.3, h: .6, bold: true, fontSize: 26, color: teal });
        s.addText(label, { ...fit, x: 9.4, y: y + .61, w: 3.25, h: .55, fontSize: 18, color: muted });
      });
      s.addChart(donut ? deck.ChartType.doughnut : line ? deck.ChartType.line : deck.ChartType.bar, series, {
        x: .65, y: 2.22, w: 8.08, h: 4.38, chartColors: !donut && series.length === 1 ? [colors[0]] : colors,
        showLegend: donut || series.length > 1, legendPos: donut ? "r" : "b",
        legendFontSize: 18, dataLabelFontSize: 18, showLabel: donut, showPercent: donut, showValue: !donut && series.length === 1, dataLabelFormatCode: fmt, dataLabelPosition: line ? "t" : "outEnd",
        valAxisHidden: series.length === 1, valGridLine: { style: "none" }, catGridLine: { style: "none" }, valAxisLabelFormatCode: fmt, catAxisLabelFontSize: 18, valAxisLabelFontSize: 18, lineSize: 3,
        ...(Math.min(...series.flatMap(s => s.values)) >= 0 ? { valAxisMinVal: 0 } : {}),
        ...(unit === "percent" && Math.max(...series.flatMap(s => s.values)) <= 100 ? { valAxisMaxVal: 100 } : {}),
        barDir: labels.some(l => l.length > 15) ? "bar" : "col", barGrouping: g.kind === "stacked" ? "stacked" : "clustered",
      });
    }
  }
  // Keep short explanations and examples with their heading when a slide budget is supplied.
  if (doc.slideLimit && doc.blocks.every(b => ["heading", "list", "paragraph", "page_break", "speaker_notes"].includes(b.type))) {
    const groups: { title: string; body: string[]; notes?: string[] }[] = [];
    for (const block of doc.blocks) {
      if (block.type === "heading") groups.push({ title: block.text, body: [] });
      if (block.type === "speaker_notes" && groups.length) (groups.at(-1)!.notes ??= []).push(block.text);
      if (block.type !== "list" && block.type !== "paragraph") continue;
      if (!groups.length) groups.push({ title: doc.title, body: [] });
      groups.at(-1)!.body.push(...lines(block));
    }
    const sections = groups.filter(g => g.body.length);
    while (sections.length >= doc.slideLimit) {
      const last = sections.pop()!;
      sections.at(-1)!.body.push(last.title, ...last.body);
      if (last.notes) (sections.at(-1)!.notes ??= []).push(...last.notes);
    }
    if (sections.some(g => g.body.join(" ").length > 650))
      throw new UserError("The text needs more slides at reading size. Shorten it or raise the slide limit.");
    doc = { ...doc, blocks: sections.flatMap(g => [
      { type: "heading" as const, text: g.title }, { type: "paragraph" as const, text: g.body.join("\n") },
      ...g.notes ? [{ type: "speaker_notes" as const, text: g.notes.join("\n") }] : [],
    ]) };
  }
  // When narrative would consume the budget, give the requested tables and
  // figures the same priority as charts, including one-row chart fallbacks.
  if (doc.slideLimit && doc.blocks.filter(b => b.type !== "heading" && b.type !== "page_break").length >= doc.slideLimit) {
    const priority = (b: typeof doc.blocks[number]) => b.type === "table" || b.type === "stats";
    doc = { ...doc, blocks: [...doc.blocks.filter(priority), ...doc.blocks.filter(b => !priority(b))] };
  }
  const records = doc.blocks.filter((b): b is Grid => (b.type === "chart" || b.type === "table") && b.rows.length > 0);
  const graphs = records.filter(g => g.type === "chart");
  // Keep source tables intact. A numeric table can supply a chart when the
  // model provided only a table or just one series for a presentation.
  const extra: Grid[] = [];
  for (const g of records) {
    if (graphs.length + extra.length >= 2 || g.type !== "table" || g.rows.length <= 3 || g.columns.length < 2) continue;
    const label = g.columns.findIndex(c => c.type === "text" || c.type === "date");
    if (label < 0) continue;
    for (const [index, col] of g.columns.entries()) {
      if (!numeric(col.type) || !g.rows.every(r => typeof r[index] === "number")) continue;
      const subset = g.rows.length > 12 ? [...g.rows].sort((a, b) => Number(b[index]) - Number(a[index])).slice(0, 6) : g.rows;
      extra.push({ ...g, type: "chart", kind: "bar", columns: [g.columns[label], col],
        basis: [g.basis, subset !== g.rows && "Highest six by " + col.label].filter(Boolean).join(" · "),
        rows: subset.map(r => [r[label], r[index]]) });
      if (graphs.length + extra.length >= 2) break;
    }
  }
  for (const b of doc.blocks) {
    if (b.type !== "stats" || graphs.length + extra.length >= 2) continue;
    for (const [unit, items] of Map.groupBy(b.items, item => item.unit)) {
      if (items.length < 2 || !numeric(unit) || !items.every(item => typeof item.value === "number") || graphs.length + extra.length >= 2) continue;
      extra.push({ type: "chart", kind: "bar", title: doc.title, basis: "Summary figures",
        columns: [{ key: "label", label: "Measure", type: "text" }, { key: "value", label: "Value", type: unit }],
        rows: items.map(item => [item.label, item.value]) });
    }
  }
  const single = [...graphs, ...extra];
  if (single.length === 1 && single[0].rows.length > 1 && single[0].rows.length <= (single[0].kind === "donut" ? 12 : 9)) {
    const g = single[0], unit = g.columns[1].type;
    const high = Math.max(...g.rows.map(r => Number(r[1])));
    extra.push({ ...g, kind: "bar", title: "Gap to the highest " + g.columns[1].label.toLowerCase(),
      columns: [g.columns[0], { key: "gap", label: unit === "percent" ? "Gap in percentage points" : "Gap", type: unit === "percent" ? "number" : unit }],
      rows: g.rows.map(r => [r[0], Math.round((high - Number(r[1])) * 1000) / 1000]) });
  }
  // Prefer the requested content over automatically derived comparisons.
  if (doc.slideLimit) extra.length = Math.min(extra.length, Math.max(0, doc.slideLimit - 1 - graphs.length -
    doc.blocks.filter(b => b.type !== "chart" && b.type !== "heading" && b.type !== "page_break").length));
  slide(doc.title, doc.subtitle, true);
  const chartsFirst = !!doc.slideLimit;
  if (chartsFirst) for (const g of [...graphs, ...extra].slice(0, doc.slideLimit! - 1)) chart(g);
  else if (!graphs.length) for (const g of extra) chart(g);
  let heading = "";
  for (const b of doc.blocks) {
    if (doc.slideLimit && parts >= doc.slideLimit) break;
    if (b.type === "heading") {
      heading = b.text;
      continue;
    }
    if (b.type === "page_break") continue;
    if (b.type === "speaker_notes") { current!.addNotes("Speaker: " + b.text); continue; }
    if (b.type === "paragraph") prose(heading || doc.title, lines(b).join("\n"));
    if (b.type === "list") for (let k = 0; k < b.items.length; k += 4) {
      if (doc.slideLimit && parts >= doc.slideLimit) break;
      const s = slide(heading || doc.title);
      const batch = b.items.slice(k, k + 4), h = 4.5 / batch.length;
      batch.forEach((value, j) => {
        const y = 1.92 + j * h;
        s.addText(String(k + j + 1).padStart(2, "0"), { ...fit, x: .64, y, w: 1.1, h, fontSize: 32, color: teal, bold: true });
        s.addText(value, { ...fit, x: 1.95, y, w: 10.6, h, fontSize: 23, color: navy });
      });
    }
    if (b.type === "stats") {
      for (let i = 0; i < b.items.length; i += 3) {
        if (doc.slideLimit && parts >= doc.slideLimit) break;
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
      if (!grid.rows.length) { heading = ""; continue; }
      else if (b.type === "table") table(grid);
      else {
        if (!chartsFirst) chart(grid);
        if (grid.columns.length > 2) table(grid);
      }
    }
    heading = "";
  }
  if (graphs.length && !chartsFirst) for (const g of extra) chart(g);
  if (parts === 1) throw new UserError("Choose records or text to include in the presentation.");
  // PptxGenJS declares a master per slide even when all slides share one master.
  const files = unzipSync(await deck.write({ outputType: "nodebuffer" }) as Uint8Array);
  const manifest = "[Content_Types].xml";
  // Native tables can reuse a text shape's ID. This deck has no connectors or shape animations.
  for (const path of Object.keys(files).filter(p => /^ppt\/slides\/slide\d+\.xml$/.test(p))) {
    let id = 0;
    files[path] = strToU8(strFromU8(files[path]).replace(/<p:cNvPr id="\d+"/g, () => '<p:cNvPr id="' + ++id + '"'));
  }
  files[manifest] = strToU8(strFromU8(files[manifest]).replace(/<Override PartName="\/(ppt\/slideMasters\/slideMaster\d+\.xml)"[^>]*\/>/g,
    (entry, path) => files[path] ? entry : ""));
  return { bytes: Buffer.from(zipSync(files, { level: 3 })), parts };
}
