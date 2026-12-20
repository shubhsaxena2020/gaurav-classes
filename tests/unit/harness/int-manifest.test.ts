import { describe, expect, it } from "vitest";
import { manifestTools } from "@/server/harness/tools/tools.generated";
import { createRegistry, validateTool } from "@/server/harness/core/registry";
import { tools as deferredReportTools } from "@/server/harness/analysis/report-tools.deferred";

// Integration seam: the generated manifest holds exactly the Release 1 tools and they register together.
// WP-05 report delivery is NOT part of Release 1: the report tools stay out of the manifest (and authorizeReportDelivery stays unwired).
describe("generated tool manifest (Release 1)", () => {
  it("contains the h03 artifact tool and the h05 metric tools, each passing validation", () => {
    const names = manifestTools.map((t) => t.name);
    expect(names.some((n) => n.startsWith("artifact_"))).toBe(true);
    expect(names.some((n) => n.startsWith("metric_"))).toBe(true);
    for (const t of manifestTools) expect(validateTool(t), t.name).toEqual([]);
  });
  it("does not expose the deferred WP-05 report tools", () => {
    const names = manifestTools.map((t) => t.name);
    expect(names).not.toContain("metric_report_collection");
    expect(names).not.toContain("metric_report_attendance");
    expect(deferredReportTools.map((t) => t.name).sort()).toEqual(["metric_report_attendance", "metric_report_collection"]);
  });
  it("registers together without duplicate names", () => {
    expect(createRegistry(manifestTools).all().length).toBe(manifestTools.length);
  });
});
