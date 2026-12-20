/**
 * Screening of text that may be stored as model-visible memory (WP-12). Memory never holds secrets or full phone numbers, and its text is
 * normalised so zero-width/format characters and delimiter forgeries cannot hide instructions. Pure: no DB, no env.
 */

/** Normalise to one visible line: NFKC, drop control/format characters (zero-width, bidi), collapse whitespace. */
export function normaliseText(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SECRET_PATTERNS: readonly { re: RegExp; what: string }[] = [
  { re: /-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)-----/i, what: "a private key" },
  { re: /\b(?:sk|pk|rk|ghp|gho|ghs|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{16,}/, what: "an API key" },
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/, what: "a token" },
  { re: /\bbearer\s+[A-Za-z0-9._~+/-]{12,}/i, what: "a token" },
  { re: /\b(?:password|passwd|pwd|passcode|secret|api[_ -]?key|access[_ -]?token|auth[_ -]?token|otp|pin)\b\s*(?:is|=|:)\s*\S+/i, what: "a password or key" },
  { re: /\b[A-Fa-f0-9]{32,}\b/, what: "a long hex secret" },
  { re: /\b[A-Za-z0-9+/_-]{40,}={0,2}(?![A-Za-z0-9])/, what: "a long encoded secret" },
  { re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s]*:[^\s]*@/i, what: "a connection string" },
];

/** True when the text holds a run of 8 or more digits once separators are ignored (a phone, Aadhaar, account or card number). */
export function hasLongDigitRun(s: string): boolean {
  return /(?:\+?\d[\s().-]?){8,}/.test(s) && s.replace(/\D/g, "").length >= 8;
}

export type Screened = { ok: true; text: string } | { ok: false; reason: string };

/** Normalise, then refuse secrets and phone-like numbers. Reasons are plain English and never echo the offending text. */
export function screenMemoryText(raw: string, max = 200): Screened {
  const text = normaliseText(raw);
  if (!text) return { ok: false, reason: "The value is empty." };
  if (text.length > max) return { ok: false, reason: `The value is longer than ${max} characters.` };
  for (const p of SECRET_PATTERNS) if (p.re.test(text)) return { ok: false, reason: `Memory cannot hold ${p.what}. Remove it and try again.` };
  if (hasLongDigitRun(text)) return { ok: false, reason: "Memory cannot hold phone numbers or other long numbers. Remove the number and try again." };
  return { ok: true, text };
}
