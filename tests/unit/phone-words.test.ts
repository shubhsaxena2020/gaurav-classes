import { describe, expect, it } from "vitest";
import { shortAge } from "@/components/dashboards/analytics-charts";
import { ratingWords } from "@/lib/format";

describe("words that have to fit and make sense on a phone", () => {
  it("shortens the dues ageing labels", () => {
    expect(["Not yet due", "1-30 days", "Over 90 days"].map(shortAge)).toEqual(["Not due", "1-30 d", "90+ d"]);
  });
  it("says class ratings in words, best first, and leaves out the empty ones", () => {
    expect(ratingWords([0, 1, 0, 3, 5])).toBe("5 rated 5 · 3 rated 4 · 1 rated 2");
  });
});
