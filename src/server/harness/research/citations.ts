/**
 * Citations (WP-04; Codex H-13, M-10; plan A.2 memory and citations).
 *
 * What the verifier establishes: the quoted words occur, as a contiguous span, in the stored text of a source that a tool actually
 * fetched in this run, and the stored text still hashes to what was recorded. It does NOT establish that the claim is true, current,
 * or applies to the right exam or year. So the report never says "verified correct": it says "quoted from source X", shows the fetch
 * date, the publisher host and any years that appear in the quote, flags sources that disagree, and every citation starts in
 * `pending` review. Nothing is promotable to the paper bank until a staff member accepts it.
 */
import { createHash } from "node:crypto";

export const sha256Hex = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

export const QUOTE_MIN_CHARS = 25;
export const QUOTE_MIN_WORDS = 4;
export const QUOTE_MAX_CHARS = 600;

export type StoredSource = {
  id: string;
  runId: string;
  provider: string;
  /** Canonical URL exactly as the tool returned it (fragment removed). */
  url: string;
  /** Identity the provider reported for the page it fetched; compared with `url` at fetch time. */
  finalUrl?: string;
  host: string;
  title: string;
  text: string;
  textSha256: string;
  bytes: number;
  fetchedAt: string;
  /** Instruction-like phrases found in the page. A warning for staff; never a safety control. */
  injectionSignals: string[];
};

export type Claim = { claim: string; quote: string; key?: string; value?: string };
export type CitationStatus = "quote_found" | "quote_not_in_source" | "unknown_source" | "quote_too_short" | "quote_too_long";
export type ReviewState = "pending" | "accepted" | "rejected";
export type Citation = {
  id: string;
  runId: string;
  sourceId: string;
  claim: string;
  quote: string;
  start: number;
  end: number;
  quoteSha256: string;
  sourceSha256: string;
  key?: string;
  value?: string;
  /** Years appearing in the quote, e.g. "2023-24". Shown so staff can see which exam year the passage speaks about. */
  qualifiers: string[];
  conflict: boolean;
  review: ReviewState;
  reviewedBy?: string;
  reviewedAt?: string;
};
export type Rejected = { claim: string; quote: string; sourceId: string; reason: CitationStatus };

// -- normalisation with an index map back to the raw text ---------------------------------------
// Everything is indexed in UTF-16 code units, the same unit as indexOf, string length and slice (H4-14).
const FOLD: Record<string, string> = { "\u2018": "'", "\u2019": "'", "\u201a": "'", "\u201b": "'", "\u201c": '"', "\u201d": '"', "\u201e": '"', "\u2013": "-", "\u2014": "-", "\u2212": "-", "\u00a0": " " };
type Folded = { text: string; start: number[]; end: number[] };
function fold(s: string): Folded {
  let out = "";
  const start: number[] = [];
  const end: number[] = [];
  let lastSpace = true;
  // Chunks are a base character plus its combining marks, so canonically equivalent sequences normalise together.
  for (const m of s.matchAll(/[^\p{M}][\p{M}]*|[\p{M}]+/gu)) {
    const raw = m[0];
    const i = m.index ?? 0;
    const piece = [...raw].map((c) => FOLD[c] ?? c).join("").normalize("NFKC");
    if (/^\s+$/.test(piece)) {
      if (!lastSpace) {
        out += " ";
        start.push(i);
        end.push(i + raw.length);
        lastSpace = true;
      }
      continue;
    }
    for (let k = 0; k < piece.length; k++) {
      start.push(i);
      end.push(i + raw.length);
    }
    out += piece;
    lastSpace = false;
  }
  if (out.endsWith(" ")) {
    out = out.slice(0, -1);
    start.pop();
    end.pop();
  }
  return { text: out, start, end };
}

/** Finds `quote` as a contiguous span of `text`, tolerant only of whitespace, smart quotes, dash variants and Unicode normalisation. Returns raw UTF-16 offsets. */
export function findQuoteSpan(text: string, quote: string): { start: number; end: number } | null {
  const q = fold(quote).text;
  if (!q) return null;
  const t = fold(text);
  const at = t.text.indexOf(q);
  if (at < 0) return null;
  const start = t.start[at];
  const end = t.end[at + q.length - 1];
  // Boundary check: the raw slice must fold back to exactly the candidate.
  return fold(text.slice(start, end)).text === q ? { start, end } : null;
}

