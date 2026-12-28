const calendar = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Display dates in prose without rewriting links, file paths or structured date fields. */
export function displayDates(text: string) {
  return text.replace(/https?:\/\/\S+|\/[^\s)]+|\b\d{4}-\d{2}-\d{2}\b/g, token => {
    if (!/^\d/.test(token)) return token;
    const date = new Date(token);
    return Number.isFinite(+date) && date.toISOString().startsWith(token) ? calendar.format(date) : token;
  });
}
