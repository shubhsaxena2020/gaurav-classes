/**
 * PDF renderer on pdf-lib (pure JS, standard Helvetica, no WASM, no fonts on disk). Loaded ONLY through render/index.ts
 * via dynamic import. Layout is code-owned: A4, fixed margins, word wrap by measured width, nothing is drawn outside
 * the margins (long tokens are hard-broken). Characters outside WinAnsi become "?" (English-only release).
 */
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { Audience, DocSpec } from "../docspec";
import { LIMITS } from "../limits";
import { cellText, chartRows, forAudience, questionLines } from "./common";

const W = 595.28;
const H = 841.89;
const M = 50;
const BODY = 10.5;
const LEAD = 1.35;

export class RenderTooBig extends Error {}

export async function renderPdf(input: DocSpec, audience: Audience = "student"): Promise<Buffer> {
  const spec = forAudience(input, audience);
  const doc = await PDFDocument.create();
  doc.setTitle(spec.title.slice(0, 120));
  doc.setProducer("Gaurav Classes");
  doc.setCreator("Gaurav Classes harness");
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mon = await doc.embedFont(StandardFonts.Courier);
  const supported = new Set(reg.getCharacterSet());
  const clean = (s: string) => Array.from(s.replace(/\r\n?/g, "\n").replace(/\t/g, "    ")).map((c) => (c === "\n" || supported.has(c.codePointAt(0)!) ? c : "?")).join("");

  let page: PDFPage;
  let y = 0;
  const pages: PDFPage[] = [];
  const newPage = () => {
    if (pages.length >= LIMITS.pdfPages) throw new RenderTooBig(`more than ${LIMITS.pdfPages} pages`);
    page = doc.addPage([W, H]);
    pages.push(page);
    y = H - M - 14;
  };
  newPage();

  /** Break text into lines that fit `maxW`, hard-breaking tokens longer than a line. */
  const wrap = (text: string, font: PDFFont, size: number, maxW: number): string[] => {
    const out: string[] = [];
    for (const para of clean(text).split("\n")) {
      let line = "";
      for (const word of para.split(" ")) {
        let w = word;
        while (font.widthOfTextAtSize(w, size) > maxW) {
          let n = w.length;
          while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > maxW) n -= 1;
          if (line) {
            out.push(line);
            line = "";
          }
          out.push(w.slice(0, n));
          w = w.slice(n);
        }
        const tryLine = line ? `${line} ${w}` : w;
        if (font.widthOfTextAtSize(tryLine, size) <= maxW) line = tryLine;
        else {
          out.push(line);
          line = w;
        }
      }
      out.push(line);
    }
    return out;
  };

  const lineH = (size: number) => size * LEAD;
  const ensure = (h: number) => {
    if (y - h < M + 14) newPage();
  };
  const drawLines = (lines: string[], font: PDFFont, size: number, x = M, maxW = W - 2 * M) => {
    for (const l of lines) {
      ensure(lineH(size));
      if (l) page.drawText(l, { x, y: y - size, size, font, color: rgb(0.1, 0.1, 0.12), maxWidth: maxW });
      y -= lineH(size);
    }
  };
  const gap = (n: number) => {
    y -= n;
  };

  drawLines(wrap(spec.title, bold, 18, W - 2 * M), bold, 18);
  if (spec.subtitle) drawLines(wrap(spec.subtitle, reg, 12, W - 2 * M), reg, 12);
  gap(6);

  let qn = 0;
  for (const b of spec.blocks) {
    switch (b.type) {
      case "heading": {
        const size = b.level === 1 ? 15 : b.level === 2 ? 13 : 11.5;
        gap(6);
        ensure(lineH(size) * 2);
        drawLines(wrap(b.text, bold, size, W - 2 * M), bold, size);
        break;
      }
      case "paragraph":
        drawLines(wrap(b.text, reg, BODY, W - 2 * M), reg, BODY);
        gap(4);
        break;
      case "list":
        b.items.forEach((it, i) => {
          const mark = b.ordered ? `${i + 1}.` : "-";
          const lines = wrap(it, reg, BODY, W - 2 * M - 22);
          lines.forEach((l, j) => {
            ensure(lineH(BODY));
            if (j === 0) page.drawText(mark, { x: M + 4, y: y - BODY, size: BODY, font: reg });
            if (l) page.drawText(l, { x: M + 22, y: y - BODY, size: BODY, font: reg, maxWidth: W - 2 * M - 22 });
            y -= lineH(BODY);
          });
        });
        gap(4);
        break;
      case "question": {
        qn += 1;
        const lines = questionLines(b, qn, audience);
        gap(3);
        ensure(lineH(BODY) * Math.min(lines.length, 3));
        lines.forEach((l, i) => {
          const isOpt = i > 0 && l.startsWith("   ");
          drawLines(wrap(l.trimStart(), i === 0 ? bold : reg, BODY, W - 2 * M - (isOpt ? 18 : 0)), i === 0 ? bold : reg, BODY, M + (isOpt ? 18 : 0), W - 2 * M - (isOpt ? 18 : 0));
        });
        break;
      }
      case "math":
        // Release 1 prints the LaTeX source in a monospaced face; KaTeX/MathML rendering is a later, measured decision.
        drawLines(wrap(b.latex, mon, BODY, W - 2 * M - 20), mon, BODY, M + 20, W - 2 * M - 20);
        gap(4);
        break;
      case "image":
        drawLines(wrap(`[Image: ${b.alt}]`, reg, BODY, W - 2 * M), reg, BODY);
        break;
      case "chart": {
        const c = chartRows(b);
        gap(4);
        drawLines(wrap(b.title, bold, 11, W - 2 * M), bold, 11);
        drawTable(c.columns, c.rows);
        break;
      }
      case "table":
        if (b.caption) drawLines(wrap(b.caption, bold, 11, W - 2 * M), bold, 11);
        drawTable(b.columns, b.rows.map((r) => r.map(cellText)));
        break;
      case "page_break":
        newPage();
        break;
    }
  }

  function drawTable(columns: string[], rows: string[][]) {
    const n = columns.length;
    const cw = (W - 2 * M) / n;
    const size = 9;
    const pad = 3;
    const drawRow = (cells: string[], font: PDFFont, shade: boolean) => {
      const wrapped = Array.from({ length: n }, (_, i) => wrap(cells[i] ?? "", font, size, cw - 2 * pad));
      const h = Math.max(...wrapped.map((w) => w.length)) * lineH(size) + 2 * pad;
      ensure(h);
      if (shade) page.drawRectangle({ x: M, y: y - h, width: W - 2 * M, height: h, color: rgb(0.93, 0.94, 0.96) });
      wrapped.forEach((lines, i) =>
        lines.forEach((l, j) => {
          if (l) page.drawText(l, { x: M + i * cw + pad, y: y - pad - size - j * lineH(size), size, font, maxWidth: cw - 2 * pad });
        }),
      );
      page.drawLine({ start: { x: M, y: y - h }, end: { x: W - M, y: y - h }, thickness: 0.4, color: rgb(0.7, 0.7, 0.75) });
      y -= h;
    };
    drawRow(columns, bold, true);
    for (const r of rows) drawRow(r, reg, false);
    gap(6);
  }

  // Header, footer, watermark and page numbers on every page.
  const total = pages.length;
  const confidentiality = spec.confidentiality ?? "";
  pages.forEach((p, i) => {
    if (spec.header) p.drawText(clean(spec.header).slice(0, 110), { x: M, y: H - M + 10, size: 8, font: reg, color: rgb(0.4, 0.4, 0.45), maxWidth: W - 2 * M });
    const foot = [spec.footer, confidentiality].filter(Boolean).join(" | ");
    if (foot) p.drawText(clean(foot).slice(0, 120), { x: M, y: M - 22, size: 7.5, font: reg, color: rgb(0.4, 0.4, 0.45), maxWidth: W - 2 * M - 60 });
    p.drawText(`Page ${i + 1} of ${total}`, { x: W - M - 55, y: M - 22, size: 8, font: reg, color: rgb(0.4, 0.4, 0.45) });
    if (spec.watermark) p.drawText(clean(spec.watermark), { x: 120, y: 280, size: 60, font: bold, color: rgb(0.85, 0.85, 0.88), opacity: 0.35, rotate: degrees(40) });
  });

  const bytes = await doc.save({ useObjectStreams: true });
  return Buffer.from(bytes);
}
