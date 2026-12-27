import { strToU8, unzipSync, zipSync } from "fflate";
import { UserError } from "@/lib/errors";
import type { Grid } from "./spec";
import { decode } from "../attachment-office";

const invalid = () => new UserError("Use a plain Excel workbook without macros, external links or embedded objects.");

// Called only after the shared Office reader has checked package size, paths and data.
export function retainExample(kind: string, bytes: Buffer) {
  if (kind === "xlsx") return { workbook: bytes.toString("base64") };
  if (kind !== "docx") return {};
  const part = unzipSync(bytes, { filter: e => e.name === "word/document.xml" });
  return { landscape: /<w:pgSz\b[^>]*w:orient=["']landscape/.test(decode(part["word/document.xml"])) };
}

export function workbook(data: string, path: string) {
  let left = 20_000_000;
  const files = unzipSync(Buffer.from(data, "base64"), { filter(e) {
    left -= e.originalSize;
    if (left < 0 || /(?:^\/|\.\.|\\|\.bin$|externalLinks|macrosheet|vbaProject|embeddings|activeX)/i.test(e.name)) throw invalid();
    return true;
  } });
  if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(path) || !files[path]) throw invalid();
  for (const [name, file] of Object.entries(files)) {
    if ((name.endsWith(".rels") || name === "[Content_Types].xml") &&
      /TargetMode\s*=\s*["']External|macroEnabled|macrosheet|vbaProject|oleObject|activeX/i.test(decode(file))) throw invalid();
  }
  const xml = decode(files[path]);
  return { landscape: /<pageSetup\b[^>]*orientation=["']landscape/.test(xml),
    fill(grid: Grid, first: number) {
      if (/<sheetProtection\b/.test(xml)) throw new UserError("Choose an unprotected worksheet.");
      const body = /<sheetData\b[^>]*>([\s\S]*?)<\/sheetData>/.exec(xml)?.[1];
      if (!body || !grid.rows.length || first + grid.rows.length > 1048577) throw new UserError("Choose a sheet with headings and matching records.");
      const rows = new Map<number, string>();
      for (const [row, n] of body.matchAll(/<row\b[^>]*\br=["'](\d+)["'][^>]*?(?:\/>|>[\s\S]*?<\/row>)/g)) rows.set(+n, row);
      if (!rows.has(first - 1)) throw new UserError("Check the heading row in your sheet.");
      for (const [i, values] of grid.rows.entries()) {
        const n = first + i;
        const row = (rows.get(n) ?? '<row r="' + n + '"></row>').replace(/\/>$/, "></row>");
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
          existing.set(col, tag + (typeof value === "number" ? "><v>" + value + "</v>" :
            ' t="inlineStr"><is><t xml:space="preserve">' + text + "</t></is>") + "</c>");
        }
        const cells = [...existing].sort(([a], [b]) => a.length - b.length || a.localeCompare(b)).map(([, c]) => c).join("");
        const other = row.slice(row.indexOf(">") + 1, -6).replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, "");
        rows.set(n, row.slice(0, row.indexOf(">") + 1) + cells + other + "</row>");
      }
      const data = [...rows].sort(([a], [b]) => a - b).map(([, row]) => row).join("");
      files[path] = strToU8(xml.replace(body, () => data));
      return { bytes: Buffer.from(zipSync(files, { level: 4 })), parts: Object.keys(files).filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).length };
    } };
}
