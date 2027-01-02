import { writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import ExcelJS from "exceljs";
import { evaluate, shiftRows } from "@/server/ai/agent/documents/formula";
import { fileSpec, resolveSpec } from "@/server/ai/agent/documents/spec";
import { xlsx } from "@/server/ai/agent/documents/sheets";
import { WorkResults } from "@/server/ai/agent/work";

const pupils: [string, number][] = [["Asha", 38], ["Ravi", 17], ["Meena", 44], ["Irfan", 38], ["Pooja", 20], ["Sunil", 9]];
const columns = ["Name", "Marks", "Result", "Rank", "Marks, rounded share"];
const rows = pupils.map(([name, marks], i) => {
  const r = i + 2;
  return [name, marks, `=IF(B${r}>=20,"Pass","Fail")`, `=RANK(B${r},B$2:B$7)`, `=ROUND(B${r}/50*100,1)`];
});
const totals: string[][] = [["Passed", `=COUNTIF(C2:C7,"Pass")`], ["Marks of those who passed", `=SUMIF(C2:C7,"Pass",B2:B7)`], ["Average", "=ROUND(AVERAGE(B2:B7),2)"], ["Above 30", `=COUNTIF(B2:B7,">30")`]];

it("computes IF, RANK, COUNTIF, SUMIF, AVERAGE and ROUND", () => {
  const values = evaluate(rows);
  expect(values.map(r => r[2])).toEqual(["Pass", "Fail", "Pass", "Pass", "Pass", "Fail"]);
  expect(values.map(r => r[3])).toEqual([2, 5, 1, 2, 4, 6]);
  expect(values.map(r => r[4])).toEqual([76, 34, 88, 76, 40, 18]);
  const below = evaluate([...rows, ...totals.map(([label, f]) => [label, f, "", "", ""])]).slice(rows.length).map(r => r[1]);
  expect(below).toEqual([4, 140, 27.67, 3]);
  expect(shiftRows(`=IF(B2>=20,"A1 pass",B$7)`, 2)).toBe(`IF(B4>=20,"A1 pass",B$9)`);
});

it("refuses what it cannot compute", () => {
  expect(() => evaluate([["=VLOOKUP(A2,B2:B3,1)", 1]])).toThrow(/formula in A2/);
  expect(() => evaluate([["=A2+1"]])).toThrow(/refers back/);
  expect(() => evaluate([["ten", "=A2*2"]])).toThrow(/holds “ten”/);
});

const withTotals = [...rows, ...totals.map(([label, f]) => [label, f, "", "", ""])];

it("writes the formulas, their results and a chart into the workbook", async () => {
  const doc = await resolveSpec(fileSpec.parse({ format: "xlsx", title: "Class test", blocks: [{ type: "own_table", columns, rows: withTotals, chart: { kind: "bar", label: "Name", values: ["Marks"] } }] }),
    new WorkResults(), new Date("2027-01-02"), undefined as never);
  expect(doc.blocks.map(b => b.type)).toEqual(["table", "chart"]);
  expect((doc.blocks[1] as { rows: unknown[][] }).rows.map(r => r[0])).toEqual(pupils.map(p => p[0]));
  const { bytes } = await xlsx(doc);
  if (process.env.WORKBOOK_OUT) await writeFile(process.env.WORKBOOK_OUT, bytes);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  const cells: Record<string, unknown> = {};
  book.worksheets[0].eachRow(row => row.eachCell(cell => { if (cell.formula) cells[cell.formula] = cell.result; }));
  expect(Object.keys(cells).filter(f => f.startsWith("IF("))).toHaveLength(6);
  expect(Object.values(cells)).toContain("Fail");
  expect(Object.values(cells)).toEqual(expect.arrayContaining([4, 140, 27.67, 3]));
  expect(bytes.includes("xl/charts/chart")).toBe(true);
}, 60_000);
