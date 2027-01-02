const calendar = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Display dates in prose without rewriting links, file paths or structured date fields. */
export function displayDates(text: string) {
  return text.replace(/https?:\/\/\S+|\/[^\s)]+|\b\d{4}-\d{2}-\d{2}\b/g, token => {
    if (!/^\d/.test(token)) return token;
    const date = new Date(token);
    return Number.isFinite(+date) && date.toISOString().startsWith(token) ? calendar.format(date) : token;
  });
}

/** Result references (R1, R2) are for the tools. They are taken out of anything a person reads, unless the person wrote them. */
export function hideRefs(text: string, said = "") {
  return text.replace(/[ \t]*[([]\s*(?:(?:see|from|ref(?:erence)?|source|data)[: ]+)?R\d{1,3}(?:\s*(?:,|and|&|to|-)\s*R\d{1,3})*\s*[)\]]/gi,
    found => said.includes(found.trim()) ? found : "");
}
