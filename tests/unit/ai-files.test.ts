import { describe, expect, it } from "vitest";
import { Workbook } from "exceljs";
import { WorkResults } from "@/server/ai/agent/work";
import { fileSpec, resolveSpec, type Spec } from "@/server/ai/agent/documents/spec";
import { csv, xlsx } from "@/server/ai/agent/documents/sheets";

const names = ["प्रियंका शर्मा", "A very long student name ".repeat(6), " \u200B=1+1", "@SUM(1,1)"];
function records(n = 4) {
  const results = new WorkResults();
  results.add({ title: "Fee register", source: { tool: "query_data", args: { dataset: "fees" } }, basis: "December", asOf: "2026-12-28",
    columns: [{ key: "name", label: "Student", type: "text" }, { key: "fee", label: "Balance", type: "rupees" },
      { key: "date", label: "Due date", type: "date" }, { key: "rate", label: "Paid", type: "percent" }],
    rows: Array.from({ length: n }, (_, i) => ({ name: names[i] ?? "Student " + i, fee: i + 0.15, date: "2026-12-15", rate: 83.5 })) });
  return results;
}
const table = { type: "table", ref: "R1" } as const;
const resolve = (blocks: Spec["blocks"], n?: number) => resolveSpec({ format: "pdf", title: "Fee report", blocks }, records(n), new Date(), async () => { throw Error(); });

describe("assistant documents", () => {
  it("uses only registered rows, typed aggregates and selected columns", async () => {
    expect(fileSpec.safeParse({ title: "T", format: "pdf", blocks: [{ ...table, rows: [[999]] }] }).success).toBe(false);
    await expect(resolve([{ ...table, ref: "R3" }])).rejects.toThrow(/again/);
    await expect(resolve([{ ...table, columns: ["wrong"] }])).rejects.toThrow(/Available/);
    await expect(resolve([{ type: "chart", ref: "R1", label: "name", values: ["fee", "rate"], kind: "bar" }])).rejects.toThrow(/one unit/);
    const doc = await resolve([{ type: "stats", items: [{ label: "Due", ref: "R1", measure: "sum:fee" }] }, { ...table, columns: ["fee"] }]);
    expect(doc.blocks[0]).toMatchObject({ items: [{ value: 6.6, unit: "rupees" }] });
    expect(doc.blocks[1]).toMatchObject({ rows: [[0.15], [1.15], [2.15], [3.15]] });
  });
  it("keeps all 200 rows, native values and formulas, neutralises text in CSV and XLSX", async () => {
    const doc = await resolve([table, { ...table, caption: "Again" }], 200);
    expect(csv(doc).bytes.toString()).toContain("\"' \u200B=1+1\"");
    const book = new Workbook();
    await book.xlsx.load((await xlsx(doc)).bytes);
    expect(book.worksheets).toHaveLength(2);
    const sheet = book.worksheets[0];
    expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: 3 });
    expect(sheet.autoFilter).toBe("A3:D203");
    for (const [i, r] of records(200).all()[0].rows.entries()) {
      expect(sheet.getCell("A" + (4 + i)).value).toBe(r.name);
      expect(sheet.getCell("B" + (4 + i)).value).toBe(r.fee);
    }
    expect(sheet.getCell("B4").numFmt).toContain("₹");
    expect(sheet.getCell("C4").value).toEqual(new Date("2026-12-15"));
    expect(sheet.getCell("D4").value).toBe(0.835);
    expect(sheet.getCell("B204").formula).toBe("SUBTOTAL(109,B4:B203)");
    expect(sheet.getCell("B204").result).toBeCloseTo(19930);
  });
  it("shows empty data without a false total", async () => {
    const book = new Workbook();
    await book.xlsx.load((await xlsx(await resolve([table], 0))).bytes);
    expect(book.worksheets[0].getCell("A4").value).toBe("No matching records.");
    expect(book.worksheets[0].rowCount).toBe(4);
  });
});
