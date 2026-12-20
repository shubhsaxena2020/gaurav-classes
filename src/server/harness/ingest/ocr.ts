/**
 * Optical character reading for photos and scans (WP-12). The engine is injected so tests never need a language file or a network; the real
 * engine (tesseract.js, English only) is loaded lazily and only when a person uploads an image. OCR output is ALWAYS "needs review":
 * a person must see it next to the picture, correct it, and confirm the exact version before anything uses it (plan A.2).
 */
import { INGEST_LIMITS } from "./limits";
import { IngestError, type Extracted } from "./readers";

export type OcrResult = { text: string; /** 0 to 100 as reported by the engine. */ confidence: number };
export interface OcrEngine {
  recognize(image: Uint8Array, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<OcrResult>;
}

export async function readImage(engine: OcrEngine, bytes: Uint8Array, signal?: AbortSignal): Promise<Extracted> {
  const L = INGEST_LIMITS.image;
  let r: OcrResult;
  try {
    r = await engine.recognize(bytes, { timeoutMs: L.ocrTimeoutMs, signal });
  } catch (e) {
    if (e instanceof IngestError) throw e;
    throw new IngestError("The text in the picture could not be read right now. Try a clearer, straight-on photo, or type the text.");
  }
  const warnings = ["Read from a picture: check every line against the picture and correct it before using it."];
  let text = r.text.normalize("NFKC").replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" ? "\n" : " ")).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length > L.maxOcrChars) {
    text = text.slice(0, L.maxOcrChars);
    warnings.push("The text was cut at the size limit.");
  }
  if (!text) throw new IngestError("No text was found in the picture.");
  if (r.confidence < 60) warnings.push("The picture is hard to read; expect mistakes.");
  return { kind: "image", text, pages: 1, warnings, table: false };
}

/** Real engine: tesseract.js, English, one worker per call, hard timeout, always terminated. Needs the `eng` language data (TESSDATA_PATH or the default cache). */
export function tesseractEngine(opts: { langPath?: string; cachePath?: string } = {}): OcrEngine {
  return {
    async recognize(image, { timeoutMs, signal }) {
      const { createWorker } = await import("tesseract.js");
      const worker = await createWorker("eng", 1, { langPath: opts.langPath ?? process.env.TESSDATA_PATH, cachePath: opts.cachePath, gzip: !opts.langPath && !process.env.TESSDATA_PATH ? true : false });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const run = worker.recognize(Buffer.from(image));
        const stop = new Promise<never>((_, rej) => {
          timer = setTimeout(() => rej(new IngestError("Reading the picture took too long.")), timeoutMs);
          signal?.addEventListener("abort", () => rej(new IngestError("Cancelled.")), { once: true });
        });
        const { data } = await Promise.race([run, stop]);
        return { text: data.text, confidence: data.confidence };
      } finally {
        if (timer) clearTimeout(timer);
        await worker.terminate().catch(() => undefined);
      }
    },
  };
}

/** Word accuracy of `got` against `expected`: 1 - (word edit distance / expected words), floored at 0. Used by the OCR measurement test. */
export function wordAccuracy(expected: string, got: string): number {
  const a = expected.toLowerCase().split(/\s+/).filter(Boolean);
  const b = got.toLowerCase().split(/\s+/).filter(Boolean);
  if (!a.length) return b.length ? 0 : 1;
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return Math.max(0, 1 - prev[b.length] / a.length);
}
