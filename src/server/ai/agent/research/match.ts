// Holding a claim to the page it came from. Code only: no model decides whether a passage exists.
const squash = (s: string) => s.normalize("NFKC").replace(/[“”"'‘’`*|]/g, "").replace(/[‐-―]/g, "-").replace(/\s+/g, "").toLowerCase();

/** The 1-based page that holds the passage, or 0. Parts split by an ellipsis must appear on one page in order. */
/** Table columns of public documents, kept apart so that two figures side by side do not read as one long number. */
export const splitColumns = (page: string) => page.replace(/(\d{3,})(?=[ \t\r\n]+\d{3})/g, "$1 |");

/** Some PDFs give back Hindi letters out of order, so a quote never matches them. The figures do: this takes the
 *  page's own lines around a full date or a long number. Such a passage must then be confirmed by the second reading. */
export function linesWith(pages: string[], value: string) {
  const figure = /\d{1,2}[-./]\d{1,2}[-./]\d{2,4}|\d{5,}|\d{1,3}(?:,\d{2,3})+/.exec(value)?.[0];
  if (!figure) return null;
  for (const [i, page] of pages.entries()) {
    const lines = page.split("\n");
    const at = lines.findIndex(line => line.includes(figure));
    if (at >= 0) return { page: i + 1, quote: lines.slice(Math.max(0, at - 1), at + 1).join(" ").trim().slice(-400) };
  }
  return null;
}

export function findPassage(pages: string[], quote: string) {
  const parts = quote.split(/\.{3,}|…/).map(squash).filter(p => p.length >= 4);
  if (!parts.length || parts.join("").length < 10) return 0;
  return 1 + pages.findIndex(page => {
    const text = squash(page);
    let from = 0;
    return parts.every(part => {
      const at = text.indexOf(part, from);
      from = at + part.length;
      return at >= 0;
    });
  });
}

const figures = (s: string) => s.normalize("NFKC").replace(/(\d),(?=\d)/g, "$1").match(/\d+(?:\.\d+)?/g) ?? [];
const plain = (n: string) => String(Number(n));

/** Figures in `value` that the passage (and its document heading) never prints. */
export function missingFigures(value: string, evidence: string) {
  const printed = new Set(figures(evidence).map(plain));
  return figures(value).map(plain).filter(n => !printed.has(n));
}

/** Drop the sentences of an explanation that state a figure no verified claim holds. */
export function supportedSentences(text: string, evidence: string) {
  let removed = 0;
  const kept = text.split("\n").map(line => line.split(/(?<=[.!?])\s+(?=\p{Lu})/u).filter(sentence => {
    const ok = !missingFigures(sentence.replace(/\bS\d+\b|\[\d+\]|^\s*\d+[.)]\s/g, ""), evidence).length;
    if (!ok) removed++;
    return ok;
  }).join(" ")).filter(line => line.trim());
  return { text: kept.join("\n"), removed };
}
