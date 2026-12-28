export const datePattern = /\b(?:20\d\d[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]20\d\d|\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*,?\s+20\d\d|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?,?\s+20\d\d)\b/i;
export function day(text: string) {
  const raw = text.replace(/T\d\d:.*/, "").match(datePattern)?.[0];
  if (!raw) return null;
  const month = raw.match(/[a-z]{3}/i)?.[0].toLowerCase();
  const numbers = raw.match(/\d+/g)!.map(Number);
  const [y,m,d] = month ? [numbers[1], "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(month) + 1, numbers[0]]
    : numbers[0] > 31 ? numbers : numbers.reverse();
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCDate() === d && date.getUTCMonth() === m - 1 ? date.toISOString().slice(0,10) : null;
}
