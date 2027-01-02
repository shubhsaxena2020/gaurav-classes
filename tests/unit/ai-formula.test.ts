import { expect, it } from "vitest";
import { evaluate, shiftRows } from "@/server/ai/agent/documents/formula";

it("works out a composed table's formulas with row 1 as the headings", () => {
  expect(evaluate([["Food", 150, 200, "=B2*C2"], ["Stage", "", "", 12000], ["Total", "", "", "=SUM(D2:D3)"],
    ["With 10%", "", "", "=ROUND(D4*110%,0)"], ["Third", "", "", "=D4/3"]]).map(r => r[3])).toEqual([30000, 12000, 42000, 46200, 14000]);
  expect(shiftRows("=SUM($D$2:d3)*B2", 2)).toBe("SUM($D$4:D5)*B4");
});

it("refuses a formula that would not give a right result", () => {
  expect(() => evaluate([["=A2"]])).toThrow("itself");
  expect(() => evaluate([["=A9"]])).toThrow("outside");
  expect(() => evaluate([["x", "=A2+1"]])).toThrow("as a number");
  expect(() => evaluate([[1, "=A2/0"]])).toThrow("zero");
  expect(() => evaluate([[1, "=VLOOKUP(A2)"]])).toThrow("SUM");
});

it("counts days between two dates", () => {
  expect(evaluate([["2027-01-15", "2027-01-20", "=B2-A2+1"]])[0][2]).toBe(6);
});
