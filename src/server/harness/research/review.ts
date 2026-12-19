/** Staff review of a citation (H4-17): freshly loaded authority, run-scoped, only from pending, only while the source digest still matches. */
import { authorizeEffect, type Authority } from "../core/contract";
import type { ReviewState } from "./citations";
import type { ResearchStore } from "./store";

export type ReviewOutcome = { ok: true } | { ok: false; reason: "denied" | "not_reviewable" };

/** `auth` must come from an AuthorityLoader call made for THIS review, not a cached copy. */
export async function reviewCitation(store: ResearchStore, auth: Authority | null, runId: string, citationId: string, state: Exclude<ReviewState, "pending">, now: Date, perm = "assistant.use"): Promise<ReviewOutcome> {
  if (!authorizeEffect(auth, perm)) return { ok: false, reason: "denied" };
  return (await store.review(runId, citationId, auth!.actorId, state, now)) ? { ok: true } : { ok: false, reason: "not_reviewable" };
}
