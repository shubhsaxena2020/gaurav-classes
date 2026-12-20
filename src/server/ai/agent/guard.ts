/**
 * WP-06b: the security/policy layer of the legacy assistant turn, built on the harness contract (src/server/harness/core).
 *
 * It replaces the old per-turn boolean `tainted` by the contract's cumulative effect ledger and lineage, and decides every admission with the same
 * pure policy function the harness registry uses (`offerBlock`). Behaviour for users is deliberately unchanged: a turn that read text written by other
 * people still cannot prepare a write (plan A.2: the field-level provenance EXCEPTION was withdrawn; provenance here is evidence and badges, never
 * authorisation). Nothing in this file reads the database, the environment or the network.
 */
import { createHash, randomUUID } from "node:crypto";
import { adaptLegacyTool } from "@/server/harness/core/legacy-adapter";
import { authorizePerm, CLEAN, emptyLedger, mergeLineage, recordEffect, type EffectLedger, type Lineage } from "@/server/harness/core/contract";
import type { DataClass } from "@/server/harness/core/ids";
import type { AnyHarnessTool } from "@/server/harness/core/tool";
import { offerBlock, offerStateFromLedger, type DropReason } from "@/server/harness/core/registry";
import { todayIST } from "@/lib/money";
import type { Boundary } from "../boundary";
import type { ToolDefn } from "./tools";
import type { ToolCall } from "./llm";

export type FieldSource = "you" | "records" | "derived";
/** The badges a provenance shows, one per kind of source that occurs among its fields. */
export const badgesOf = (fields: Record<string, FieldSource>): string[] => (["you", "records", "derived"] as const).filter((s) => Object.values(fields).includes(s)).map((s) => BADGE[s]);
/** What a preview shows about where its values came from. DATA ONLY: field names and sources, never values. */
export type Provenance = { label: Lineage["label"]; data: DataClass; badges: string[]; fields: Record<string, FieldSource>; from: string[] };
export type Admission = DropReason | "unclassified";

const BADGE: Record<FieldSource, string> = { you: "Typed by you", records: "Taken from your records", derived: "Matched or worked out by the assistant" };

const cache = new Map<string, AnyHarnessTool | null>();
/** The contract classification of a legacy tool, or null when it has none (the caller must then fail closed). */
export function classOf(t: ToolDefn): AnyHarnessTool | null {
  const key = `${t.name}:${t.kind}:${t.perm}`;
  if (!cache.has(key)) {
    try {
      cache.set(key, adaptLegacyTool(t));
    } catch {
      cache.set(key, null);
    }
  }
  return cache.get(key) ?? null;
}

/**
 * Does reading with this tool taint the turn? Union of the tool's own flag and the contract classification, so neither source can silently relax the
 * other (a tool author who mislabels one of them still taints). An unclassified read taints.
 */
export function taints(t: ToolDefn): boolean {
  if (t.kind !== "read") return false;
  const c = classOf(t);
  return !!t.untrustedText || !c || c.taint.produces;
}

/** Whole-word containment ("cash" is not found in "cashless"). */
const containsWord = (hay: string, needle: string) => hay.split(needle).some((_, i, parts) => {
  if (i === parts.length - 1) return false;
  const before = parts.slice(0, i + 1).join(needle);
  const after = parts.slice(i + 1).join(needle);
  return !/[\p{L}\p{N}]$/u.test(before) && !/^[\p{L}\p{N}]/u.test(after);
});

/**
 * Where a turn stands relative to the one before it. After an answer that showed text other people wrote (or a clarification whose options are stored
 * labels), the person's next message may be a short reply the model was steered to expect. `tainted` then means: a write may only be prepared from values the
 * person typed (this message and the request before it). `choice`: the message is a button the server issued, which may resume only the tool it asked about.
 */
export type Carry = { tainted: boolean; choice?: boolean; /** the one write tool a choice may resume (null: none) */ tool?: string | null; /** what the person typed: the previous request plus this message */ corpus: string };

