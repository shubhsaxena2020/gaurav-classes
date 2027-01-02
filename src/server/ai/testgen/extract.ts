import { getDocumentProxy } from "unpdf";
import { UserError } from "@/lib/errors";

export type PdfText = {
  /** pages in the file (read from the page tree before any text is extracted) */
  pageCount: number;
  /** text of the pages that were read (at most `maxPages`, fewer when the text budget ran out) */
  pages: string[];
  /** pages among `pages` that have a usable text layer */
  textPages: number;
  /** true when pages or text were left unread because of a limit */
  truncated: boolean;
};

export type PdfLimits = {
  /** more pages than this and the file is refused before anything is extracted */
  hardMaxPages: number;
  /** only this many pages are ever extracted */
  maxPages: number;
  /** stop extracting once this many characters have been decoded */
  maxChars: number;
  /** wall-clock budget for one job */
  timeoutMs: number;
  /** Public notice readers can label a partial result instead of discarding readable pages. */
  allowPartialOnTimeout?: boolean;
};

export const DEFAULT_PDF_LIMITS: PdfLimits = { hardMaxPages: 600, maxPages: 120, maxChars: 250_000, timeoutMs: 20_000 };

/** A page with fewer characters than this has no usable text layer (a scan, or blank). */
export const MIN_PAGE_CHARS = 25;

export class PdfLimitError extends UserError {}

/** How many parses run at once in this process; more would only multiply peak memory and CPU. */
const MAX_CONCURRENT = 2;
let running = 0;

/**
 * Text from a PDF's own text layer, under per-job limits. The page count is read first and an oversized file is refused before any text is
 * decoded; only the allowed pages are extracted, one at a time, and extraction stops at the character or time budget. A scanned page (an
 * image only) has no text and is counted out of `textPages`; this never guesses. The parser's resources are always released.
 */
export async function extractPdfText(bytes: Uint8Array, limits: PdfLimits = DEFAULT_PDF_LIMITS): Promise<PdfText> {
  if (running >= MAX_CONCURRENT) throw new PdfLimitError("Several documents are being read right now. Please try again in a moment.");
  running++;
  const deadline = Date.now() + limits.timeoutMs;
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, disableFontFace: true, useWorkerFetch: false, maxImageSize: 1_000_000 } as Parameters<typeof getDocumentProxy>[1]);
    const pageCount = pdf.numPages;
    if (pageCount > limits.hardMaxPages) throw new PdfLimitError(`This PDF has ${pageCount} pages, which is more than the ${limits.hardMaxPages} this tool reads. Split it and upload the part you need.`);
    const upto = Math.min(pageCount, limits.maxPages);
    const pages: string[] = [];
    let chars = 0;
    let truncated = pageCount > upto;
    for (let n = 1; n <= upto; n++) {
      if (Date.now() > deadline) {
        if (!limits.allowPartialOnTimeout || !pages.length) throw new PdfLimitError("This PDF took too long to read. Try a smaller or simpler file.");
        truncated = true;
        break;
      }
      const content = await (await pdf.getPage(n)).getTextContent();
      const text = content.items
        .filter((i): i is typeof i & { str: string; hasEOL?: boolean } => "str" in i && i.str != null)
        .map((i) => i.str + (i.hasEOL ? "\n" : ""))
        .join("")
        .replace(/[ \t]+\n/g, "\n")
        .trim();
      pages.push(text);
      chars += text.length;
      if (chars >= limits.maxChars && n < upto) {
        truncated = true;
        break;
      }
    }
    return { pageCount, pages, textPages: pages.filter((p) => p.length >= MIN_PAGE_CHARS).length, truncated };
  } finally {
    running--;
    await (pdf as unknown as { destroy?: () => Promise<void> } | null)?.destroy?.().catch(() => undefined);
  }
}


export const PAGE_BREAK = "\n\f\n";
export const joinPages = (pages: string[]) => pages.join(PAGE_BREAK);
