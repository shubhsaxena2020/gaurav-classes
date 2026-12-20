/**
 * Deterministic local readers (WP-12). Input has already passed `detectUpload`. Output is plain text: CSV text for tables (formula cells are
 * never evaluated, and any cell a spreadsheet could read as a formula is defused with a leading apostrophe by `toCsv`), paragraphs for Word,
 * slide text for PowerPoint. Nothing here calls a model or the network. Every reader enforces its own row/column/char/slide caps.
 */
import { decodeFile } from "@/lib/csv-parse";
import { toCsv } from "@/lib/csv";
import { INGEST_LIMITS, type UploadKind } from "./limits";
import { readZipEntry, type ZipEntry } from "./zip";

export type Extracted = { kind: UploadKind; text: string; pages: number; warnings: string[]; /** CSV-shaped (first line is the header). */ table: boolean };
export class IngestError extends Error {}

const L = INGEST_LIMITS;
const clip = (s: string, warnings: string[]): string => {
  if (s.length <= L.text.maxChars) return s;
  warnings.push(`The text was longer than ${L.text.maxChars.toLocaleString("en-IN")} characters and was cut.`);
  return s.slice(0, L.text.maxChars);
};
const oneLine = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e: string) => {
    const l = e.toLowerCase();
    if (l === "amp") return "&";
    if (l === "lt") return "<";
    if (l === "gt") return ">";
    if (l === "quot") return '"';
    if (l === "apos") return "'";
    const n = l.startsWith("#x") ? parseInt(l.slice(2), 16) : parseInt(l.slice(1), 10);
    return Number.isFinite(n) && n > 31 && n < 0x110000 ? String.fromCodePoint(n) : " ";
  });

export function readText(kind: "csv" | "text", bytes: Uint8Array): Extracted {
  const warnings: string[] = [];
  const { text, note } = decodeFile(bytes);
  if (note) warnings.push(note);
  const clean = text.replace(/\u0000/g, "");
  return { kind, text: clip(clean, warnings), pages: 1, warnings, table: kind === "csv" };
}

type Cell = string | number | boolean | Date | null | undefined | { richText?: { text: string }[]; text?: unknown; result?: unknown; formula?: unknown; error?: unknown; hyperlink?: unknown };
function cellText(v: Cell): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") return oneLine(v);
  if (typeof v === "object") {
    if (Array.isArray(v.richText)) return oneLine(v.richText.map((r) => r.text).join(""));
    if ("error" in v && v.error) return ""; // #REF! and friends carry no data
    if ("formula" in v || "result" in v) return cellText((v.result ?? "") as Cell); // the stored result only: formulas are never evaluated
    if ("text" in v) return cellText(v.text as Cell);
  }
  return "";
}

export async function readXlsx(bytes: Uint8Array): Promise<Extracted> {
  const warnings: string[] = [];
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  } catch {
    throw new IngestError("The Excel file could not be read. Save it again as a plain .xlsx and retry.");
  }
  const sheets = wb.worksheets.filter((s) => s.state === "visible");
  if (!sheets.length) throw new IngestError("The Excel file has no visible sheet.");
  const ws = sheets[0];
  if (sheets.length > L.table.maxSheetsRead) warnings.push(`Only the first sheet ("${oneLine(ws.name).slice(0, 40)}") was read; ${sheets.length - 1} other sheet${sheets.length === 2 ? " was" : "s were"} ignored.`);
  const rows: string[][] = [];
  let width = 0;
  ws.eachRow({ includeEmpty: false }, (row) => {
    if (rows.length > L.table.maxRows) return;
    const cells: string[] = [];
    const n = Math.min(row.cellCount, L.table.maxCols);
    for (let c = 1; c <= n; c++) cells.push(cellText(row.getCell(c).value as Cell));
    if (row.cellCount > L.table.maxCols) warnings.push(`Columns beyond ${L.table.maxCols} were ignored.`);
    while (cells.length && cells[cells.length - 1] === "") cells.pop();
    if (cells.length) {
      rows.push(cells);
      width = Math.max(width, cells.length);
    }
  });
  if (!rows.length) throw new IngestError("The first sheet is empty.");
  if (rows.length > L.table.maxRows + 1) {
    warnings.push(`Rows beyond ${L.table.maxRows.toLocaleString("en-IN")} were ignored.`);
    rows.length = L.table.maxRows + 1;
  }
  const [header, ...body] = rows;
  const pad = (r: string[]) => Array.from({ length: width }, (_, i) => r[i] ?? "");
  return { kind: "xlsx", text: clip(toCsv(pad(header), body.map(pad)), warnings), pages: 1, warnings: [...new Set(warnings)], table: true };
}

export async function readDocx(bytes: Uint8Array): Promise<Extracted> {
  const warnings: string[] = [];
  const mammoth = await import("mammoth");
  try {
    const r = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    const text = r.value.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (!text) throw new IngestError("The Word file has no text.");
    return { kind: "docx", text: clip(text, warnings), pages: 1, warnings, table: false };
  } catch (e) {
    if (e instanceof IngestError) throw e;
    throw new IngestError("The Word file could not be read. Save it again as a plain .docx and retry.");
  }
}

export function readPptx(bytes: Uint8Array, entries: readonly ZipEntry[]): Extracted {
  const warnings: string[] = [];
  const slides = entries
    .filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a.name)![1]) - Number(/(\d+)\.xml$/.exec(b.name)![1]));
  if (!slides.length) throw new IngestError("The PowerPoint file has no slides.");
  if (slides.length > L.slides.max) warnings.push(`Only the first ${L.slides.max} slides were read.`);
  const parts: string[] = [];
  for (const [i, e] of slides.slice(0, L.slides.max).entries()) {
    let xml: string;
    try {
      xml = Buffer.from(readZipEntry(bytes, e)).toString("utf8");
    } catch {
      throw new IngestError("The PowerPoint file could not be read.");
    }
    const runs = [...xml.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)].map((p) => oneLine(decodeEntities([...p[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => m[1]).join(""))));
    const text = runs.filter(Boolean).join("\n");
    if (text) parts.push(`Slide ${i + 1}\n${text}`);
  }
  if (!parts.length) throw new IngestError("The PowerPoint file has no text.");
  return { kind: "pptx", text: clip(parts.join("\n\n"), warnings), pages: Math.min(slides.length, L.slides.max), warnings, table: false };
}
