import { UserError } from "@/lib/errors";

// Just enough spreadsheet arithmetic to check a table the model composed and to show its results in every format.
// References are the table's own: row 1 is the column headings, so the first data row is 2.
type Cells = (string | number)[][];
type Value = number | string | boolean;
const functions: Record<string, (v: number[]) => number> = {
  SUM: v => v.reduce((a, b) => a + b, 0), AVERAGE: v => v.reduce((a, b) => a + b, 0) / (v.length || 1),
  MIN: v => Math.min(...v), MAX: v => Math.max(...v), COUNT: v => v.length,
  ROUND: ([n, d = 0]) => Math.sign(n) * Math.round(Math.abs(n) * 10 ** d + 1e-9) / 10 ** d, ROUNDUP: ([n, d = 0]) => Math.ceil(n * 10 ** d - 1e-9) / 10 ** d,
  ROUNDDOWN: ([n, d = 0]) => Math.floor(n * 10 ** d + 1e-9) / 10 ** d,
};
const named = [...Object.keys(functions), "IF", "COUNTIF", "SUMIF", "RANK"];
const address = (row: number, column: number) => String.fromCharCode(65 + column) + (row + 2);
// Quoted text is one token and keeps its capitals.
const token = /"(?:[^"]|"")*"|\$?[A-Za-z]\$?\d+|[A-Za-z]+|\d+(?:\.\d+)?|<>|<=|>=|\S/g;
const order = (a: Value, b: Value) => typeof a === "string" && typeof b === "string" ? a.toUpperCase().localeCompare(b.toUpperCase()) : Number(a) - Number(b);
const compare: Record<string, (a: Value, b: Value) => boolean> = {
  "=": (a, b) => typeof a === typeof b && order(a, b) === 0, "<>": (a, b) => !compare["="](a, b),
  "<": (a, b) => order(a, b) < 0, ">": (a, b) => order(a, b) > 0, "<=": (a, b) => order(a, b) <= 0, ">=": (a, b) => order(a, b) >= 0,
};
/** A COUNTIF or SUMIF condition: 20, "Pass", ">=20" or "<>0". */
function matches(criterion: Value) {
  const [, op = "=", rest] = /^(<>|<=|>=|=|<|>)?([\s\S]*)$/.exec(String(criterion))!;
  const want: Value = rest.trim() && Number.isFinite(Number(rest)) ? Number(rest) : rest;
  return (v: Value) => typeof v !== typeof want ? op === "<>" : compare[op](v, want);
}

