/** The closed vocabulary of memory (plan A.2: typed preferences only, plus one bounded free-text note that is stored inert). Pure. */
import { screenMemoryText } from "./screen";

export const PREF_KEYS = ["default_batch", "option_count", "paper_difficulty", "report_format"] as const;
export type PrefKey = (typeof PREF_KEYS)[number];
export const MEMORY_KEYS = [...PREF_KEYS, "note"] as const;
export type MemoryKey = (typeof MEMORY_KEYS)[number];
export const isPrefKey = (k: unknown): k is PrefKey => typeof k === "string" && (PREF_KEYS as readonly string[]).includes(k);

export const PREF_LABEL: Record<MemoryKey, string> = {
  default_batch: "Usual batch",
  option_count: "Options per question",
  paper_difficulty: "Usual paper difficulty",
  report_format: "Usual report format",
  note: "Note",
};

/** Retention (days). A memory always expires; the longest allowed is one year. */
export const TTL = { prefUser: 90, prefCentre: 180, note: 30, max: 365 } as const;
/** Size caps per owner. */
export const CAPS = { userActive: 24, userNotes: 10, centreActive: 8, noteChars: 200, valueChars: 80 } as const;

export type ParsedValue = { ok: true; value: string } | { ok: false; reason: string };

/** Validate and canonicalise one value for one key. Free text goes through the secret/phone screen; typed values are matched exactly. */
export function parseMemoryValue(key: string, raw: string): ParsedValue {
  const v = typeof raw === "string" ? raw.trim() : "";
  switch (key) {
    case "option_count": {
      const n = Number(v);
      return Number.isInteger(n) && n >= 3 && n <= 6 ? { ok: true, value: String(n) } : { ok: false, reason: "Options per question must be a whole number from 3 to 6." };
    }
    case "paper_difficulty": {
      const l = v.toLowerCase();
      return ["easy", "medium", "hard", "mixed"].includes(l) ? { ok: true, value: l } : { ok: false, reason: "Paper difficulty must be easy, medium, hard or mixed." };
    }
    case "report_format": {
      const l = v.toLowerCase();
      return ["print", "csv"].includes(l) ? { ok: true, value: l } : { ok: false, reason: "Report format must be print or csv." };
    }
    case "default_batch": {
      const s = screenMemoryText(v, CAPS.valueChars);
      if (!s.ok) return s;
      return /^[\p{L}\p{N} .,'&()/+-]{2,80}$/u.test(s.text) ? { ok: true, value: s.text } : { ok: false, reason: "A batch name uses letters, numbers and simple punctuation only." };
    }
    case "note": {
      const s = screenMemoryText(v, CAPS.noteChars);
      return s.ok ? { ok: true, value: s.text } : s;
    }
    default:
      return { ok: false, reason: "That is not something memory can hold." };
  }
}
