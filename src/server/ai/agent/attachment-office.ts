import { unzipSync } from "fflate";
import { UserError } from "@/lib/errors";

export type Part = { label: string; text: string; grid?: string[][]; picture?: boolean; sheetPath?: string; rowNumbers?: number[] };
export const decode = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(b);
const large = () => new UserError("This file expands into too much data. Split it into smaller files.");
export function table(label: string, grid: string[][]): Part {
  if (!grid.length || grid.length > 10001 || grid.some(r => r.length > 128)) throw large();
  return { label, grid, text: grid.map(row => row.join("\t")).join("\n") };
}

// Quoted commas, doubled quotes and embedded newlines are data, never spreadsheet expressions.
export function csv(text: string, separator = ",") {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += c; i++; }
      else quoted = false;
    } else if (c === '"' && !field) quoted = true;
    else if (c === separator || c === "\n" || c === "\r" || !c) {
      row.push(field.trim());
      field = "";
      if (c !== separator) {
        if (row.some(Boolean)) rows.push(row);
        if (c === "\r" && text[i + 1] === "\n") i++;
        row = [];
      }
    } else field += c;
  }
  if (quoted) throw new UserError("A CSV field has an unfinished quotation mark. Check the file and try again.");
  return table("Sheet 1", rows);
}

function plain(s: string) {
  return s.replace(/<[^>]*>/g, "").replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, entity: string) =>
    entity.startsWith("#") ? String.fromCodePoint(Number(entity.slice(1).replace(/^x/, "0x"))) :
      ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[entity]).trim();
}
const attr = (tag: string, name: string) => new RegExp("\\s" + name + "=[\"']([^\"']*)[\"']").exec(tag)?.[1];
const paras = (xml: string) => plain(xml.replace(/<w:(?:br|tab)\b[^>]*>/g, " ").replace(/<\/(?:w|a):p>/g, "\n"));

/** `ours`: a workbook this app made, whose stored formula results may be shown. */
export function office(bytes: Buffer, ours = false): { kind: "xlsx" | "docx" | "pptx"; parts: Part[] } {
  // Check the central directory before allocating any inflated buffers.
  const end = bytes.lastIndexOf(Buffer.from([80, 75, 5, 6]));
  if (end < 0 || end + 22 > bytes.length) throw new Error();
  let offset = bytes.readUInt32LE(end + 16);
  const count = bytes.readUInt16LE(end + 10);
  if (count > 1500) throw large();
  let size = 0;
  for (let i = 0; i < count; i++) {
    if (bytes.readUInt32LE(offset) !== 0x02014b50 || (bytes.readUInt16LE(offset + 8) & 1)) throw new Error();
    size += bytes.readUInt32LE(offset + 24);
    if (size > 20_000_000) throw large();
    offset += 46 + bytes.readUInt16LE(offset + 28) + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
  }
  if (offset !== end) throw new Error();
  const seen = new Set<string>();
  const files = unzipSync(bytes, { filter: e => {
    size -= e.originalSize;
    if (size < 0 || seen.size >= count) throw large();
    if (seen.has(e.name) || /vbaProject|macrosheets|encryptedpackage/i.test(e.name)) throw new Error();
    seen.add(e.name);
    return /^(word\/document|ppt\/slides\/slide\d+|xl\/(workbook|sharedStrings|styles|worksheets\/sheet\d+))\.xml$|^xl\/_rels\/workbook.xml.rels$/.test(e.name);
  } });
  function xml(name: string) {
    const s = decode(files[name]);
    if (!s || /<!DOCTYPE|<!ENTITY|\0/i.test(s)) throw new Error();
    return s;
  }
  const parts: Part[] = [];
  if (files["word/document.xml"]) {
    const doc = xml("word/document.xml");
    if (!doc.includes("</w:document>")) throw new Error();
    let n = 0;
    for (const block of doc.split(/(<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>)/)) {
      if (block.startsWith("<w:tbl")) {
        const grid = Array.from(block.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g), r =>
          Array.from(r[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g), c => paras(c[1])));
        parts.push(table("Table " + ++n, grid));
      } else if (paras(block)) parts.push({ label: "Section " + (n + 1), text: paras(block) });
    }
    return { kind: "docx", parts };
  }
  const slides = Object.keys(files).filter(s => s.startsWith("ppt/")).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (slides.length) {
    for (const [i, name] of slides.entries()) {
      const slide = xml(name);
      if (!slide.includes("</p:sld>")) throw new Error();
      parts.push({ label: "Slide " + (i + 1), text: paras(slide) });
    }
    return { kind: "pptx", parts };
  }
  const book = xml("xl/workbook.xml");
  if (!book.includes("</workbook>")) throw new Error();
  const rels = new Map(Array.from(xml("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]+>/g),
    ([tag]) => [attr(tag, "Id"), attr(tag, "Target")]));
  const strings = files["xl/sharedStrings.xml"] ? Array.from(xml("xl/sharedStrings.xml").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g), m => plain(m[1])) : [];
  const styles = files["xl/styles.xml"] ? xml("xl/styles.xml").match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] : "";
  const formats = Array.from(styles?.matchAll(/<xf\b[^>]*>/g) ?? [], m => Number(attr(m[0], "numFmtId")));
  for (const [tag] of book.matchAll(/<sheet\b[^>]*>/g)) {
    const target = rels.get(attr(tag, "r:id"));
    if (!target) throw new Error();
    const sheet = xml(target.startsWith("/") ? target.slice(1) : "xl/" + target);
    if (!sheet.includes("</worksheet>")) throw new Error();
    const grid: string[][] = [];
    const rowNumbers: number[] = [];
    for (const row of sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const cells: string[] = [];
      for (const m of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const col = attr(m[1], "r")?.match(/^[A-Z]+/)?.[0];
        const index = col ? [...col].reduce((v, ch) => v * 26 + ch.charCodeAt(0) - 64, 0) - 1 : cells.length;
        if (index >= 128 || index < cells.length) throw large();
        while (cells.length < index) cells.push("");
        const type = attr(m[1], "t");
        // Without the formula's own text, so its stored result reads like any other value.
        const body = ours && /<v>/.test(m[2] ?? "") ? (m[2] ?? "").replace(/<f\b[^>]*\/>|<f\b[^>]*>[\s\S]*?<\/f>/g, "") : m[2] ?? "";
        const raw = plain(body), fmt = formats[Number(attr(m[1], "s"))];
        let value = raw;
        if (/<f\b/.test(body)) value = "[formula omitted]";
        else if (type === "s") value = strings[Number(raw)] ?? "[unclear]";
        else if (type === "b") value = raw === "1" ? "true" : "false";
        else if (type === "e") value = "[unclear]";
        else if (raw && fmt >= 14 && fmt <= 17) value = new Date((Number(raw) - (/date1904="(?:1|true)"/.test(book) ? 24107 : 25569)) * 86400000).toISOString().slice(0, 10);
        else if (raw && (fmt === 9 || fmt === 10)) value = Number(raw) * 100 + "%";
        cells.push(value);
      }
      if (cells.some(Boolean)) { grid.push(cells); rowNumbers.push(Number(attr(row[0].split(">")[0], "r"))); }
    }
    if (grid.length) parts.push({ ...table("Sheet " + (parts.length + 1) + " · " + plain(attr(tag, "name") ?? ""), grid),
      sheetPath: target.startsWith("/") ? target.slice(1) : "xl/" + target, rowNumbers });
  }
  return { kind: "xlsx", parts };
}