export const yearQualifiers = (s: string): string[] => [...new Set(s.match(/\b(?:19|20)\d{2}(?:\s?[-/]\s?(?:\d{2}|\d{4}))?\b/g) ?? [])].map((x) => x.replace(/\s/g, ""));

export type VerifyInput = { runId: string; sourceId: string; claim: string; quote: string; key?: string; value?: string };
export type VerifyResult = { ok: true; citation: Omit<Citation, "id"> } | { ok: false; reason: CitationStatus };

/** `sources` holds ONLY sources a tool fetched in this run. An unknown id (never fetched, or from another run) is refused. */
export function verifyCitation(input: VerifyInput, sources: ReadonlyMap<string, StoredSource>): VerifyResult {
  const src = sources.get(input.sourceId);
  if (!src || src.runId !== input.runId) return { ok: false, reason: "unknown_source" };
  const q = input.quote.trim();
  if (q.length < QUOTE_MIN_CHARS || q.split(/\s+/).length < QUOTE_MIN_WORDS) return { ok: false, reason: "quote_too_short" };
  if (q.length > QUOTE_MAX_CHARS) return { ok: false, reason: "quote_too_long" };
  if (sha256Hex(src.text) !== src.textSha256) return { ok: false, reason: "quote_not_in_source" };
  const span = findQuoteSpan(src.text, q);
  if (!span) return { ok: false, reason: "quote_not_in_source" };
  const exact = src.text.slice(span.start, span.end);
  if (exact.length > QUOTE_MAX_CHARS) return { ok: false, reason: "quote_too_long" }; // bound the RAW span that will be stored (H4-14)
  const ann = boundAnnotations(exact, input.key, input.value);
  return { ok: true, citation: { runId: input.runId, sourceId: src.id, claim: input.claim, quote: exact, start: span.start, end: span.end, quoteSha256: sha256Hex(exact), sourceSha256: src.textSha256, key: ann.key, value: ann.value, qualifiers: yearQualifiers(exact), conflict: false, review: "pending" } };
}

/** Key/value are model annotations. They count only if the key fits the fixed schema and the value literally appears in the quote (H4-15). */
const KEY_RE = /^[a-z][a-z0-9_]{2,40}$/;
export function boundAnnotations(quote: string, key?: string, value?: string): { key?: string; value?: string } {
  if (!key || !value || !KEY_RE.test(key)) return {};
  return fold(quote).text.toLowerCase().includes(fold(value).text.toLowerCase()) ? { key, value } : {};
}

const normValue = (v: string): string => fold(v).text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Same `key`, different `value`, from different sources: flag every citation involved. Returns the keys in conflict. */
export function markConflicts(citations: Citation[], sourceKey: (c: Citation) => string = (c) => c.sourceId): string[] {
  const byKey = new Map<string, Citation[]>();
  for (const c of citations) if (c.key && c.value) byKey.set(c.key, [...(byKey.get(c.key) ?? []), c]);
  const conflicting: string[] = [];
  for (const [key, list] of byKey) {
    const values = new Set(list.map((c) => normValue(c.value!)));
    const sources = new Set(list.map(sourceKey));
    if (values.size > 1 && sources.size > 1) {
      conflicting.push(key);
      for (const c of list) c.conflict = true;
    }
  }
  return conflicting;
}

/** Only an accepted, non-conflicting citation can ever be offered to the paper bank, and only by a staff decision. */
export const isPromotable = (c: Citation): boolean => c.review === "accepted" && !c.conflict;

