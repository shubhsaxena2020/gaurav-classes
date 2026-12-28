import { strToU8, unzipSync, zipSync } from "fflate";
import { UserError } from "@/lib/errors";
import type { Grid } from "./spec";
import { decode } from "../attachment-office";

const invalid = () => new UserError("Use a plain Office file without macros, external links or embedded objects.");

// A viewer may show cached results without recalculating. Invalidate local references, including SUM ranges.
function clearTotals(xml: string, changed: Set<string>) {
  const column = (s: string) => [...s].reduce((v, c) => v * 26 + c.charCodeAt(0) - 64, 0);
  const numbers = [...changed].map(column);
  return xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, cell => {
    const formula = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(cell)?.[1];
    if (!formula) return cell;
    for (const [, from, to] of formula.toUpperCase().matchAll(/\b([A-Z]{1,3})\$?\d*(?::\$?([A-Z]{1,3})\$?\d*)?\b/g)) {
      if (numbers.some(n => n >= column(from) && n <= column(to ?? from)))
        return cell.replace(/<v\b[^>]*>[^<]*<\/v>/, "");
    }
    return cell;
  });
}

// Called only after the shared Office reader has checked package size, paths and data.
export function retainExample(kind: string, bytes: Buffer) {
  if (kind === "xlsx") return { workbook: bytes.toString("base64") };
  if (kind !== "docx") return {};
  const part = unzipSync(bytes, { filter: e => e.name === "word/document.xml" });
  return { wordTemplate: bytes.toString("base64"), landscape: /<w:pgSz\b[^>]*w:orient=["']landscape/.test(decode(part["word/document.xml"])) };
}

function archive(data: string) {
  let left = 20_000_000;
  const files = unzipSync(Buffer.from(data, "base64"), { filter(e) {
    left -= e.originalSize;
    if (left < 0 || /(?:^\/|\.\.|\\|\.bin$|externalLinks|macrosheet|vbaProject|embeddings|activeX)/i.test(e.name)) throw invalid();
    return true;
  } });
  for (const [name, file] of Object.entries(files)) {
    if ((name.endsWith(".rels") || name === "[Content_Types].xml") &&
      /TargetMode\s*=\s*["']External|macroEnabled|macrosheet|vbaProject|oleObject|activeX/i.test(decode(file))) throw invalid();
  }
  return files;
}

export function workbook(data: string, path: string) {
  const files = archive(data);
  if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(path) || !files[path]) throw invalid();
  const xml = decode(files[path]);
  return { landscape: /<pageSetup\b[^>]*orientation=["']landscape/.test(xml),
    fill(grid: Grid, first: number) {
      if (/<sheetProtection\b/.test(xml)) throw new UserError("Choose an unprotected worksheet.");
      const body = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml)?.[1];
      if (!body || !grid.rows.length || first + grid.rows.length > 1048577) throw new UserError("Choose a sheet with headings and matching records.");
      const rows = new Map<number, string>();
      const changed = new Set<string>();
      for (const [row, n] of body.matchAll(/<row\b[^>]*\br=["'](\d+)["'][^>]*?(?:\/>|>[\s\S]*?<\/row>)/g)) rows.set(+n, row);
      if (!rows.has(first - 1)) throw new UserError("Check the heading row in your sheet.");
      // A single formatted blank row is often the only style guide in an empty register.
      const sample = rows.get(first);
      const blank = sample && !/<(?:f|v|is|t)\b/.test(sample) ? sample : undefined;
      for (const [i, values] of grid.rows.entries()) {
        const n = first + i;
        const template = blank?.replace(/\br=(["'])([A-Z]*)\d+\1/g, (_, quote, col) => "r=" + quote + col + n + quote);
        const row = (rows.get(n) ?? template ?? '<row r="' + n + '"></row>').replace(/\/>$/, "></row>");
        if (/<c\b/.test(row) && /<c\b(?![^>]*\br=["'][A-Z]+\d+["'])/.test(row))
          throw new UserError("Save the workbook with cell addresses before filling it.");
        const existing = new Map<string, string>();
        for (const [cell, col] of row.matchAll(/<c\b[^>]*\br=["']([A-Z]+)\d+["'][^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)) existing.set(col, cell);
        for (const [j, value] of values.entries()) {
          if (value == null || value === "") continue;
          const col = (j >= 26 ? "A" : "") + String.fromCharCode(65 + j % 26);
          const cell = existing.get(col);
          if (cell && /<f\b/.test(cell)) continue;
          if (cell && /<(?:v|is)\b[^>]*>[^<]+|<t\b/.test(cell))
            throw new UserError("There is already a value in " + col + n + ". Choose a blank area below the headings.");
          const tag = cell ? cell.slice(0, cell.indexOf(">")).replace(/\/$/, "").replace(/\s+t=["'][^"']*["']/, "") : '<c r="' + col + n + '"';
          const text = String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
          changed.add(col);
          existing.set(col, tag + (typeof value === "number" ? "><v>" + value + "</v>" :
            ' t="inlineStr"><is><t xml:space="preserve">' + text + "</t></is>") + "</c>");
        }
        const cells = [...existing].sort(([a], [b]) => a.length - b.length || a.localeCompare(b)).map(([, c]) => c).join("");
        const other = row.slice(row.indexOf(">") + 1, -6).replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, "");
        rows.set(n, row.slice(0, row.indexOf(">") + 1) + cells + other + "</row>");
      }
      const data = [...rows].sort(([a], [b]) => a - b).map(([, row]) => row).join("");
      if (!changed.size) throw new UserError("No empty matching cells were available to fill.");
      files[path] = strToU8(xml.replace(body, () => clearTotals(data, changed)));
      const book = decode(files["xl/workbook.xml"]);
      files["xl/workbook.xml"] = strToU8(/<calcPr\b/.test(book)
        ? book.replace(/<calcPr\b([^>]*)>/, (_, attrs: string) => '<calcPr fullCalcOnLoad="1"' + attrs.replace(/\s+fullCalcOnLoad=["'][^"']*["']/, "") + ">")
        : book.replace(/<(?:extLst\b|\/workbook>)/, '<calcPr fullCalcOnLoad="1"/>$&'));
      return { bytes: Buffer.from(zipSync(files, { level: 4 })), parts: Object.keys(files).filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).length };
    } };
}

export function fillWord(data: string, table: number, header: number, grid: Grid) {
  const files = archive(data);
  const path = "word/document.xml";
  const xml = decode(files[path]);
  const tables = [...xml.matchAll(/<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>/g)];
  const target = tables[table]?.[0];
  const invalidTable = new UserError("Choose a simple Word table with a heading row and a blank row underneath.");
  if (!target || !grid.rows.length || /<w:(?:fldSimple|instrText|altChunk|object)\b/.test(xml)) throw invalidTable;
  const rows = [...target.matchAll(/<w:tr\b[^>]*>[\s\S]*?<\/w:tr>/g)];
  const sample = rows[header];
  const complex = /<w:(?:gridSpan|vMerge|drawing|bookmarkStart|sdt|pict|tbl)\b/;
  if (!sample || complex.test(sample[0])) throw invalidTable;
  const blank = (row: string) => !/<w:t\b[^>]*>\s*[^<\s]/.test(row);
  if (!blank(sample[0])) throw new UserError("The row below the headings contains text. Leave one empty row for student records.");
  let count = 1;
  while (count < grid.rows.length && rows[header + count] && !complex.test(rows[header + count][0]) && blank(rows[header + count][0])) count++;
  if (grid.rows.length * sample[0].length > 12_000_000) throw new UserError("Choose a smaller batch for this template.");
  const body = grid.rows.map((values, i) => {
    const row = i < count ? rows[header + i][0] : sample[0].replace(/\s+w14:(?:paraId|textId)="[^"]*"/g, "");
    let col = 0;
    const filled = row.replace(/<w:tc\b[^>]*>[\s\S]*?<\/w:tc>/g, cell => {
      const value = values[col++];
      if (value == null || value === "") return cell;
      const text = String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const run = '<w:r><w:t xml:space="preserve">' + text + "</w:t></w:r>";
      if (!/<w:p\b/.test(cell)) throw invalidTable;
      return cell.replace(/<w:p\b[^>]*?\/>|<\/w:p>/, p => (p.startsWith("<w:p") ? p.slice(0, -2) + ">" : "") + run + "</w:p>");
    });
    if (col !== values.length) throw invalidTable;
    return filled;
  }).join("");
  const start = tables[table].index! + sample.index!;
  const end = tables[table].index! + rows[header + count - 1].index! + rows[header + count - 1][0].length;
  files[path] = strToU8(xml.slice(0, start) + body + xml.slice(end));
  return { bytes: Buffer.from(zipSync(files, { level: 4 })) };
}