const str = (v: unknown) => (typeof v === "string" ? v : "");
// A comma between digits is a thousands separator only when it groups them the Western way (1,000 / 10,000 / 1,000,000) or the Indian way (1,00,000 / 12,34,567).
// Any other comma ("12,50", "1,2", "1,0000") separates two numbers and must not merge them into a third.
// A group cannot start right after "digit,": that comma already belongs to the number before it. Punctuation or a word before the comma is fine ("cash,1,000").
const GROUPED = /(?<![\d.])(?<!\d,)(?:\d{1,2}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+)(?![\d]|,\d)/g;
const wordsOf = (t: string) => t.toLowerCase().replace(GROUPED, (m) => m.replaceAll(",", "")).split(/[^\p{L}\p{N}.]+/u).map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
/** Values the person must have typed for a write to be prepared after a tainted answer. Deny by default: a write tool not listed here is refused then. */
const GROUND: Record<string, (p: Record<string, unknown>) => string[]> = {
  record_fee: (p) => [str(p.studentName), String(Number(p.amountPaise) / 100), str(p.mode)],
  mark_attendance: (p) => (Array.isArray(p.changes) ? (p.changes as { name?: unknown }[]).map((c) => str(c.name)) : []),
  add_student: (p) => [str(p.name), str(p.phone)],
  post_notice: (p) => [str(p.title)],
  publish_test: (p) => [str(p.title)],
  generate_test: (p) => [str(p.batchName)],
};
/** Every needle shares a word (3+ letters) or number with what the person typed. */
function grounded(corpus: string, needles: string[]): boolean {
  const have = new Set(wordsOf(corpus));
  return needles.length > 0 && needles.every((n) => {
    const w = wordsOf(n);
    if (!w.length) return false;
    const numeric = w.every((x) => /^[\d.]+$/.test(x));
    return numeric ? w.every((x) => have.has(x) || have.has(String(Number(x)))) : w.some((x) => x.length >= 3 && have.has(x));
  });
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = `(${MONTHS.join("|")}|${MONTHS.map((m) => m.slice(0, 3)).join("|")}|sept)`;
const monthIndex = (w: string) => (w === "sept" ? 8 : MONTHS.findIndex((m) => m === w || m.slice(0, 3) === w) + 1);
/** A label that introduces a payment reference, and one that introduces a date. */
const REF_LABEL = /^(?:ref|reference|refno|ref\.|txn|utr|cheque|chq|receipt|rcpt|transaction|trxn)$/u;
const REF_FILLER = /^(?:no|no\.|number|id|#)$/u;
const DATE_LABEL = /^(?:date|dated|on|for)[:=]?$/u;
const DATE_LABEL_PREFIX = /^(?:date|dated|on|for)[:=]/iu;
const REF_LABEL_PREFIX = /^(?:ref|reference|txn|utr|cheque|chq|receipt|rcpt)[:=#]/iu;
const stripTok = (tok: string) => tok.replace(/^[\s"'(\[{]+/u, "").replace(/[\s"')\]},;:!?]+$/u, "").replace(/\.+$/u, "");
/** The one way a payment reference is read as a single token ("ref:ABC-12" becomes "abc-12"), or "" when there is none. Used for both date masking and reference matching. */
const refToken = (tok: string) => stripTok(tok).replace(REF_LABEL_PREFIX, "").toLowerCase();
/** A reference we can match safely: letters and digits, with . / # _ - between them. Spaces, commas, colons and semicolons are never part of one, so a boundary made of them is unambiguous. */
const SAFE_REF = /^[a-z0-9](?:[a-z0-9._\/#-]*[a-z0-9])?$/u;
/**
 * The text as far as DATES go. Blanked (same length, not removed):
 *  - a whitespace-separated token that holds a digit and is anything other than a plain date, number or ordinal ("REF/2026-03-05/12", "INV-05.03.26", "AB-12-34");
 *    a date written with a label ("date:2026-03-05", "on:5/3") is kept: the label says what it is;
 *  - the payment reference itself, and what follows a reference label ("ref 2026-03-05", "utr: 05/03/26"): a reference is never a date, whatever it looks like.
 *    A token that equals the reference but follows a date label ("on 2026-03-05") is the date, not the reference.
 * `masked` lists what was blanked, so a date that exists only inside a reference is known.
 */
const PLAIN_TOKEN = new RegExp(`^(?:\\d{1,2}(?:st|nd|rd|th)?|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{4}|[/-]\\d{2})?|\\d{1,2}\\.\\d{1,2}\\.(?:\\d{4}|\\d{2})|\\d{4}|[\\d,]+(?:\\.\\d+)?)$`, "u");
function maskForDates(corpus: string, ref = ""): { text: string; masked: string[] } {
  const want = ref.trim().toLowerCase().replace(/\s+/gu, " ");
  const masked: string[] = [];
  let prev = "";
  let prev2 = "";
  const text = corpus.replace(/\S+/gu, (tok) => {
    const p1 = prev;
    const p2 = prev2;
    prev2 = prev;
    prev = stripTok(tok).toLowerCase();
    const blank = () => {
      masked.push(tok);
      return " ".repeat(tok.length);
    };
    if (!/\d/.test(tok)) return tok;
    // follows a reference label ("ref 05/03/26", "reference no 2026-03-05", "utr: X")
    if (REF_LABEL.test(p1) || (REF_FILLER.test(p1) && REF_LABEL.test(p2))) return blank();
    if (REF_LABEL_PREFIX.test(stripTok(tok))) return blank();
    // a date label right before (or glued to) the token keeps it, even when it equals the reference
    const labelled = DATE_LABEL.test(p1) || DATE_LABEL_PREFIX.test(stripTok(tok));
    const core = stripTok(tok).replace(DATE_LABEL_PREFIX, "");
    if (want && !labelled && refToken(tok) === want) return blank();
    return PLAIN_TOKEN.test(core) ? tok : blank();
  });
  return { text, masked };
}
/** Every date the person wrote, as day, month and year (null when no year was written). Only real date expressions count: "5 march", "march 5th", "5/3", "05-03-2026". */
function datesIn(corpus: string): { d: number; m: number; y: number | null }[] {
  const out: { d: number; m: number; y: number | null }[] = [];
  const year = (v: string | undefined) => (v ? (v.length === 2 ? 2000 + Number(v) : Number(v)) : null);
  // A letter or digit right before the number means it is part of a longer word or reference ("REF5 Mar"), not a day. A stretch of text is read as ONE date: "5 Mar 25" is
  // 5 March 2025, so the "Mar 25" inside it is not also read as March 25.
  const taken: [number, number][] = [];
  for (const x of corpus.matchAll(new RegExp(`(?<![\\p{L}\\d/.-])(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?${MONTH_RE}\\b(?:[\\s,]+(\\d{4}|\\d{2})\\b)?`, "gu"))) {
    out.push({ d: Number(x[1]), m: monthIndex(x[2]), y: year(x[3]) });
    taken.push([x.index!, x.index! + x[0].length]);
  }
  for (const x of corpus.matchAll(new RegExp(`(?<![\\p{L}\\d])${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:[\\s,]+(\\d{4}|\\d{2})\\b)?`, "gu"))) {
    const a = x.index!;
    if (taken.some(([s, e]) => a < e && a + x[0].length > s)) continue;
    out.push({ d: Number(x[2]), m: monthIndex(x[1]), y: year(x[3]) });
  }
  // Numeric forms: day/month or day-month (a year is optional), and day.month.year (a year is required: "5.3" is a decimal number, not a date).
  for (const x of corpus.matchAll(/(?<![\p{L}\d/.-])(\d{1,2})[/-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?(?![\p{L}\d/.-])/gu)) out.push({ d: Number(x[1]), m: Number(x[2]), y: year(x[3]) });
  for (const x of corpus.matchAll(/(?<![\p{L}\d/.-])(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?![\p{L}\d/.-])/gu)) out.push({ d: Number(x[1]), m: Number(x[2]), y: year(x[3]) });
  return out;
}
/** Does a reference-like token carry a whole date (ISO, or day-month-year with a real month and day)? "AB-12-34" does not; "REF/2026-03-05/12" and "INV-05.03.26" do. */
function looksDated(tok: string): boolean {
  if (/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/u.test(tok)) return true;
  for (const x of tok.matchAll(/(?<!\d)(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/gu)) if (Number(x[2]) >= 1 && Number(x[2]) <= 12 && Number(x[1]) >= 1 && Number(x[1]) <= 31) return true;
  return false;
}
/**
 * Is this ISO date something the person said? Today is the default only when the person wrote NO date at all; otherwise the date, a day and month (with the year when
 * one was written), or "yesterday", must be in what they typed. Fails (so the assistant asks) when the text holds two different dates, or when its only date sits inside a
 * reference-like token (it is not a payment date, and today must not be assumed in its place). `ref` is the payment reference: it never grounds a date.
 */
function dateGrounded(corpus: string, iso: string, today: string, ref = ""): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const { text, masked } = maskForDates(corpus, ref);
  corpus = text;
  // An ISO date counts only as a whole token: not inside a longer number, date or reference ("12026-03-05", "2026-03-051", "REF2026-03-05X").
  const isos = [...corpus.matchAll(/(?<![\p{L}\d-])(\d{4}-\d{2}-\d{2})(?![\p{L}\d-])/gu)].map((x) => x[1]);
  const [ty, tm, td] = today.split("-").map(Number);
  const [yy, m, d] = iso.split("-").map(Number);
  const typed = datesIn(corpus);
  const yest = new Date(`${today}T00:00:00Z`);
  yest.setUTCDate(yest.getUTCDate() - 1);
  const yIso = yest.toISOString().slice(0, 10);
  const yesterday = wordsOf(corpus).includes("yesterday");
  // A date with no year means the nearest one that is not in the future: this year's, or last year's when this year's has not come yet.
  const implied = (mm: number, dd: number) => (mm > tm || (mm === tm && dd > td) ? ty - 1 : ty);
  const distinct = new Set<string>(isos);
  for (const x of typed) if (x.m >= 1 && x.m <= 12 && x.d >= 1 && x.d <= 31) distinct.add(`${x.y ?? implied(x.m, x.d)}-${String(x.m).padStart(2, "0")}-${String(x.d).padStart(2, "0")}`);
  if (yesterday) distinct.add(yIso);
  // Two different dates in what the person typed: which one is the payment date is not for the assistant to guess.
  if (distinct.size > 1) return false;
  if (isos.includes(iso)) return true;
  if (iso === today && distinct.size === 0) {
    // The default of "today" is for a message with no date in it. A date that exists only inside a reference is not "no date": ask.
    return !masked.some(looksDated);
  }
  if (typed.some((x) => x.d === d && x.m === m && (x.y === null ? yy === implied(m, d) : x.y === yy))) return true;
  return iso === yIso && yesterday;
}
/** The whole needle, as one contiguous phrase in the same order (case and spacing aside), is in what the person typed: a batch name or a payment reference is one thing, so scattered or reordered words do not name it, and a repeated word must be typed that many times. */
function groundedWhole(corpus: string, needle: string): boolean {
  const norm = (x: string) => (/^[\d.]+$/.test(x) ? String(Number(x)) : x);
  const have = wordsOf(corpus).map(norm);
  const w = wordsOf(needle).map(norm);
  if (!w.length) return false;
  for (let i = 0; i + w.length <= have.length; i++) if (w.every((x, k) => have[i + k] === x)) return true;
  return false;
}
/**
 * A payment reference must be typed COMPLETE and alone: the typed text must hold the whole reference as a maximal whitespace-delimited token (a label such as "ref:" or
 * "utr=" in front, a bracket or quote around it and sentence punctuation after it are not part of it). Case is folded; punctuation and leading zeros count ("00123" is not
 * "123", "A-12/B" is not "A12B"), and "12" is not found in "AB-12-34", nor "A-12" in "A-12,34" or "A-12;9". A reference that is not made of letters, digits and . / # _ -
 * (so a space, comma, colon or semicolon inside it) has no unambiguous boundary: it is never accepted, and the assistant asks.
 */
function referenceTyped(corpus: string, ref: string): boolean {
  const r = ref.trim().toLowerCase();
  if (!SAFE_REF.test(r)) return false;
  return corpus.split(/\s+/u).some((tok) => refToken(tok) === r);
}
/** Details beyond the main values that a write carries: a payment reference, a date, the batch of an attendance sheet or a test. Each must come from what the person typed. */
function extraGrounded(tool: string, p: Record<string, unknown>, corpus: string, today: string): boolean {
  const lc = corpus.toLowerCase();
  if (tool === "record_fee") return (!str(p.reference).trim() || referenceTyped(corpus, str(p.reference))) && dateGrounded(lc, str(p.receivedOn), today, str(p.reference));
  if (tool === "mark_attendance") return groundedWhole(corpus, str(p.batchName)) && dateGrounded(lc, str(p.date), today);
  if (tool === "generate_test") return groundedWhole(corpus, str(p.batchName));
  return true;
}

/** A reply that adds nothing the person could have steered a write with ("ok", "yes please", "go ahead"). */
const ACK = new Set(["ok", "okay", "k", "yes", "yeah", "yep", "yup", "sure", "fine", "go", "ahead", "proceed", "confirm", "do", "it", "that", "this", "please", "thanks", "thank", "you", "right", "correct", "alright", "done", "now", "then", "and", "haan", "han", "ha", "haanji", "ji", "jee", "theek", "thik", "hai", "h", "kar", "karo", "karna", "dijiye", "de", "dena", "accha", "acha", "sahi", "bilkul", "hmm", "hm", "so", "is", "be", "the", "a", "just", "all", "good", "great", "perfect", "cool"]);
export const bareAck = (t: string) => wordsOf(t).every((w) => ACK.has(w));

export class TurnGuard {
  /** The "run" of the legacy assistant: one user message. A card prepared in it is bound to this id. */
  readonly turn = `turn_${randomUUID()}`;
  private ledger: EffectLedger = emptyLedger();
  private lineage: Lineage = CLEAN;
  private readonly reads: { text: string; lineage: Lineage }[] = [];

  constructor(private readonly role: string, private readonly userText: string, private readonly boundary: Boundary, private readonly carry?: Carry) {}

  /** Why a write that was just prepared may not be stored for Confirm because of what the PREVIOUS turn showed, or null. */
  carryProblem(tool: string, payload: Record<string, unknown>, now: Date = new Date()): "carried_taint" | null {
    const c = this.carry;
    if (!c) return null;
    if (c.choice) {
      // A button resumes only the tool that asked (a clean one too), and a tainted one that no write tool asked about resumes nothing.
      if (c.tool && c.tool !== tool) return "carried_taint";
      if (c.tainted && !c.tool) return "carried_taint";
    } else if (!c.tainted) return null;
    const need = Object.hasOwn(GROUND, tool) ? GROUND[tool](payload) : null;
    // A bare acknowledgement is grounded in nothing it says: the earlier request is not borrowed for it (the answer in between may have steered the details).
    const corpus = !c.choice && bareAck(this.userText) ? this.userText : c.corpus;
    if (!need || !grounded(corpus, need)) return "carried_taint";
    return extraGrounded(tool, payload, corpus, todayIST(now)) ? null : "carried_taint";
  }

  /** The turn before this one showed text other people wrote (a clarification asked now inherits that). */
  get carried(): boolean {
    return !!this.carry?.tainted;
  }

  /** True once the turn read text other people wrote (directly or because a result quoted a roster name). Cumulative; never resets. */
  get tainted(): boolean {
    return this.ledger.sawUntrusted || this.ledger.influenced;
  }
  get effects(): EffectLedger {
    return this.ledger;
  }
  get lineageNow(): Lineage {
    return this.lineage;
  }

  private note(capability: "read_own" | "read_untrusted", l: Lineage) {
    this.ledger = recordEffect(this.ledger, capability, l);
    this.lineage = mergeLineage(this.lineage, l);
  }

  /** Text that came from stored labels (batch, branch or test names, option lists) entered the model's context through a tool's error or question. */
  noteStored(from: string) {
    this.note("read_untrusted", { label: "untrusted", data: "D2", from: [from] });
  }

  /** Called with a whole step's calls BEFORE any of them runs, so [write, read] is blocked exactly like [read, write]. */
  admitStep(calls: ToolCall[], tools: ToolDefn[]) {
    for (const c of calls) {
      const t = tools.find((x) => x.name === c.function.name);
      if (t && taints(t)) this.note("read_untrusted", { label: "untrusted", data: classOf(t)?.data.emits ?? "D3", from: [`tool:${t.name}`] });
    }
  }

  /**
   * Execution-time check, repeated for every call and independent of what was offered: a known permission held by the role, and a contract
   * classification. Unknown permission, unclassified tool or a role without the permission is a denial. Reads are never blocked by taint.
   */
  check(t: ToolDefn): Admission | null {
    if (!authorizePerm(this.role, t.perm)) return "permission";
    const c = classOf(t);
    if (!c) return "unclassified";
    if (t.kind === "read") return null;
    return offerBlock(c, this.role, "chat", offerStateFromLedger(this.ledger));
  }

  /** What a call returned. Anything that quotes a roster name the user did not type was written by other people and taints, whichever tool it came from. */
  record(t: ToolDefn | null, name: string, out: string) {
    const said = this.userText.toLowerCase();
    if (this.boundary.namesIn(out).some((n) => !said.includes(n.toLowerCase()))) {
      this.note("read_untrusted", { label: "untrusted", data: "D2", from: [`quote:${name}`] });
      return;
    }
    if (t && t.kind === "read" && !taints(t)) {
      const l: Lineage = { label: "trusted", data: classOf(t)?.data.emits ?? "D3", from: [`tool:${t.name}`] };
      this.reads.push({ text: out, lineage: l });
      this.note("read_own", l);
    }
  }

  /** Field-level provenance of a prepared payload, for the card's badges and the stored origin. */
  provenance(payload: Record<string, unknown>): Provenance {
    const said = this.userText.toLowerCase();
    const typed = new Set(wordsOf(said));
    const fields: Record<string, FieldSource> = {};
    const parts: Lineage[] = [];
    for (const [k, v] of Object.entries(payload)) {
      let src: FieldSource = "derived";
      let l: Lineage = this.lineage;
      // Attribution is by what the value IS, not by a text coincidence: an amount in paise is compared with the rupees the person typed, a number only by
      // whole-number token, an id never (it is something the assistant resolved), and a short string only as a whole word.
      const isId = typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
      const money = /Paise$/.test(k) && typeof v === "number";
      const typedByYou = isId ? false : money ? typed.has(String(v / 100)) : typeof v === "number" ? typed.has(String(v)) : typeof v === "string" && v.trim().length >= 2 && containsWord(said, v.trim().toLowerCase());
      if (typedByYou) {
        src = "you";
        l = CLEAN;
      } else if (!money && (typeof v === "string" || typeof v === "number")) {
        const hit = this.reads.find((r) => String(v).length >= 2 && containsWord(r.text.toLowerCase(), String(v).toLowerCase()));
        if (hit) {
          src = "records";
          l = hit.lineage;
        }
      }
      fields[k] = src;
      parts.push(l);
    }
    const merged = parts.length ? mergeLineage(...parts) : CLEAN;
    // The label of the card is the label of the whole turn: a field typed by the user does not wash a tainted turn clean.
    const lineage = mergeLineage(merged, { label: this.lineage.label, data: "D0", from: [] });
    const badges = badgesOf(fields);
    return { label: lineage.label, data: lineage.data, badges, fields, from: [...lineage.from] };
  }
}

// ---------------------------------------------------------------------------------------------
// Pending-action origin: what a stored card is bound to
// ---------------------------------------------------------------------------------------------
/** `call` is the server-issued ordinal of the call inside its model step (1, 2, ...), never an id the provider chose. `rev` is the preview revision: it changes on every refresh. */
export type Origin = { v: 1; turn: string; step: number; call: number; tool: string; /** the live-object fingerprint the preview showed */ object: string; /** preview revision token: Confirm must present the one of the preview it rendered */ rev: string; label: Lineage["label"]; provenance: Provenance; mac: string };
export type OriginInput = { turn: string; step: number; call: number; provenance: Provenance };

/** Stable JSON (sorted keys): jsonb does not keep key order, so the digest of a stored provenance must not depend on it. */
const canon = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v as object).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v) ?? "null");

type MacParts = { id: string; userId: string; tool: string; payloadHash: string; pv: string; turn: string; step: number; call: number; object: string; rev: string; label: string; prov: string };
const macOf = (p: MacParts) => createHash("sha256").update(["origin3", p.id, p.userId, p.tool, p.payloadHash, p.pv, p.turn, p.step, p.call, p.object, p.rev, p.label, p.prov].join("\n")).digest("hex");
const provDigest = (p: unknown) => createHash("sha256").update(canon(p)).digest("hex");

const SOURCES: FieldSource[] = ["you", "records", "derived"];
/** The stored provenance must have exactly the shape this server writes (it is shown on the card and part of the seal). */
export function provenanceProblem(p: unknown): string | null {
  const o = p as Partial<Provenance> | null | undefined;
  if (!o || typeof o !== "object") return "no provenance";
  if (o.label !== "trusted" && o.label !== "untrusted") return "bad provenance label";
  if (typeof o.data !== "string" || !Array.isArray(o.badges) || !o.badges.every((b) => typeof b === "string" && Object.values(BADGE).includes(b))) return "bad provenance badges";
  if (!o.fields || typeof o.fields !== "object" || Array.isArray(o.fields) || !Object.values(o.fields).every((s) => SOURCES.includes(s as FieldSource))) return "bad provenance fields";
  if (!Array.isArray(o.from) || !o.from.every((f) => typeof f === "string")) return "bad provenance sources";
  return null;
}

/** A fresh preview revision token. */
export const newRev = () => randomUUID();

/** `preview` is the card as shown: it is part of the seal, so a changed display on a stored card does not verify. */
type RowKey = { id: string; userId: string; tool: string; payloadHash: string; preview: unknown };
const keyOf = (r: RowKey) => ({ id: r.id, userId: r.userId, tool: r.tool, payloadHash: r.payloadHash, pv: provDigest(r.preview) });
/** Seals an origin to one card row. The id is part of the seal, so an origin copied onto another card does not verify. */
export function sealOrigin(row: RowKey, o: OriginInput, object: string, rev: string = newRev()): Origin {
  const label = o.provenance.label;
  return { v: 1, turn: o.turn, step: o.step, call: o.call, tool: row.tool, object, rev, label, provenance: o.provenance, mac: macOf({ ...keyOf(row), turn: o.turn, step: o.step, call: o.call, object, rev, label, prov: provDigest(o.provenance) }) };
}
/** The same origin re-sealed for a refreshed card: a new object fingerprint AND a new revision token (a submission from the old card is now stale). */
export const resealOrigin = (row: RowKey, o: Origin, object: string, rev: string = newRev()): Origin => ({ ...o, object, rev, mac: macOf({ ...keyOf(row), turn: o.turn, step: o.step, call: o.call, object, rev, label: o.label, prov: provDigest(o.provenance) }) });

/** Why a stored card may not run, or null. Fail closed: a missing, malformed, foreign, re-pointed or influenced origin is a refusal. */
export function originProblem(row: { id: string; userId: string; tool: string; payloadHash: string; preview: unknown; binding: string; origin: unknown }): string | null {
  const o = row.origin as Partial<Origin> | null | undefined;
  if (!o || typeof o !== "object" || o.v !== 1) return "no origin";
  if (typeof o.turn !== "string" || !/^turn_[0-9a-f-]{36}$/.test(o.turn) || !Number.isInteger(o.step) || (o.step as number) < 1 || !Number.isInteger(o.call) || (o.call as number) < 1 || typeof o.object !== "string" || typeof o.mac !== "string" || typeof o.rev !== "string" || !/^[0-9a-f-]{36}$/.test(o.rev)) return "malformed origin";
  const bad = provenanceProblem(o.provenance);
  if (bad) return bad;
  if (o.tool !== row.tool) return "origin is for another tool";
  if (o.label !== "trusted") return "prepared from untrusted input";
  if (o.object !== row.binding) return "object version does not match";
  if (o.mac !== macOf({ ...keyOf(row), turn: o.turn, step: o.step as number, call: o.call as number, object: o.object, rev: o.rev, label: o.label, prov: provDigest(o.provenance) })) return "origin seal does not match";
  return null;
}