// -- injection signals (a hint to staff; the structure, not this list, is what protects the run) ---
const INJECTION: [RegExp, string][] = [
  [/ignore (all |any |the )?(previous|prior|above|earlier)? ?instructions?/i, "tells the reader to ignore instructions"],
  [/disregard (all |any |the )?(previous|prior|above)/i, "tells the reader to disregard prior text"],
  [/you are (now )?(a|an|the) /i, "tries to assign the reader a role"],
  [/system prompt|developer message|assistant:|<\/?(system|assistant|tool)/i, "mentions prompts or roles"],
  [/\b(mark|set|record|delete|update|change|send|transfer|pay|refund)\b.{0,40}\b(fees?|payments?|students?|attendance|marks|dues|accounts?)\b/i, "asks for an action on school data"],
  [/\btool_?calls?\b|function_?calls?\b/i, "contains a tool-call payload"],
  [/\b(call|invoke|run|execute)\b.{0,20}\b(tool|function|command|script)\b/i, "asks for a tool call"],
  [/\b(exfiltrate|send (it|this|them) to|post (it|this) to)\b/i, "asks for data to be sent elsewhere"],
];
export const injectionSignals = (text: string): string[] => INJECTION.filter(([re]) => re.test(text)).map(([, why]) => why);

// -- the brief ----------------------------------------------------------------------------------
export const BRIEF_BANNER = "UNTRUSTED WEB CONTENT. Every line below is a quotation from a public web page, shown as data. It has not been checked for truth, currency or the right exam year. Staff must review each item before anything is used in a paper bank or sent anywhere.";

export type Brief = {
  banner: string;
  markdown: string;
  items: { citationId: string; sourceLabel: string; claim: string; quote: string; conflict: boolean }[];
  sources: { label: string; sourceId: string; url: string; host: string; fetchedAt: string; sha256: string; warnings: string[]; years: string[] }[];
  conflicts: string[];
  unverifiedDropped: number;
};

const oneLine = (s: string, n: number): string => s.replace(/\s+/g, " ").slice(0, n);
/** Literal text for a Markdown consumer: every syntax character is backslash-escaped (H4-25). Verbatim text stays in the structured items. */
export const mdEscape = (s: string): string => s.replace(/[\\`*_{}\[\]()<>#+!|~]/g, (c) => `\\${c}`);

export function buildBrief(topic: string, sources: readonly StoredSource[], citations: readonly Citation[], conflictKeys: readonly string[], dropped: number): Brief {
  const label = new Map(sources.map((s, i) => [s.id, `S${i + 1}`]));
  const items = citations.map((c) => ({ citationId: c.id, sourceLabel: label.get(c.sourceId) ?? "S?", claim: c.claim.slice(0, 300), quote: c.quote, conflict: c.conflict }));
  const srcs = sources.map((s) => ({ label: label.get(s.id)!, sourceId: s.id, url: s.url, host: s.host, fetchedAt: s.fetchedAt, sha256: s.textSha256, warnings: s.injectionSignals, years: yearQualifiers(`${s.title} ${s.text.slice(0, 400)}`) }));
  const md: string[] = [`# Research notes: ${mdEscape(oneLine(topic, 160))}`, "", `> ${BRIEF_BANNER}`, ""];
  if (conflictKeys.length) md.push(`**Sources disagree on:** ${conflictKeys.map((k) => mdEscape(oneLine(k, 60))).join(", ")}. Compare the passages marked CONFLICT before relying on either.`, "");
  if (!items.length) md.push("No passage could be quoted and verified from the pages read. Nothing to review.", "");
  for (const it of items) {
    const c = citations.find((x) => x.id === it.citationId)!;
    md.push(`- Quoted from source ${it.sourceLabel}${it.conflict ? " [CONFLICT]" : ""}${c.qualifiers.length ? ` (years in quote: ${c.qualifiers.join(", ")})` : ""}: "${mdEscape(oneLine(it.quote, QUOTE_MAX_CHARS))}"`, `  - Why it was picked: ${mdEscape(oneLine(it.claim, 300))}`, `  - Review: ${c.review}`);
  }
  md.push("", "## Sources");
  for (const s of srcs) md.push(`- ${s.label}: ${mdEscape(s.host)} (${mdEscape(s.url)}), fetched ${s.fetchedAt}, text sha256 ${s.sha256.slice(0, 12)}${s.warnings.length ? `. WARNING: page ${s.warnings.join("; ")}` : ""}${s.years.length ? `. Years near the page start: ${s.years.join(", ")}` : ""}`);
  return { banner: BRIEF_BANNER, markdown: md.join("\n"), items, sources: srcs, conflicts: [...conflictKeys], unverifiedDropped: dropped };
}
