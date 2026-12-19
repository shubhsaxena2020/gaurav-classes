/**
 * Artifact limits (plan A.2 footprint + ingestion; H-10, H-12). Pure constants, safe to import anywhere.
 * Every limit is checked BEFORE any expensive work (rendering, storage writes).
 */
export const LIMITS = {
  /** Serialised DocSpec JSON (UTF-8 bytes) accepted for rendering. */
  docSpecBytes: 256 * 1024,
  blocks: 400,
  listItems: 200,
  tableColumns: 12,
  tableRows: 500,
  tableCells: 4000,
  questions: 200,
  options: 8,
  textChars: 8000,
  totalChars: 150_000,
  /** One rendered artifact. Release 1 buffers replies, so stay under 3 MiB (Vercel 4.5 MB body cap, plan A.2 transport). */
  artifactBytes: 3 * 1024 * 1024,
  /** Initial retained-artifact cap (plan: 200 MB) and the soft alert fraction. */
  retainedCapBytes: 200 * 1024 * 1024,
  alertFraction: 0.8,
  /** Generated per calendar month (separate counter from retained). */
  monthlyCapBytes: 600 * 1024 * 1024,
  /** Per-actor retained quota, so one user cannot take the whole budget. */
  perActorBytes: 50 * 1024 * 1024,
  /** Wall time a single render may take before it is abandoned. */
  renderMs: 20_000,
  /** Minutes a minted download stays valid is irrelevant here: delivery is session-gated, so no link outlives a session. */
  defaultTtlHours: 72,
  pdfPages: 120,
  /** Pins extend an artifact up to this many days and draw on a separate per-actor quota. */
  pinMaxDays: 30,
  pinnedBytesPerActor: 10 * 1024 * 1024,
  /** Purge lease and storage-call timeout. */
  /** An uncertain upload is deleted twice, this far apart, before its charge is released (longer than any storage call can run). */
  settleMs: 60_000,
  leaseMs: 5 * 60_000,
  storageMs: 15_000,
  /** Renders run one at a time; at most this many may wait (H-11 serialised heavy work). */
  maxQueuedRenders: 2,
} as const;

export const ARTIFACT_KINDS = ["pdf", "csv", "html"] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/** Fixed content types: never taken from a caller. */
export const CONTENT_TYPES: Record<ArtifactKind, string> = {
  pdf: "application/pdf",
  csv: "text/csv; charset=utf-8",
  html: "text/html; charset=utf-8",
};
