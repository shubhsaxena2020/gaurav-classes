import { expect, it } from "vitest";
import { reviewPreview } from "@/server/ai/agent/change-request";
import type { PreviewLines } from "@/server/ai/agent/tools";

it.each(["attachment class.pdf", "exam.example", "free text from requests"])("preserves all values and discloses %s", source => {
  const preview: PreviewLines = { title: "Notice", lines: [{ label: "Message", value: "Do not enter" }], warnings: ["All branches"] };
  reviewPreview(preview, new Set([source]));
  expect(preview.lines).toEqual([{ label: "Message", value: "Do not enter" }]);
  expect(preview.warnings).toEqual(["All branches", expect.stringContaining(source)]);
});

it("does not invent a source for a typed request", () => {
  const preview: PreviewLines = { title: "Review", lines: [] };
  reviewPreview(preview, new Set());
  expect(preview.warnings).toBeUndefined();
});
