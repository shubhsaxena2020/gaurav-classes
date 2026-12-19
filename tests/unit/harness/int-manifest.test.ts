import { describe, expect, it } from "vitest";
import { manifestTools } from "@/server/harness/tools/tools.generated";
import { createRegistry, validateTool } from "@/server/harness/core/registry";

// Integration seam: the generated manifest must hold every Wave 1 tool and all must register together.
describe("generated tool manifest", () => {
  it("contains the h03 artifact tool and the h05 metric tools (4+ expected), each passing validation", () => {
    const names = manifestTools.map((t) => t.name);
    expect(names).toContain("metric_report_collection");
    expect(names).toContain("metric_report_attendance");
    expect(names.some((n) => n.startsWith("artifact_"))).toBe(true);
    for (const t of manifestTools) expect(validateTool(t), t.name).toEqual([]);
  });
  it("registers together without duplicate names", () => {
    expect(createRegistry(manifestTools).all().length).toBe(manifestTools.length);
  });
});
