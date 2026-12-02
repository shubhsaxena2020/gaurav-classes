/**
 * Keeps personal data out of anything sent to a language model. Known names (students of the branch) become tokens such
 * as [STUDENT_1]; phone numbers, e-mail addresses and UPI-style handles are removed whatever they look like. The
 * tokens can be swapped back locally with restore(); the model never sees the real values.
 */
const PHONE = /(?:\+?\d{1,3}[\s-]?)?(?:\d[\s-]?){9,12}\d/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class Pseudonymiser {
  private readonly tokens = new Map<string, string>();
  private readonly patterns: { re: RegExp; token: string }[] = [];

  /** `names` are full names; each full name and each part of 3+ letters is replaced. */
  constructor(names: string[] = []) {
    const seen = new Set<string>();
    names.forEach((full) => {
      const clean = full.trim();
      if (!clean || seen.has(clean.toLowerCase())) return;
      seen.add(clean.toLowerCase());
      const token = `[STUDENT_${seen.size}]`;
      this.tokens.set(token, clean);
      this.patterns.push({ re: new RegExp(`(?<![\\p{L}\\p{N}])${esc(clean)}(?![\\p{L}\\p{N}])`, "giu"), token });
    });
    // Parts of names go after the full names (longest first), so "Aarav Demo Sharma" is one token, not three.
    const parts = new Map<string, string>();
    for (const p of this.patterns) {
      const full = this.tokens.get(p.token)!;
      for (const part of full.split(/\s+/)) if (part.length >= 3 && !parts.has(part.toLowerCase())) parts.set(part.toLowerCase(), p.token);
    }
    [...parts.entries()]
      .sort((a, b) => b[0].length - a[0].length)
      .forEach(([part, token]) => this.patterns.push({ re: new RegExp(`(?<![\\p{L}\\p{N}])${esc(part)}(?![\\p{L}\\p{N}])`, "giu"), token }));
  }

  /** The token standing for a known name (the name must have been passed to the constructor). */
  tokenFor(name: string): string {
    for (const [token, full] of this.tokens) if (full.toLowerCase() === name.trim().toLowerCase()) return token;
    return "[STUDENT]";
  }

  scrub(text: string): string {
    let out = text.replace(EMAIL, "[EMAIL]").replace(PHONE, "[PHONE]");
    for (const p of this.patterns) out = out.replace(p.re, p.token);
    return out;
  }

  restore(text: string): string {
    let out = text;
    for (const [token, full] of this.tokens) out = out.split(token).join(full);
    return out;
  }
}
