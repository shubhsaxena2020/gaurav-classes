import type { PreviewLines } from "./tools";

/** The model proposes the operation. Its provenance, never its phrasing, changes the review. */
export function reviewPreview(preview: PreviewLines, sources: Set<string>) {
  if (!sources.size) return;
  const origin = [...sources].join(" and ");
  preview.warnings = [...(preview.warnings ?? []), "This request used " + origin + ". Check every detail before confirming this change."];
}
