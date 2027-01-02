import { UserError } from "@/lib/errors";
import { attachment, type Attachment } from "../files";
import { readPictures } from "../attachment-vision";
import type { ToolCtx } from "../tools";
import type { DocumentSpec, Spec } from "./spec";
import { fillWord, slideTable, workbook } from "./workbook";

const normal = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const aliases = [["name", "student", "studentname", "nameofstudent", "learnersname", "learnername", "pupilname", "studentfullname", "fullname"], ["balance", "outstanding", "balancefee"],
  ["duedate", "nextdue"], ["batch", "batchname", "batches", "batchallotted", "classbatch"], ["mobile", "phone", "mobilenumber", "contactno", "mobileno", "contactnumber", "phonenumber"]];
const key = (s: string) => aliases.find(a => a.includes(normal(s)))?.[0] ?? normal(s);

export async function applyExample(ctx: ToolCtx, spec: Spec, doc: DocumentSpec) {
  const example = spec.example!;
  const id = ctx.attachments?.[(example.file ?? 1) - 1];
  if (!id) throw new UserError("Attach the example to this message.");
  const source: Attachment & { workbook?: string; wordTemplate?: string; presentation?: string; landscape?: boolean } = await attachment(ctx.db, ctx.scope, id);
  const index = (example.sheet ?? 1) - 1;
  const part = source.parts?.filter(p => p.grid)[index];
  const book = source.workbook && part && "sheetPath" in part && typeof part.sheetPath === "string"
    ? workbook(source.workbook, part.sheetPath) : undefined;
  const slide = source.presentation && spec.format === "pptx" ? slideTable(source.presentation) : undefined;
  const fill = example.fill || example.replace || !!slide;
  let landscape = book?.landscape ?? source.landscape;
  if (source.pdf) {
    const { PDFDocument } = await import("pdf-lib");
    const page = (await PDFDocument.load(Buffer.from(source.pdf, "base64"))).getPage(0);
    landscape = (page.getWidth() > page.getHeight()) !== (page.getRotation().angle % 180 !== 0);
  } else if (source.image) {
    const { default: sharp } = await import("sharp");
    const { width, height } = await sharp(Buffer.from(source.image, "base64")).metadata();
    landscape = width > height;
  }
  doc.landscape = spec.landscape ?? landscape;
  if (doc.print && doc.landscape !== undefined) doc.print.landscape = doc.landscape;
  const grid = doc.blocks.find((b): b is import("./spec").Grid => b.type === "table");
  if (!grid && doc.print && !fill) return [];
  if (!grid || doc.blocks.length !== 1 || doc.print) throw new UserError("Use one table of centre records with the example.");
  const first = (part?.grid?.findIndex(row => row.filter(Boolean).length > 1) ?? -1) + 1;
  // A merged title may precede the table even when the first row was requested.
  const header = example.replace && first && (example.header ?? 1) < first ? first : example.header ?? (first || 1);
  let headings = slide?.headings ?? part?.grid?.[header - 1];
  if (!headings && (source.pdf || source.image)) {
    const first = source.parts?.[0];
    if (first && !first.text) await readPictures(ctx, source, [first]);
    const text = normal(first?.text ?? "");
    if (example.headings && text.includes(normal(example.headings.join(" ")))) headings = example.headings;
  }
  if (!headings?.some(Boolean) || headings.length > 32) throw new UserError("Read the example first and give its column headings in order.");
  const selected = headings.map(label => grid.columns.findIndex(c => normal(c.label) === normal(label) || normal(c.key) === normal(label)));
  const positions = selected.map((found, i) => {
    if (found >= 0 || !headings[i]) return found;
    const matches = grid.columns.filter(c => key(c.label) === key(headings[i]) || key(c.key) === key(headings[i]));
    return matches.length === 1 ? grid.columns.indexOf(matches[0]) : -1;
  });
  if (positions.every(i => i < 0)) throw new UserError("No headings match. Read the matching centre records first.");
  const missing = headings.filter((label, i) => label && positions[i] < 0);
  if ((example.replace || slide) && missing.length)
    throw new UserError("Read these columns from the centre records and include them in your table: " + missing.join(", "));
  grid.columns = headings.map((label, i) => ({ ...(grid.columns[positions[i]] ?? { key: "blank_" + i, type: "text" as const }), label }));
  grid.rows = grid.rows.map(row => positions.map(i => row[i] ?? null));
  if (slide) {
    doc.fill = () => slide.fill(grid);
  } else if (fill && spec.format === "docx" && source.wordTemplate) {
    const bytes = source.wordTemplate;
    doc.fill = () => fillWord(bytes, index, header, grid, example.replace);
  } else if (fill) {
    if (spec.format !== "xlsx" || !book) throw new UserError("Attach the original Word or Excel template and choose its own format.");
    const row = part && "rowNumbers" in part && Array.isArray(part.rowNumbers) ? part.rowNumbers[header - 1] : undefined;
    if (row == null || !Number.isSafeInteger(row)) throw new UserError("Choose an Excel sheet with a heading row.");
    doc.fill = () => book.fill(grid, row + 1, example.replace);
  }
  return headings.filter((label, i) => label && grid.rows.every(row => row[i] == null || row[i] === "")
    && !(example.fill && part?.grid?.slice(header).some(row => row[i] === "[formula omitted]")));
}
