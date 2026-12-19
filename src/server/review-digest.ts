import { createHash } from "node:crypto";

/** What a reviewer approves: the question exactly as a student would see and be graded on it, plus the explanation shown afterwards. */
export type ReviewContent = { type: string; body: string; options: unknown; answer: unknown; explanation: string };

const stable = (v: unknown): unknown => (Array.isArray(v) ? v.map(stable) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])])) : v);

/** A digest of the exact content. Changing any grading field or the text makes an earlier approval stale. */
export const reviewDigest = (q: ReviewContent): string => createHash("sha256").update(JSON.stringify(stable([q.type, q.body, q.options ?? [], q.answer, q.explanation ?? ""]))).digest("hex");

/** Marker written by the R9 migration for tests that were already out of draft: valid only while the snapshot is unchanged (any edit replaces it). */
export const LEGACY_REVIEWED = "legacy";

/** Whether a snapshot still needs a person's approval before its test can be published. */
export const needsReview = (q: ReviewContent & { aiFlagged: boolean; reviewedDigest: string | null }): boolean => q.aiFlagged && !(q.reviewedDigest === LEGACY_REVIEWED || q.reviewedDigest === reviewDigest(q));
