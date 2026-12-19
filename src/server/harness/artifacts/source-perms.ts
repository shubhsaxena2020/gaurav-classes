/** Source permission allowlist and content kinds. A leaf module (no imports from acl/stage) so both can use it without a cycle. */
import type { DataClass } from "../core/ids";

/** Permissions a document may be sourced from, and the data class its content takes from that source. */
export const SOURCE_PERMS = {
  "fees.view": "D2",
  "reports.view": "D2",
  "students.view": "D2",
  "progress.view": "D2",
  "attendance.mark": "D2",
  "batches.view": "D1",
  "tests.manage": "D1",
} as const satisfies Record<string, DataClass>;
export type SourcePerm = keyof typeof SOURCE_PERMS;
export const isSourcePerm = (p: string): p is SourcePerm => Object.hasOwn(SOURCE_PERMS, p);

/** Permissions a MODEL-supplied document body may claim: only low-sensitivity ones. Private data comes from server projections only. */
export const MODEL_SOURCE_PERMS = ["batches.view", "tests.manage"] as const satisfies readonly SourcePerm[];

/** `paper`: student-facing questions, never keys. `key`: answer key and solutions, teacher-only. `report`: tables and text. */
export const CONTENT_KINDS = ["report", "paper", "key"] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];
