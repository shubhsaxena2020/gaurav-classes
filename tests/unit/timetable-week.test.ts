import { describe, expect, it } from "vitest";
import { groupWeek, ordinal } from "@/lib/timetable-week";

const mon = "2026-12-21", tue = "2026-12-22", sun = "2026-12-27";
const at = (date: string, startMin: number, endMin: number) => ({ date, startMin, endMin });

describe("weekly lecture columns", () => {
  it("sorts overlapping lessons and stacks simultaneous batches without dropping either", () => {
    const a = at(mon, 555, 605), b = at(mon, 585, 645);
    const { periods } = groupWeek(mon, [b, a, { ...a }]);
    expect(periods.map(p => p.lessons)).toEqual([[a, a], [b]]);
  });
  it("preserves odd times, without chaining offsets or merging short consecutive classes", () => {
    const a = at(mon, 555, 605), b = at(tue, 562, 612), c = at(sun, 569, 619);
    expect(groupWeek(mon, [c, b, a]).periods.map(p => p.lessons)).toEqual([[a, b], [c]]);
    expect(groupWeek(mon, [at(mon, 540, 545), at(tue, 545, 550)]).periods).toHaveLength(2);
  });
  it("keeps distinct same-day times separate even if the second slot also occurs another day", () => {
    const a = at(mon, 555, 605), b = at(tue, 560, 610), c = at(mon, 560, 610);
    expect(groupWeek(mon, [a, b, c]).periods.map(p => p.lessons)).toEqual([[a], [b, c]]);
  });
  it("keeps Monday through Saturday for an empty week and adds Sunday only for a lesson", () => {
    expect(groupWeek(mon, []).periods).toEqual([]);
    expect(groupWeek(mon, []).days).toHaveLength(6);
    expect(groupWeek(mon, [at(sun, 555, 605)]).days[6]).toBe(sun);
    expect([1, 2, 3, 4, 11, 12, 13, 21].map(ordinal)).toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st"]);
  });
});
