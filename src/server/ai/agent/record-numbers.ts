import type { WorkResult, CellType } from "./work";

export type Table = Pick<WorkResult, "columns" | "rows"> & Partial<Pick<WorkResult, "source">>;
type Field = { key: string; type: CellType; n: number };
const money = /rupee|due|balance|paid|payment|cash|collection|fee|price|amount/i;
const person = /^(?:student|teacher|parent|person|name|staff|learner)$/i;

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

function weeklyMinutes(rows: Table["rows"]) {
  let total = 0, classes = 0;
  const durations: number[] = [];
  const minutes = (hour: string, minute: string, half: string) => (+hour % 12 + (half === "pm" ? 12 : 0)) * 60 + Number(minute ?? 0);
  for (const row of rows) {
    const slot = /^(\d+)(?::(\d+))? ?(am|pm)?\s*–\s*(\d+)(?::(\d+))? (am|pm)$/.exec(String(row.time));
    if (!slot) return [];
    const [, h, m, a, end, mm, b] = slot;
    const duration = minutes(end, mm, b) - minutes(h, m, a ?? b);
    const count = Object.entries(row).filter(([k, v]) => k !== "time" && v && v !== "–").length;
    classes += count;
    total += duration * count;
    durations.push(duration);
  }
  return [classes, ...durations, total];
}

export function recordNumbers(tables: Table[], sentence: string, type: CellType) {
  const rate = type === "percent";
  const lower = sentence.toLowerCase();
  const count = type === "number" && /\d[\d,]*\s+(?:(?!(?:from|of|and|for|by|to|with)\b)[a-z-]+\s+)?(?:students?|learners?|people|children|teachers?|staff)\b/i.test(sentence);
  const total = /\b(?:total|altogether|combined|overall|in all)\b/i.test(sentence);
  const owed = type === "rupees" && /\b(?:owes?|dues?|outstanding|overdue|balance)\b/i.test(sentence);
  const named: number[] = [], overall: number[] = [], any: number[] = [];
  let hasName = false;
  for (const { columns, rows, source } of tables) {
    if (type === "number" && source?.tool === "person_report" && source.args.table === "Weekly timetable")
      overall.push(...weeklyMinutes(rows));
    // Individual score tables are newest first. Compare named tests, or the
    // latest pair when the report describes the trend without repeating titles.
    if (source?.tool === "person_report" && type !== "rupees" && columns.some(c => c.key === "score")) {
      const scores = rows.filter(r => typeof r.score === "number" && typeof r.maximum === "number" && r.maximum > 0);
      const cited = scores.filter(r => r.test && lower.includes(String(r.test).toLowerCase()));
      const pair = cited.length ? cited : scores.slice(0, 2);
      const mark = (r: WorkResult["rows"][number]) => rate ? 100 * Number(r.score) / Number(r.maximum) : Number(r.score);
      if (rate) overall.push(...(cited.length ? cited : scores).map(mark));
      if (pair.length === 2) overall.push(Math.abs(mark(pair[0]) - mark(pair[1])));
    }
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
    // The sentence may name one person or a group of rows, such as a batch, "cash" or "active".
    const mentioned = labels.flatMap(c => {
      const groups = new Map<string, WorkResult["rows"]>();
      for (const r of rows) {
        const label = String(r[c.key] ?? "").toLowerCase().trim();
        if (label.length > 2 && lower.includes(label)) groups.set(label, [...groups.get(label) ?? [], r]);
      }
      return [...groups.values()].map(group => ({ person: person.test(c.key), group }));
    });
    if (count) {
      for (const { group } of mentioned) {
        overall.push(group.length);
        if (columns.some(c => c.key === "student")) overall.push(new Set(group.map(r => r.student_id ?? r.student)).size);
      }
      const identity = columns.find(c => c.key === "student_id") ?? columns.find(c => c.key === "student");
      const distinct = identity && new Set(rows.map(r => r[identity.key]).filter(Boolean)).size;
      if (distinct) overall.push(distinct);
      overall.push(rows.length);
      // A row can hold a head count itself: each batch, a named group of them, or all together.
      for (const c of counts) {
        const add = (group: WorkResult["rows"]) => group.reduce((n, r) => n + (typeof r[c.key] === "number" ? Number(r[c.key]) : 0), 0);
        for (const r of rows) if (typeof r[c.key] === "number") overall.push(Number(r[c.key]));
        overall.push(add(rows), ...mentioned.map(m => add(m.group)));
      }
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
    // "Neel Singh paid in cash" is about Neel, not about everyone who paid in cash.
    const people = mentioned.filter(m => m.person);
    const about = people.length ? people : mentioned;
    const matched = new Set(about.flatMap(m => m.group));
    for (const { group } of about) {
      if (type === "number") named.push(group.length);
      if (group.length < 2 || rate) continue;
      for (const c of numeric) if (c.type === type)
        named.push(group.reduce((n, r) => n + (typeof r[c.key] === "number" ? Math.round(Number(r[c.key]) * 100) : 0), 0) / 100);
    }
    for (const r of rows) {
      const match = matched.has(r);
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
