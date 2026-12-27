import type { PreviewLines } from "./tools";

/** The model proposes the operation. Its provenance, never its phrasing, changes the review. */
export function reviewPreview(preview: PreviewLines, sources: Set<string>, tainted?: boolean) {
  if (!sources.size && !tainted) return;
  const origin = [...sources].join(" and ") || "saved records";
  preview.warnings = [...(preview.warnings ?? []), "This request used " + origin + ". Check every detail before confirming this change."];
}
