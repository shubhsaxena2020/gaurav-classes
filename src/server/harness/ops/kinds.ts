/**
 * WP-08 school-operations documents (reduced): single-student reissue of a fee receipt, a report card and a certificate. Pure constants.
 * One document is made for ONE student at a time; there is no batch mode and no zip.
 * The source permission is the one the matching screen already needs, so a document is never easier to get than the screen it copies.
 */
export const OPS_KINDS = ["receipt", "report_card", "certificate"] as const;
export type OpsKind = (typeof OPS_KINDS)[number];

export const OPS_PERM: Record<OpsKind, string> = {
  /** Same as /receipts: admins only. */
  receipt: "fees.view",
  /** Same as /progress: admins, and a teacher for a student of their own batches (checked per student). */
  report_card: "progress.view",
  /** Same as the approved-certificate page: admins only. */
  certificate: "students.view",
};

/** Code-owned labels. The model only ever sees these, never a name from the document. */
export const OPS_LABEL: Record<OpsKind, string> = { receipt: "Fee receipt copy", report_card: "Report card", certificate: "Certificate copy" };

export const isOpsKind = (k: unknown): k is OpsKind => typeof k === "string" && (OPS_KINDS as readonly string[]).includes(k);
export const OPS_SOURCE_KIND = "ops" as const;
