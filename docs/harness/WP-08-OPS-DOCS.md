# WP-08 School-operations documents (reduced)

Scope per the v2 amendment: **single-student reissue** of fee receipts, report cards and certificates. No batch mode, no zip, no model-written text, English only, single centre.

## Tools (`src/server/harness/tools/doc-*.tool.ts`)

| Tool | Input (one id, strict) | Source permission | Who gets it |
| --- | --- | --- | --- |
| `doc_receipt_reissue` | `paymentId` | `fees.view` | Admins of the payment's branch (owner: all). Teachers never. |
| `doc_report_card` | `studentId` | `progress.view` + `staffStudent` | Admins of the branch; a teacher only for a student in one of their own batches. |
| `doc_certificate_reissue` | `requestId` of an APPROVED certificate request | `students.view` + admin of the request's branch | Admins only. |

Each returns an opaque artifact reference with a code-owned label and `original` ("Receipt NF-00012", "Certificate no. 1A2B3C4D", "Report card as of 20 Dec 2026"). The PDF is downloaded through the existing session-gated route `/api/harness/artifacts/<id>` (generic file name, no-store, audited).

## How it reuses WP-03

Documents are stored and delivered by the WP-03 artifact store (`createArtifact`, `readForDownload`, `deliverArtifact`). WP-08 added a second source kind, `ops`, next to `test`:

- `ops/projections.ts` builds the DocSpec from the screens' own server functions, read through the caller's `Scope`: `getReceipt` (issued-receipt snapshot), `getCertificate` (content frozen at approval), `studentProgress` (published results only). The model supplies one id and nothing else.
- `ops/stage.ts` builds the manifest (D2, ACL = the issuer alone, `requires: ["student:<id>"]`, `sourceKind: "ops"`); `brandStaged` in `artifacts/stage.ts` is the shared brand.
- `ops/decide.ts` is called from `decideDownload` for `ops` manifests, at save and at every download: the issuer must still hold the source permission and the record must still be inside their scope (unassigned teacher, other branch, inactive branch all deny with the usual 404).
- Changes to WP-03 files are small and additive (`acl.ts`, `stage.ts`, `store.ts`): wider manifest types, an `ops` branch in `decideDownload`, an `ops` marking line, `manifestOf` accepting `ops`. No migration: the `harness_artifacts` columns are plain text.

## Traceability of a reissue

- Printed on the document: "Original: ...", "Reissued on <date> by <staff name>", and the marking line "Reissued copy for authorised staff only".
- `audit_log` row `harness.ops.reissue` (user id and name, branch, time, entity = kind, entity id = source id) with details `{ kind, original, studentId, artifactId, runId, reissuedFrom }`: ids and a code-built label only, no names or amounts.
- Every download adds `harness.artifact.download` (existing).

## Not done / deferred

- No batch or zip mode (removed by the v2 amendment), no merit certificate, no timetable, lesson plan or notice templates, no remarks text (nothing model-written is rendered), no fee statement.
- No UI entry yet: the tools run inside a harness run (the harness is dormant behind `HARNESS_ENABLED`). A "Reissue as PDF" button on `/receipts/[id]` or a Workspace skill form is a follow-up for WP-09/10.
- A reissue is a point-in-time copy: its content is frozen at issue and only the right to it is rechecked on download.

## Tests

`tests/unit/harness/h08-ops-docs.test.ts` (PGlite, demo world): registration and strict single-id inputs, receipt figures equal `getReceipt` and paid + balance = total, audit trail, refusals identical to a missing record, role/branch scoping, idempotent retry, report card against `studentProgress` plus a hand-built published result, certificate wording and number, revocation (unassigned teacher, deactivated branch).
