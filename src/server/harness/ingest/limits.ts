/** Hard limits for uploaded files (plan A.2 Files: size before buffering, then entries, expansion, pixels, text). One place; tests assert them. */
export const INGEST_LIMITS = {
  /** Release 1 upload and buffered-reply ceiling (Vercel 4.5 MB body cap): 3 MiB. */
  maxBytes: 3 * 1024 * 1024,
  zip: { maxEntries: 400, maxEntryBytes: 24 * 1024 * 1024, maxTotalBytes: 48 * 1024 * 1024, maxRatio: 100, ratioFloorBytes: 100 * 1024, maxNameLen: 200, xmlScanBytes: 4 * 1024 * 1024 },
  text: { maxChars: 1_000_000 },
  table: { maxRows: 10_000, maxCols: 50, maxSheetsRead: 1 },
  slides: { max: 120 },
  image: { maxPixels: 12_000_000, maxSide: 6000, maxOcrChars: 100_000, ocrTimeoutMs: 45_000 },
  /** Per person: how many extracted files may be live and for how long. */
  store: { maxLivePerActor: 8, ttlDays: 7, maxTextBytesPerActor: 6_000_000 },
} as const;
export type UploadKind = "csv" | "text" | "xlsx" | "docx" | "pptx" | "image";
