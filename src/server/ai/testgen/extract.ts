import { extractText, getDocumentProxy } from "unpdf";

export type PdfText = { pageCount: number; pages: string[]; textPages: number };

/** A page with fewer characters than this has no usable text layer (a scan, or blank). */
export const MIN_PAGE_CHARS = 25;

/**
 * Text from a PDF's own text layer. A scanned page (an image only) has none, and this never guesses: such pages come back empty
 * and are counted out of `textPages`, so the caller can tell the person plainly that OCR is needed.
 */
export async function extractPdfText(bytes: Uint8Array): Promise<PdfText> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = (Array.isArray(text) ? text : [text]).map((p) => p.replace(/[ \t]+\n/g, "\n").trim());
  return { pageCount: pages.length, pages, textPages: pages.filter((p) => p.length >= MIN_PAGE_CHARS).length };
}

export const PAGE_BREAK = "\n\f\n";
export const joinPages = (pages: string[]) => pages.join(PAGE_BREAK);