/** The same cells with each formula replaced by its result. */
export function evaluate(cells: Cells): Cells {
  const done = new Map<string, Value>(), open = new Set<string>();
  const cell = (ref: string) => {
    const [, letter, row] = /^\$?([A-Z])\$?(\d+)$/.exec(ref) ?? [];
    const r = Number(row) - 2, c = letter?.charCodeAt(0) - 65;
    if (cells[r]?.[c] === undefined) throw new UserError("A formula points at " + ref + ", which is outside the table. Row 1 is the headings.");
    return { r, c };
  };
  function read(r: number, c: number): Value {
    const value = cells[r][c];
    if (typeof value === "number") return value;
    // A date counts as the spreadsheet's day number, so two dates can be subtracted.
    if (/^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value))) return Date.parse(value) / 864e5 + 25569;
    if (!value.startsWith("=")) return value.trim() ? value : "";
    const key = address(r, c);
    const known = done.get(key);
    if (known !== undefined) return known;
    if (open.has(key)) throw new UserError("The formula in " + key + " refers back to itself.");
    open.add(key);
    const result = formula(value.slice(1), key);
    open.delete(key);
    done.set(key, result);
    return result;
  }
  function formula(source: string, at: string): Value {
    const bad = () => new UserError("Use + - * / %, brackets, comparisons, \"text\" and " + named.join(", ") + " in the formula in " + at + ".");
    const tokens = (source.match(token) ?? []).map(t => t.startsWith("\"") ? t : t.toUpperCase());
    let i = 0;
    const eat = (t: string) => tokens[i] === t && ++i > 0;
    const close = () => { if (!eat(")")) throw bad(); };
    const number = (v: Value, ref?: string) => {
      if (typeof v !== "string") return Number(v);
      if (!v) return 0;
      throw new UserError("A formula uses " + (ref ?? "the text in " + at) + " as a number, but it holds “" + v + "”.");
    };
    const test = (): Value => { const v = sum(); const op = compare[tokens[i]]; if (!op) return v; i++; return op(v, sum()); };
    const sum = (): Value => { let v = product(); for (;;) if (eat("+")) v = number(v) + number(product()); else if (eat("-")) v = number(v) - number(product()); else return v; };
    const product = (): Value => { let v = unary(); for (;;) if (eat("*")) v = number(v) * number(unary()); else if (eat("/")) v = number(v) / number(unary()); else return v; };
    const unary = (): Value => eat("-") ? -number(unary()) : eat("+") ? number(unary()) : percent();
    const percent = (): Value => { let v = primary(); while (eat("%")) v = number(v) / 100; return v; };
    /** A range such as B2:B13, as the values in it. */
    const range = () => {
      const from = cell(tokens[i] ?? ""), to = cell(tokens[i + 2] ?? "");
      if (tokens[i + 1] !== ":") throw bad();
      i += 3;
      const values: Value[] = [];
      for (let r = from.r; r <= to.r; r++) for (let c = from.c; c <= to.c; c++) values.push(read(r, c));
      return values;
    };
    const comma = () => { if (!eat(",")) throw bad(); };
    function call(name: string): Value {
      if (name === "IF") {
        const yes = !!number(test()); comma();
        const then = test(), other = eat(",") ? test() : false;
        close();
        return yes ? then : other;
      }
      if (name === "COUNTIF" || name === "SUMIF") {
        const looked = range(); comma();
        const wanted = matches(test());
        const added = name === "SUMIF" && eat(",") ? range() : looked;
        close();
        const picked = added.filter((_, n) => wanted(looked[n]));
        return name === "COUNTIF" ? picked.length : functions.SUM(picked.filter(v => typeof v === "number") as number[]);
      }
      if (name === "RANK") {
        const value = number(test()); comma();
        const all = range().filter(v => typeof v === "number") as number[];
        const ascending = eat(",") ? !!number(test()) : false;
        close();
        return all.filter(n => ascending ? n < value : n > value).length + 1;
      }
      const apply = functions[name];
      const values: number[] = [];
      do {
        // A range skips headings, notes and blanks, as a spreadsheet does.
        if (tokens[i + 1] === ":") values.push(...range().filter(v => typeof v === "number" && !Number.isNaN(v)) as number[]);
        else values.push(number(test()));
      } while (eat(","));
      close();
      return apply(values);
    }
    function primary(): Value {
      const t = tokens[i++];
      if (t === undefined) throw bad();
      if (t === "(") { const v = test(); close(); return v; }
      if (t.startsWith("\"")) return t.slice(1, -1).replaceAll("\"\"", "\"");
      if (/^\d/.test(t)) return Number(t);
      if (/\d/.test(t)) { const { r, c } = cell(t); return read(r, c); }
      if (!named.includes(t) || !eat("(")) throw bad();
      return call(t);
    }
    const value = test();
    if (i !== tokens.length) throw bad();
    if (typeof value === "number" && !Number.isFinite(value)) throw new UserError("The formula in " + at + " divides by zero.");
    return value;
  }
  return cells.map((row, r) => row.map((v, c) => {
    if (typeof v !== "string" || !v.startsWith("=")) return v;
    const result = read(r, c);
    return typeof result === "number" ? Math.round(result * 100) / 100 : typeof result === "boolean" ? String(result).toUpperCase() : result;
  }));
}

/** Moves a table's own references to where the table sits on the sheet. Quoted text is left alone. */
export const shiftRows = (source: string, by: number) => source.slice(1).replace(/("(?:[^"]|"")*")|(\$?[A-Za-z]\$?)(\d+)/g,
  (_, quoted, column, row) => quoted ?? column.toUpperCase() + (Number(row) + by));
