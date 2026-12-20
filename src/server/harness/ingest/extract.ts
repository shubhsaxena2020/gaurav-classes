/** detect -> read. The only entry point that turns bytes into text; nothing is stored or sent anywhere from here. */
import { detectUpload } from "./guard";
import { readDocx, readPptx, readText, readXlsx, IngestError, type Extracted } from "./readers";
import { readImage, type OcrEngine } from "./ocr";

export type ExtractResult = { ok: true; doc: Extracted } | { ok: false; reason: string };

export async function extractUpload(name: string, bytes: Uint8Array, opts: { ocr?: OcrEngine; signal?: AbortSignal } = {}): Promise<ExtractResult> {
  const d = detectUpload(name, bytes);
  if (!d.ok) return { ok: false, reason: d.reason };
  try {
    switch (d.kind) {
      case "csv":
      case "text":
        return { ok: true, doc: readText(d.kind, bytes) };
      case "xlsx":
        return { ok: true, doc: await readXlsx(bytes) };
      case "docx":
        return { ok: true, doc: await readDocx(bytes) };
      case "pptx":
        return { ok: true, doc: readPptx(bytes, d.zip ?? []) };
      case "image":
        if (!opts.ocr) return { ok: false, reason: "Reading text from pictures is not turned on." };
        return { ok: true, doc: await readImage(opts.ocr, bytes, opts.signal) };
    }
  } catch (e) {
    if (e instanceof IngestError) return { ok: false, reason: e.message };
    return { ok: false, reason: "The file could not be read." };
  }
}
