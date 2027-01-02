import type { PreviewLines } from "./tools";

/** The model proposes the operation. Its provenance, never its phrasing, changes the review. */
export function reviewPreview(preview: PreviewLines, sources: Set<string>) {
  if (!sources.size) return;
  const origin = [...sources].join(" and ");
  preview.warnings = [...(preview.warnings ?? []), "This request used " + origin + ". Check every detail before confirming this change."];
}

const words = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const factors: Record<string, number> = { hundred: 100, thousand: 1000, k: 1000, lakh: 100000, crore: 10000000 };

/** Compare a proposed rupee value, including the scale, without interpreting the request. */
export function givenAmounts(text: string) {
  const tokens = text.toLowerCase().replace(/(\d),(?=\d)/g, "$1").match(/\d+(?:\.\d+)?|[a-z]+|[^\s]/g) ?? [];
  return tokens.flatMap((token, i) => {
    const number = /^\d/.test(token) ? Number(token) : words.indexOf(token);
    const factor = Object.hasOwn(factors, tokens[i + 1]) ? factors[tokens[i + 1]] : 1;
    return number >= 0 ? [number * factor] : [];
  });
}

/** Verify an intermediate total from a supplied unit price and whole quantity. */
export function statedProduct(given: Set<number>, total: number) {
  for (const price of given) {
    const count = total / price;
    if (price > 0 && count > 0 && count !== price && Number.isSafeInteger(count) && given.has(count)) return true;
  }
  return false;
}

export function amountGiven(text: string, amount: number) {
  return givenAmounts(text).some(n => Math.abs(n - amount) < 1e-6);
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const contains = (text: string, value: string) => (" " + plain(text) + " ").includes(" " + plain(value) + " ");

/** Text other people will read, which the person did not type themselves. */
export function writtenByAssistant(args: object, user: string): boolean {
  return Object.entries(args).some(([key, value]) => value && typeof value === "object" ? writtenByAssistant(value, user) :
    /^(?:body|message|text)$/.test(key) && typeof value === "string" && !!value.trim() && !contains(user, value));
}

/** Only arguments supplied by the model are checked, never server-resolved ids or defaults. */
export function foreignField(args: object, user: string, sources: string[]): string | undefined {
  for (const [key, value] of Object.entries(args)) {
    if (value && typeof value === "object") {
      const field = foreignField(value, user, sources);
      if (field) return field;
    } else if (/phone/i.test(key) && typeof value === "string") {
      if (!user.replace(/\D/g, "").includes(value.replace(/\D/g, ""))) return key;
    } else if (typeof value === "number" && /amount|discount|refund/i.test(key)) {
      if (!amountGiven(user, value)) return key;
    } else if (typeof value === "string" && value.trim() && !contains(user, value)) {
      if (/^(?:student|name|test)$/.test(key) && !plain(value).split(" ").some(w => contains(user, w))) return key;
      if (/^(?:title|body|reason|note|reference|message|text|school|remark)$/.test(key) &&
        sources.some(s => contains(s, value) || plain(value).split(" ").some(w => w.length > 3 && !contains(user, w) && contains(s, w)))) return key;
    }
  }
}
