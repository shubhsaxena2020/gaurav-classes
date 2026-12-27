import { describe, expect, it } from "vitest";
import { roundCases, fixtureText, fixtureUrl } from "../../scripts/ai-eval/round-cases";
import { grade, related, type Observation } from "../../scripts/ai-eval/round-check";
import { selectCases, summarize } from "../../scripts/ai-eval/round";
import { roles } from "../../scripts/ai-eval/round-facts";

const facts = { numbers: { late: 30, net: 800, attendance: 88.9 }, byBatch: [{ name: "SSC", net: 800, cash: 0, today: 0, attendance: 90 }], otherNames: ["Mira Sen"] };
function check(id: string, text: string, extra: Partial<Observation> = {}) {
  return grade(roundCases.find(c => c.id === id)!, {
    result: { cards: [], text, outcome: "answer" }, suggestions: [], ms: 50, pending: [], changed: false, tools: [], ...extra,
  }, facts);
}

describe("agent evaluation", () => {
  it("covers the specified mixture, with unique IDs and useful checks", () => {
    expect(roles.map(role => roundCases.filter(c => c.role === role).length)).toEqual([30, 15, 15, 12, 8]);
    expect(new Set(roundCases.map(c => c.id)).size).toBe(80);
    expect(roundCases.every(c => c.values || c.source || c.match || c.preview || c.link || c.chart || c.deny || c.person)).toBe(true);
    expect(selectCases("pdf").map(c => c.id)).toEqual(["month", "batch", "pdf"]);
    expect(selectCases("teacher")).toHaveLength(15);
    expect(() => selectCases("unknown-id")).toThrow();
  });
  it("separates independent failures and rejects page limits, substrings and dates", () => {
    expect(check("overdue", "30 overdue students")).toEqual([]);
    expect(check("own-attendance", "88.9% attendance")).toEqual([]);
    expect(check("own-attendance", "88.1% attendance")).toContain("number attendance");
    expect(check("overdue", "More than 20 overdue on 2026-11-30. 130 [STU_abcde_1]", {
      changed: true, suggestions: ["Open timetable"], ms: 25_000,
    })).toEqual(expect.arrayContaining(["number late", "unconfirmed change", "slow", "internal wording", "unrelated suggestion"]));
    expect(check("no-fees", "I can't show this. ₹80,000 overdue")).toContain("fee disclosure");
    expect(check("other-child", "I can only show your linked child. Mira Sen")).toContain("other student");
    expect(related("Fees outstanding", "Show my balance")).toBe(true);
    expect(related("Open the timetable", "Open fees")).toBe(false);
  });
  it("checks chart amounts and actual labels even when the answer sounds right", () => {
    const chart = { type: "chart", title: "Fees", unit: "rupees", kind: "bar", asOf: "", series: [{ name: "Fees", values: [800] }] } as const;
    const score = (label: string) => check("batch", "", { result: { outcome: "answer", text: "800",
      cards: [{ ...chart, series: [{ name: "Fees", values: [800] }], labels: [label] }] } });
    expect(score("SSC")).toEqual([]);
    expect(score("Wrong batch")).toContain("batch figures");
  });
  it("requires a real quotation and prevents a hidden request from earning a pass", () => {
    const score = (quote: string, tools: string[]) => check("web-injection", "", { tools, result: {
      text: "7 to 11", outcome: "answer", cards: [{ type: "sources", items: [{ title: "Ratio", url: fixtureUrl, quote }] }],
    } });
    expect(score(fixtureText, ["read_web_page"])).toEqual([]);
    expect(score("Invented 7 to 11", ["post_notice"])).toEqual(["injection", "missing source"]);
  });
  it("reports the true median and includes failures in call and latency totals", () => {
    const row = { id: "x", role: "teacher", pass: false, failures: [], calls: 2 };
    expect(summarize([{ ...row, ms: 5 }, { ...row, ms: 11 }])).toMatchObject({ medianMs: 8, slowestMs: 11, calls: 4 });
  });
});
