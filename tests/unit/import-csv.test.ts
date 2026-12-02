/** Phase G: reading real-world CSV files (Excel exports, BOM, quoted commas, Indian phones, DD/MM/YYYY dates). */
import { describe, expect, it } from "vitest";
import { decodeFile, parseCsv, parseDateCell, parsePhoneCell, parseTimeCell, parseWeekday, CsvError } from "@/lib/csv-parse";

describe("parseCsv", () => {
  it("reads a plain file with CRLF and numbers rows like a spreadsheet (header is row 1)", () => {
    const r = parseCsv("name,phone\r\nAsha,9876543210\r\nRavi,9123456780\r\n");
    expect(r.header).toEqual(["name", "phone"]);
    expect(r.rows.map((x) => [x.line, x.cells])).toEqual([
      [2, ["Asha", "9876543210"]],
      [3, ["Ravi", "9123456780"]],
    ]);
  });
  it("strips a UTF-8 BOM and ignores trailing blank lines but keeps row numbers across blank rows", () => {
    const r = parseCsv("﻿name,phone\n\nAsha,9876543210\n\n\n,\n  , \n");
    expect(r.header).toEqual(["name", "phone"]);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ line: 3, cells: ["Asha", "9876543210"] });
  });
  it("handles quoted commas, doubled quotes and newlines inside quotes", () => {
    const r = parseCsv('name,school\n"Rao, Asha","St. ""Mary"" High\nSchool"\nRavi,DAV\n');
    expect(r.rows[0].cells).toEqual(["Rao, Asha", 'St. "Mary" High\nSchool']);
    expect(r.rows[1]).toMatchObject({ line: 3, cells: ["Ravi", "DAV"] });
  });
  it("detects the semicolon and tab delimiters Excel uses in some regions", () => {
    expect(parseCsv("name;phone\nAsha;9876543210").rows[0].cells).toEqual(["Asha", "9876543210"]);
    expect(parseCsv("name\tphone\nAsha\t9876543210").rows[0].cells).toEqual(["Asha", "9876543210"]);
  });
  it("reads old Mac line endings and a last line without a newline", () => {
    expect(parseCsv("a,b\r1,2\r3,4").rows.map((r) => r.cells)).toEqual([["1", "2"], ["3", "4"]]);
  });
  it("keeps short and long rows as they are (the caller reports them)", () => {
    const r = parseCsv("a,b,c\n1\n1,2,3,4\n");
    expect(r.rows[0].cells).toEqual(["1"]);
    expect(r.rows[1].cells).toHaveLength(4);
  });
  it("names the row of an unclosed quote", () => {
    expect(() => parseCsv('a,b\n1,2\n3,"oops\n4,5\n')).toThrow(CsvError);
    expect(() => parseCsv('a,b\n1,2\n3,"oops\n4,5\n')).toThrow(/row 3/i);
  });
  it("rejects an empty file", () => {
    expect(() => parseCsv("")).toThrow(/empty/i);
    expect(() => parseCsv("﻿\n\n")).toThrow(/empty/i);
  });
});

describe("decodeFile", () => {
  it("reads UTF-8, falls back to Windows-1252 and reads UTF-16 with a BOM", () => {
    expect(decodeFile(new TextEncoder().encode("Zoë")).text).toBe("Zoë");
    const ansi = decodeFile(new Uint8Array([0x5a, 0x6f, 0xeb]));
    expect(ansi.text).toBe("Zoë");
    expect(ansi.note).toMatch(/Windows-1252/);
    const u16 = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x09, 0x00, 0x42, 0x00]);
    expect(decodeFile(u16).text).toBe("A\tB");
  });
});

describe("cells", () => {
  it("normalises Indian phone formats", () => {
    for (const raw of ["9876543210", "+91 98765 43210", "+91-9876543210", "09876543210", "98765 43210", "91 9876543210", "(+91) 98765-43210", "919876543210"]) expect(parsePhoneCell(raw)).toEqual({ ok: true, value: "9876543210" });
  });
  it("explains bad phones, including Excel's scientific notation", () => {
    expect(parsePhoneCell("12345")).toMatchObject({ ok: false });
    expect(parsePhoneCell("5876543210")).toMatchObject({ ok: false });
    const sci = parsePhoneCell("9.87654E+09");
    expect(sci.ok).toBe(false);
    expect(!sci.ok && sci.error).toMatch(/scientific|Text/i);
  });
  it("reads DD/MM/YYYY and ISO dates, rejects impossible and ambiguous ones", () => {
    expect(parseDateCell("05/01/2026")).toEqual({ ok: true, value: "2026-01-05" });
    expect(parseDateCell("5/1/2026")).toEqual({ ok: true, value: "2026-01-05" });
    expect(parseDateCell("05-01-2026")).toEqual({ ok: true, value: "2026-01-05" });
    expect(parseDateCell("05.01.2026")).toEqual({ ok: true, value: "2026-01-05" });
    expect(parseDateCell("2026-01-05")).toEqual({ ok: true, value: "2026-01-05" });
    expect(parseDateCell("")).toEqual({ ok: true, value: "" });
    expect(parseDateCell("31/02/2026").ok).toBe(false);
    expect(parseDateCell("13/13/2026").ok).toBe(false);
    expect(parseDateCell("05/01/26").ok).toBe(false);
    expect(parseDateCell("soon").ok).toBe(false);
  });
  it("reads times and weekdays", () => {
    expect(parseTimeCell("07:30")).toEqual({ ok: true, value: "07:30" });
    expect(parseTimeCell("7:30")).toEqual({ ok: true, value: "07:30" });
    expect(parseTimeCell("07:30:00")).toEqual({ ok: true, value: "07:30" });
    expect(parseTimeCell("7:30 PM")).toEqual({ ok: true, value: "19:30" });
    expect(parseTimeCell("12:00 AM")).toEqual({ ok: true, value: "00:00" });
    expect(parseTimeCell("12:15 pm")).toEqual({ ok: true, value: "12:15" });
    expect(parseTimeCell("25:00").ok).toBe(false);
    expect(parseWeekday("Mon")).toBe(1);
    expect(parseWeekday("sunday")).toBe(7);
    expect(parseWeekday("3")).toBe(3);
    expect(parseWeekday("8")).toBeNull();
    expect(parseWeekday("someday")).toBeNull();
  });
});
