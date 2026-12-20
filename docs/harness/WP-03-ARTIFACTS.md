# WP-03 Artifacts: Release 1 scope (round 4)

Round 4 shrank WP-03 instead of adding guards. Three optional capabilities caused every open Codex blocker, so they are removed for Release 1.

## What Release 1 does

`artifact_create_document` turns an **existing test** into a **question paper** or **answer key**, as **PDF or CSV**. The model names a test id; the server reads the test's own rows and builds the document (`artifacts/source.ts`). Nothing the model writes is ever rendered.

- Staging (`stageTestDocument`) checks the author's current `tests.manage` and the test's batch, and records a digest of the projection (questions **and** the test's status and results-publication state).
- The only write path is `createArtifact` (store.ts). It renders the staged projection itself and takes no caller bytes; the insert function is module-private. Saving is one transaction under the budget lock: deadline check, fresh authority, the live projection digest, the gate, quotas, the row **with the bytes**, counters, and a last deadline check before commit. Any failure rolls everything back.
- Downloading (`readForDownload`) is one repeatable-read transaction. Expiry uses the DATABASE clock read inside the transaction and is re-checked in the statement that reads the bytes. It checks session row and version, authority, gate, row, decision, byte integrity and the audit insert all read one snapshot and commit together.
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
- Retained: **50 MiB** (was 200 MiB for an object store; the free database is about 500 MB and the files share it). Per actor: **25 MiB** (was 50). Monthly generated: 600 MiB (unchanged). **Owner decision needed:** confirm these against the database plan before deploy; the plan's A.2 "no binaries in Postgres" rule is deliberately overridden for Release 1 by the owner's instruction, with this small hard cap.

## Integration points left for WP-02 (deferred, not built here)

- **DB gate.** `HarnessEnabled` now takes the database handle. WP-02 injects `(db) => gateEngaged(db, true).then((e) => !e)` (its `for share` read); it then runs on the same transaction as the save and the release. Until then the default is the `HARNESS_ENABLED` environment flag.
- **Run-state fence.** Saving rolls back when the run's signal is aborted or its deadline has passed (checked under the lock and as the last statement before commit). A run-row status fence needs WP-02's tables; add it as one more statement in that transaction.
- **Purge registration.** WP-02 calls `purgeArtifacts(db)` from its retention job.

## Revocation boundary (accepted)

A release is linearised at its snapshot. A revocation committed before the request's first read is refused. One that commits after the snapshot began, from another connection, is ordered after this release: the file goes out once with its audit row, and the next request is denied. Expiry is the exception: it is re-read from the database clock at the byte read. Tested in `artifacts-pg.test.ts` (real concurrency) and `artifacts-r4.test.ts`.

## Follow-ups required before the route or tool is enabled in an integrated build (WP-02)

- **DB gate.** Pass the real env-plus-DB predicate to both the tool save and the route delivery, evaluated on their transactions (`HarnessEnabled` already receives the handle). Test an already-engaged gate, a gate flip during release, and safe handling of a serialization failure (the download wrapper already returns a no-store 503).
- **Run-row fence.** Verify the active run's actor, status, generation or lease and durable deadline inside the file-write transaction. Today only the local abort signal and deadline are checked (under the lock and as the last statement before commit).
- **Purge registration.** Register `purgeArtifacts` on the retention job and repeat bounded batches until caught up; verify expiry releases quota through the real scheduled handler.
- **Physical space.** Quota counts logical bytes; validate bytea/TOAST churn against the ERP baseline before rollout.

## Not part of Release 1

**WP-05 report delivery is not part of R1.** Reports have no persistence or download path in WP-03 (model-written and private reports were removed). Keep report delivery out of the enabled scope, or add a dedicated, server-authorised path with its own download test in a later package.

## Migration packet

`drizzle/harness/h03_artifacts.sql` is for a **fresh install only**: no harness table has ever been deployed, so there is no legacy upgrade path (it was deleted, with its fixture and tests). The packet is re-runnable on its own output and **raises** if either table exists in any other shape. Retained cap seeds at 50 MiB. Privileges: every policy is dropped, one RESTRICTIVE deny-all is added, PUBLIC and every other role are revoked with CASCADE (this removes delegated grants and column privileges), and the packet then **asserts** that no non-owner role has any table or column privilege and that the owner still has access. The real-Postgres test runs the packet as a dedicated owner role with Supabase-style default privileges for anon, authenticated and PUBLIC, and checks the owner reads and writes while those roles are denied. The app must connect as the table owner (the migration role).

## Tests

`tests/unit/harness/artifacts*.test.ts` run on PGlite. `artifacts-pg.test.ts` runs only when `H03_PG_URL` points at a throwaway database (bytea through postgres.js, snapshot isolation, lock contention, effective roles).
