import { UserError } from "@/lib/errors";

// Just enough spreadsheet arithmetic to check a table the model composed and to show its results in every format.
// References are the table's own: row 1 is the column headings, so the first data row is 2.
type Cells = (string | number)[][];
const functions: Record<string, (v: number[]) => number> = {
  SUM: v => v.reduce((a, b) => a + b, 0), AVERAGE: v => v.reduce((a, b) => a + b, 0) / (v.length || 1),
  MIN: v => Math.min(...v), MAX: v => Math.max(...v), COUNT: v => v.length,
  ROUND: ([n, d = 0]) => Math.round(n * 10 ** d) / 10 ** d, ROUNDUP: ([n, d = 0]) => Math.ceil(n * 10 ** d - 1e-9) / 10 ** d,
  ROUNDDOWN: ([n, d = 0]) => Math.floor(n * 10 ** d + 1e-9) / 10 ** d,
};
const address = (row: number, column: number) => String.fromCharCode(65 + column) + (row + 2);

/** The same cells with each formula replaced by its result. */
export function evaluate(cells: Cells): Cells {
  const done = new Map<string, number>(), open = new Set<string>();
  const cell = (ref: string) => {
    const [, letter, row] = /^\$?([A-Z])\$?(\d+)$/.exec(ref) ?? [];
    const r = Number(row) - 2, c = letter?.charCodeAt(0) - 65;
    const value = cells[r]?.[c];
    if (value === undefined) throw new UserError("A formula points at " + ref + ", which is outside the table. Row 1 is the headings.");
    return { r, c, value };
  };
  function number(ref: string): number {
    const { r, c, value } = cell(ref);
    if (typeof value === "number") return value;
    if (!value.startsWith("=")) {
      if (!value.trim()) return 0;
      // A date counts as the spreadsheet's day number, so two dates can be subtracted.
      if (/^\d{4}-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value))) return Date.parse(value) / 864e5 + 25569;
      throw new UserError("A formula uses " + ref + " as a number, but it holds “" + value + "”.");
    }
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
  function formula(source: string, at: string): number {
    const bad = () => new UserError("Use + - * / %, brackets and " + Object.keys(functions).join(", ") + " in the formula in " + at + ".");
    const tokens = source.toUpperCase().match(/\$?[A-Z]\$?\d+|[A-Z]+|\d+(?:\.\d+)?|\S/g) ?? [];
    let i = 0;
    const eat = (t: string) => tokens[i] === t && ++i > 0;
    const sum = (): number => { let v = product(); for (;;) if (eat("+")) v += product(); else if (eat("-")) v -= product(); else return v; };
    const product = (): number => { let v = unary(); for (;;) if (eat("*")) v *= unary(); else if (eat("/")) v /= unary(); else return v; };
    const unary = (): number => eat("-") ? -unary() : eat("+") ? unary() : percent();
    const percent = (): number => { let v = primary(); while (eat("%")) v /= 100; return v; };
    function primary(): number {
      const t = tokens[i++];
      if (t === undefined) throw bad();
      if (t === "(") { const v = sum(); if (!eat(")")) throw bad(); return v; }
      if (/^\d/.test(t)) return Number(t);
      if (/\d/.test(t)) return number(t);
      const call = functions[t];
      if (!call || !eat("(")) throw bad();
      const values: number[] = [];
      do {
        if (tokens[i + 1] === ":") {
          const from = cell(tokens[i]), to = cell(tokens[i + 2] ?? "");
          i += 3;
          // A range skips headings and notes, as a spreadsheet does.
          for (let r = from.r; r <= to.r; r++) for (let c = from.c; c <= to.c; c++) {
            const v = cells[r][c];
            if (typeof v === "number" || v?.startsWith("=")) values.push(number(address(r, c)));
          }
        } else values.push(sum());
      } while (eat(","));
      if (!eat(")")) throw bad();
      return call(values);
    }
    const value = sum();
    if (i !== tokens.length) throw bad();
    if (!Number.isFinite(value)) throw new UserError("The formula in " + at + " divides by zero.");
    return value;
  }
  return cells.map((row, r) => row.map((v, c) => typeof v === "string" && v.startsWith("=") ? Math.round(number(address(r, c)) * 100) / 100 : v));
}

/** Moves a table's own references to where the table sits on the sheet. */
export const shiftRows = (source: string, by: number) => source.slice(1).replace(/(\$?[A-Za-z]\$?)(\d+)/g, (_, column, row) => column.toUpperCase() + (Number(row) + by));
