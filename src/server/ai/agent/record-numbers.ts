import type { WorkResult, CellType } from "./work";

export type Table = Pick<WorkResult, "columns" | "rows">;
type Field = { key: string; type: CellType; n: number };
const money = /rupee|due|balance|paid|payment|cash|collection|fee|price|amount/i;

// Stored result cards also occur in history and exports, without a WorkResult.
export function cardTables(evidence: string): Table[] {
  const tables: Table[] = [];
  for (const line of evidence.split("\n")) {
    if (!line.includes('"columns"') || !line.includes('"rows"')) continue;
    let cards;
    try { cards = JSON.parse(line); } catch { continue; }
    for (const card of [cards].flat()) {
      if (!Array.isArray(card?.columns) || !Array.isArray(card.rows) || !Array.isArray(card.rows[0])) continue;
      const keys: string[] = card.columns;
      if (keys.some(k => typeof k !== "string")) continue;
      const columns = keys.map((key, i) => {
        const sample = card.rows[0][i];
        const type: CellType = money.test(key) || /₹/.test(sample) ? "rupees" : /%/.test(sample) ? "percent"
          : typeof sample === "number" ? "number" : "text";
        return { key, label: key, type };
      });
      const rows = card.rows.filter(Array.isArray).map((r: unknown[]) => Object.fromEntries(columns.map(({ key, type }, i) =>
        [key, type === "text" ? String(r[i]) : Number(String(r[i]).replace(/[₹,%]/g, ""))])));
      tables.push({ rows, columns });
    }
  }
  return tables;
}

function derive(fields: Field[], type: CellType, rate: boolean) {
  const out: number[] = [];
  if (rate) {
    const field = (name: string) => fields.find(f => f.key.replace(/^sum_/, "") === name)?.n;
    const present = field("present"), absent = field("absent");
    if (present != null && absent != null) {
      const attended = present + (field("late") ?? 0);
      if (attended + absent) out.push(100 * attended / (attended + absent));
    }
    const held = field("classes") ?? field("held");
    if (held && absent != null) out.push(100 * (held - absent) / held);
  }
  for (const a of fields) {
    if (a.type === type) out.push(a.n);
    if (a.type === "percent" || !rate && type !== a.type) continue;
    for (const b of fields) {
      if (b === a || b.type !== a.type) continue;
      if (rate) {
        if (b.n) out.push(100 * a.n / b.n);
        if (a.n + b.n) out.push(100 * a.n / (a.n + b.n));
      } else out.push(a.n + b.n, a.n - b.n);
    }
  }
  return out;
}

export function recordNumbers(tables: Table[], sentence: string, type: CellType) {
  const rate = type === "percent";
  const lower = sentence.toLowerCase();
  const count = type === "number" && /\d[\d,]*\s+(?:students?|learners?|people|children|teachers?|staff)\b/i.test(sentence);
  const total = /\b(?:total|altogether|combined|overall|in all)\b/i.test(sentence);
  const owed = type === "rupees" && /\b(?:owes?|dues?|outstanding|overdue|balance)\b/i.test(sentence);
  const named: number[] = [], overall: number[] = [], any: number[] = [];
  let hasName = false;
  for (const { columns, rows } of tables) {
    const labels = columns.filter(c => c.type === "text" && !c.key.endsWith("_id"));
    const numeric = columns.filter(c => ["rupees","percent","number"].includes(c.type));
    const counts = numeric.filter(c => /count|student|learner|people|enrolled|participants/i.test(c.key));
    if (type === "number" && /\b(?:classes|batches)\b/i.test(sentence)) {
      for (const c of labels.filter(c => /^(?:class(?:es)?|batch(?:es)?)$/i.test(c.key))) {
        const names = rows.map(r => String(r[c.key] ?? "")).filter(Boolean);
        overall.push(new Set(names).size);
        for (const name of names) overall.push(name.split(/[,;\n·]/).filter(s => s.trim()).length);
      }
    }
    if (count) {
      const identity = columns.find(c => c.key === "student_id") ?? columns.find(c => c.key === "student");
      const distinct = identity && new Set(rows.map(r => r[identity.key]).filter(Boolean)).size;
      if (distinct) overall.push(distinct);
      overall.push(rows.length);
      for (const c of counts) for (const r of rows) if (typeof r[c.key] === "number") overall.push(Number(r[c.key]));
      continue;
    }
    const totals: Field[] = [];
    for (const c of numeric) {
      const values = rows.map(r => r[c.key]).filter((n): n is number => typeof n === "number" && Number.isFinite(n));
      if (!values.length) continue;
      const n = values.reduce((a, b) => a + b, 0);
      if (c.type !== "percent") totals.push({ key: c.key, type: c.type, n });
      if (c.type === type && !total) {
        overall.push(n / values.length);
        if (/\b(?:min|max|highest|lowest|largest|smallest)\b/i.test(sentence))
          overall.push(values.reduce((a,b) => Math.min(a,b)), values.reduce((a,b) => Math.max(a,b)));
      }
    }
    overall.push(...derive(totals, type, rate));
    for (const r of rows) {
      const match = labels.some(c => {
        const label = String(r[c.key] ?? "").toLowerCase().trim();
        return label.length > 2 && lower.includes(label);
      });
      const fields = numeric.flatMap(c => typeof r[c.key] === "number" ? [{ key: c.key, type: c.type, n: Number(r[c.key]) }] : []);
      if (match) {
        hasName = true;
        const due = fields.filter(f => f.type === "rupees" && /due|balance|pending|outstanding/i.test(f.key));
        named.push(...(owed && due.length ? due.map(f => f.n) : derive(fields, type, rate)));
      } else if (!total) {
        for (const field of fields) if (field.type === type) any.push(field.n);
      }
    }
  }
  return { strict: count || hasName || total && type === "rupees",
    values: hasName ? [...named, ...overall] : [...overall, ...any] };
}
