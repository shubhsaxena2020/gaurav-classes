# WP-03 Artifacts: Release 1 scope (round 4)

Round 4 shrank WP-03 instead of adding guards. Three optional capabilities caused every open Codex blocker, so they are removed for Release 1.

## What Release 1 does

`artifact_create_document` turns an **existing test** into a **question paper** or **answer key**, as **PDF or CSV**. The model names a test id; the server reads the test's own rows and builds the document (`artifacts/source.ts`). Nothing the model writes is ever rendered.

- Staging (`stageTestDocument`) checks the author's current `tests.manage` and the test's batch, and records a digest of the projection (questions **and** the test's status and results-publication state).
- Saving (`saveArtifact`) is one transaction under the budget lock: deadline check, fresh authority, the live projection digest, the gate, quotas, the row **with the bytes**, counters, and a last deadline check before commit. Any failure rolls everything back.
- Downloading (`readForDownload`) is one repeatable-read transaction: session row and version, authority, gate, row, decision, byte integrity and the audit insert all read one snapshot and commit together.
- Purge is one transaction: expired rows become scrubbed tombstones and the bytes return to quota.
- Papers and keys decode stored values exactly as the print page does: answers are `{options:[i]}` or `{value,tolerance}`, marks are integer hundredths (400 = 4 marks). A question that cannot be decoded makes the whole projection fail (no half-readable document).
- The audience is the author only. `requires` is always exactly one `batch:<id>`.

## Removed for Release 1 (code deleted, not dormant)

| Removed | Why | Blockers it closes |
| --- | --- | --- |
| Model-written reports (`spec`, free `source`, `heldPrivate` labels, `MODEL_SOURCE_PERMS`, `SOURCE_PERMS`) and student or fee reports | A report pairs caller text with caller-declared rights; it could not be bound to its real source. Re-add only as a server projection per report type (own digest, own right derivation), in a later work package. | H3N-01 (reports), H3-06, H3N-02 |
| `extraAudience` (named co-readers) | Nobody asked; each reader needed its own rights recheck. | audience part of H3-01 |
| HTML output kind and renderer | Not requested; one fewer sandbox concern. | none open |
| Supabase Storage backend, memory bucket, `runtime.ts`, bucket identity and privacy verification, absence proof, purge leases, `reserved` and `purge_pending` states, two-pass settle window | Bytes are stored in `harness_artifacts.content` (bytea). A file exists if and only if its row committed, so there is no upload to reconcile. | H3N-06, H3N-04, H3N-05, H3-02, H3-04, H3-05, R3-02 |
| Pins (`pinDays`, `pinned_until`, pin quota) | Unused by the tool. | none open |
| Egress counter | Informational only; it forced a conflicting write into the release transaction. The released byte count is recorded in the audit row. | H3N-03 (isolation) |

## Limits (Postgres-resident)

- Per file: 3 MiB, enforced by `LIMITS.artifactBytes` and a database CHECK (`octet_length(content) = bytes`, 1..3 MiB for ready rows).
- Retained: **100 MiB** (was 200 MiB for an object store; the files now share the ERP database). Per actor: **25 MiB** (was 50). Monthly generated: 600 MiB (unchanged). **Owner decision needed:** confirm these against the database plan before deploy; the plan's A.2 "no binaries in Postgres" rule is deliberately overridden for Release 1 by the owner's instruction, with this small hard cap.

## Integration points left for WP-02 (deferred, not built here)

- **DB gate.** `HarnessEnabled` now takes the database handle. WP-02 injects `(db) => gateEngaged(db, true).then((e) => !e)` (its `for share` read); it then runs on the same transaction as the save and the release. Until then the default is the `HARNESS_ENABLED` environment flag.
- **Run-state fence.** Saving rolls back when the run's signal is aborted or its deadline has passed (checked under the lock and as the last statement before commit). A run-row status fence needs WP-02's tables; add it as one more statement in that transaction.
- **Purge registration.** WP-02 calls `purgeArtifacts(db)` from its retention job.

## Migration packet

`drizzle/harness/h03_artifacts.sql` is idempotent. It creates the Postgres-resident shape, and brings an earlier object-store draft to it: it **refuses** (raises) if any non-deleted row has no bytes, because those files cannot be carried over. Nothing from earlier rounds was deployed, so no such rows exist. Privileges: every policy is dropped, one RESTRICTIVE deny-all is added, PUBLIC and every other role are revoked with CASCADE (this removes delegated grants and column privileges), and the packet then **asserts** that no non-owner role has any table or column privilege and that the owner still has access.

## Tests

`tests/unit/harness/artifacts*.test.ts` run on PGlite. `artifacts-pg.test.ts` runs only when `H03_PG_URL` points at a throwaway database (bytea through postgres.js, snapshot isolation, lock contention, delegated grants with real roles).
