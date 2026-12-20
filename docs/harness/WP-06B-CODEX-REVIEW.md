# WP-06B security review

Reviewed `e72f3a9..761cdfa` on `h06b-security` using the checklist in `WP-06B-SECURITY.md`. Findings concern the controls wired by this diff. Unchanged callers and helpers were traced where they determine whether those controls work. This was a static review. `git diff --check e72f3a9..761cdfa` passed. Vitest and live PostgreSQL were outside this verification.

## Findings

### 1. High — Refresh reuses the capability that approved the old version

**Location** `src/server/ai/agent/pending.ts:159`, `src/server/ai/agent/pending.ts:171`, `src/components/assistant.tsx:66`, `src/actions/assistant.ts:42`

**Scenario.** A fee card for the old balance is open in two tabs. A colleague records a payment, leaving enough balance for the proposed fee. The first Confirm refreshes and re-seals the same row and ID. A second Confirm from the other tab can then record the payment against the updated balance even though that tab still displays the old preview. The second request can already be waiting on the row lock when the refresh commits. A lost refresh response followed by a retry has the same problem. Chat history also retains the original preview and ID, so reopening it can revive the old display. The test at `tests/unit/harness/h06b-security.test.ts:265` calls Confirm twice with the same ID and therefore demonstrates that the new version can be accepted without presenting a fresh approval credential. The new seal checks the current row against itself. The same-ID refresh predates WP-06B and remains a gap in its exact-version guarantee.

**Fix.** Require a preview revision token with Confirm and compare it to the current revision under the row lock. Rotate it on every refresh and have the client send the token associated with the preview it renders. A stale submission should only return the current card. Alternatively, retire the old ID and issue a new card atomically. Cover concurrent old-card confirms, lost responses and reopened history.

### 2. High — The seal can attest to a state the preview never represented

**Location** `src/server/ai/agent/loop.ts:212`, `src/server/ai/agent/pending.ts:70`, `src/server/ai/agent/pending.ts:169`, `src/server/ai/agent/bindings.ts:35`, `src/server/ai/agent/bindings.ts:52`

**Scenario.** `prepare` builds the preview before `createPending` reads its fingerprint. A second payment between those operations produces a fee card displaying the old balance with a seal for the new balance. Confirm sees a matching fingerprint and executes. Other targets can drift even after the seal is created. `mark_attendance` falls through to an empty binding, so a colleague can change the same student's status between preview and Confirm and the assistant still applies its patch over that status. `publish_test` fingerprints question IDs and the parent test timestamp, but editing a generated question changes its body or answer in place and leaves those fields intact (`src/server/ai/testgen/review.ts:103`). The subsequent Confirm can publish a different question revision. `add_student` with enrolment and `generate_test` also lack a binding for their batch and the mutable inputs they display or consume. These are gaps in the existing fingerprint that WP-06B now seals.

**Fix.** Build the displayed preview and its revision from the same consistent snapshot. Require an explicit binding strategy for each write and include the mutable state the approval depends on, such as the named attendance rows, reviewed question revisions, or batch and fee-plan settings. Use the same lock or versioning protocol as the corresponding domain writes. Add a regression test that changes state between preview construction and sealing, plus tests for attendance and in-place question edits.

### 3. Medium — Some existing paths deliver third-party text without taint

**Location** `src/server/ai/agent/guard.ts:44`, `src/server/ai/agent/guard.ts:95`, `src/server/ai/agent/loop.ts:131`, `src/server/ai/agent/loop.ts:212`, `src/server/ai/agent/tools.ts:97`

**Scenario.** `fee_dues` is classified clean, but its per-student response includes stored batch names and its branch response includes a stored branch name. If the staff member already typed the student's name, the quote check can leave the turn clean despite the batch label. The read can steer a later write in the same turn and that preview receives a `trusted` origin. Tool preparation failures can also return stored text, such as available batch names from `resolveBatch` (`src/server/ai/agent/resolve.ts:63`). Separately, `sendAssistantMessage` interpolates stored branch names into the system message (`src/actions/assistant.ts:33`, `src/server/ai/agent/loop.ts:52`) with no guard effect. Each path can influence a preview. Execution still requires the separate confirmation action.

**Fix.** Classify stored text at the point it enters the model context, including errors and clarification results from write preparation. Taint `fee_dues` conservatively until its structured numeric results are separated from mutable labels. Keep branch names out of system instructions and pass them through a labelled, guarded data path. Add cases whose stored text contains no roster names.

### 4. Medium — A new turn loses the provenance of a clarification or acknowledgement

**Location** `src/server/ai/agent/loop.ts:81`, `src/server/ai/agent/loop.ts:130`, `src/components/assistant.tsx:134`, `src/components/assistant.tsx:167`

**Scenario.** An answer produced after reading stored text can steer a staff member to send a short acknowledgement. The old assistant answer is omitted from model history, but the new turn starts clean and can prepare a write from a nonspecific reply. This is the known gap documented at `docs/harness/WP-06B-SECURITY.md:52`. There is also a concrete provenance loss through choice buttons. Selecting a record-derived clarification option submits its display label as ordinary user text. The next guard has no way to distinguish a stored label or model-suggested instruction from text the staff member actually authored. A selection can thus authorize preparation of an unrelated preview, which still needs Confirm.

**Fix.** Require a fresh write instruction or a typed, server-issued clarification response bound to the prior intent and allowed field. Submit an opaque choice ID and carry its lineage into the next turn. Add a two-turn test using a generic acknowledgement and a test using a record-derived choice. The existing clean follow-up test supplies a complete fee instruction.

### 5. Medium — The row lock does not make the authority decision current

**Location** `src/server/ai/agent/pending.ts:114`, `src/server/ai/agent/pending.ts:126`, `src/server/ai/agent/pending.ts:159`, `src/server/ai/agent/pending.ts:180`

**Scenario.** A fee Confirm checks permissions, the access revision and the branch switch, then waits for the card lock. An administrator revokes the fee permission or switches the branch assistant off before the lock is acquired. Under the lock the code checks row integrity and live object state, then launches the executor with the old tool and request scope. A domain check against that scope can still pass. Independently, nothing verifies the locked row is the same revision or tool checked on the pre-read. If a maintenance or repair path replaces it with a different internally valid revision, the locked row's payload is sent to the executor selected from the earlier row. Ordinary refresh does not change the executor, so that second mismatch is conditional on a writer that replaces candidate state.

**Fix.** Treat the pre-read as preliminary. Resolve the executor and target from the locked revision, and check a fresh authority snapshot, revision, and applicable branch switch at a commit boundary serialized with revocation. Ensure preparation also derives its stored auth revision from the scope actually used. Test a persisted demotion or switch-off while Confirm is waiting on the lock. Injecting a different scope into the existing unit test does not exercise that race.

### 6. Medium — Batch-targeted confirms can check a different branch's switch

**Location** `src/server/ai/agent/pending.ts:125`, `src/server/ai/agent/tools.ts:415`, `src/server/ai/testgen/tool.ts:38`, `src/server/ai/agent/call.ts:58`

**Scenario.** A multi-branch staff member prepares a notice for a batch in branch A. The owner turns the assistant off for A while branch B stays enabled. The persisted notice has a batch ID but an empty branch ID, so Confirm checks that some branch is enabled. `createAnnouncement` then resolves and writes to A. `generate_test` has the same assistant-switch gap because its payload also lacks a branch ID. Its later generator-specific check can pass when the separate `test_generator` switch is enabled in A. Both paths predate the origin seal. A valid origin does not fix their target resolution.

**Fix.** Derive the actual branch from the current target and check its assistant switch for all applicable writes. Carry and verify the previewed branch where a target has a branch. Keep the separately required test-generator switch check.

### 7. Medium — Provider call IDs become unsanitized stored metadata

**Location** `src/server/ai/agent/loop.ts:237`, `src/server/ai/agent/guard.ts:148`, `src/server/ai/agent/pending.ts:75`, `src/server/ai/agent/llm.ts:96`

**Scenario.** The provider response parser checks the function name and leaves the call ID unchecked. The boundary does not normalize call IDs (`src/server/ai/boundary.ts:128`, `src/server/ai/boundary.ts:144`). If a provider puts an echoed pseudonym or identifier in a call ID, the new origin stores its first 80 characters verbatim. Scrubbing a settled card leaves `origin` in place. A missing or non-string ID can also throw at `.slice` during seal construction. The existing no-reference test uses an ordinary synthetic ID and checks prompt logs with prompt capture disabled. With `AI_LOG_PROMPTS=1`, the existing logger retains outbound pseudonyms (`src/server/ai/agent/call.ts:114`, `src/server/ai/boundary.ts:213`). That is a separate pre-existing limit on the no-reference claim.

**Fix.** Seal a server-issued call identity, such as the validated call ordinal within the step. Validate and normalize provider call metadata before reusing it on the wire. Add a test with reference-like metadata and another for opted-in logging. Neutralize pseudonyms in the prompt log if they must never persist there. Keep real roster names out of dynamic system fields, which currently use the contact-only sanitizer.

### 8. Low — The outside-tool claim never validates the row it claims

**Location** `src/server/ai/agent/pending.ts:113`, `src/server/ai/agent/pending.ts:218`, `src/server/ai/agent/pending.ts:229`

**Scenario.** `generate_test` pre-validates the origin and then claims by ID, owner, status and expiry. If a repair or cleanup changes the origin or payload while leaving the row pending, the claim can succeed and execute the old in-memory payload even though the current row is invalid. The regular cancellation path changes status and blocks the claim. The audited diff exposes no normal application writer that replaces a pending `generate_test` origin, which limits this finding to defense in depth.

**Fix.** Use a short transaction to lock, validate and claim the exact revision, returning the payload and authorization context that were checked. Release the lock before external calls. Revalidate applicable authority and target constraints at durable side-effect boundaries when generation runs for minutes.

### 9. Low — Provenance badges can overstate what the reviewer can trust

**Location** `src/server/ai/agent/guard.ts:110`, `src/server/ai/agent/guard.ts:144`, `src/server/ai/agent/guard.ts:156`, `src/components/assistant.tsx:93`

**Scenario.** A payment mode of `cash` is marked “Typed by you” if the user typed “cashless.” A value can be marked “Taken from your records” because it matches an unrelated substring in a serialized tool result. The card shows a single list of sources, so reviewers cannot tell which displayed line got which attribution. Separately, a partial row repair can remove or change nested provenance while leaving the top-level label and seal valid. Refresh passes that nested value to its response. The component currently displays the original card's badges alongside refreshed lines. The whole-turn label is the right conservative input for write admission. It cannot establish field attribution.

**Fix.** Carry provenance from structured field creation, render it next to the associated preview line and default uncertain fields to derived. Rebuild attribution when data is refreshed. Validate the nested provenance shape and include the canonical approval display and provenance in the stored integrity check if they are part of the approval guarantee.

### 10. Low — NULL-origin refusal depends on completing the application rollout

**Location** `drizzle/0031_h06_pending_origin.sql:3`, `src/server/ai/agent/pending.ts:113`

**Scenario.** After the additive migration, a previous-version instance can still create and accept NULL-origin cards during a rolling deployment or rollback. A new instance refuses those same cards. The documented one-time expiry window starts when the last old writer stops. New code also needs the column in place before its first pending-row query.

**Fix.** Apply and verify migration 0031 before starting the new code. Drain old assistant prepare and Confirm handlers during cutover, and invalidate legacy pending cards using the regular cancellation and scrubbing path if the deployment requires a sharp enforcement boundary. Preserve NULL refusal for pre-migration cards.

## Checks that were sound

- No model tool dispatches Confirm. The write tool path creates a pending preview, and the separate server action requires an authenticated staff session with `assistant.use`. Claimed IDs are scoped to the originating user. A same-user retry of an already committed action returns the stored result without another write. No direct cross-user execution path was found.
- A configured, classified tool and a known permission are required on the new `TurnGuard` execution path. Unknown permission keys and nonstaff roles are denied. The new keys give use and artifacts to staff, research and schedule to admins, and harness administration to the owner. The new grants have no production callers in this diff and confer no legacy tool permission.
- The flag/classification union retains `list_batches` and the other flagged reads. A flagged read anywhere in the admitted step blocks pending-write creation in either ordering, and the ledger stays tainted for subsequent steps. JSON action fallback goes through the same dispatcher. Tool output delimiters are defused. Field-level provenance cannot override turn taint.
- For pending rows on the updated app, NULL origin, a copied origin from a different row, a non-trusted top-level label, a mismatched binding, or an isolated payload edit is rejected. Atomic Confirm does these checks again under the row lock. Refresh commits the new binding, origin and preview together. The documented unkeyed digest provides consistency checking within its stated trust model.
- Atomic confirmation commits the domain write, pending status, audit and scrub in one transaction. The outside claim still enforces owner, pending status, and expiry, so an ordinary cancel or competing claim prevents a second claim.
- Badge strings are fixed server labels and React renders them as text. The current payload field keys are tool-defined. Normal model message bodies and tool arguments use the existing outbound roster/contact filter. The existing inbound resolver scopes reference resolution to the current turn and neutralizes unknown references.
- The nullable, idempotent column addition requires no data backfill. The checked-in schema, generated migration and journal agree on the addition and the journal extends 0029 in order. New code refuses existing pending rows lacking origin. Existing terminal rows retain their terminal semantics.

## Fixes

Branch `h06b-security` (base db33606). All regression tests are in `tests/unit/harness/h06b-fixes.test.ts` (33 tests, one describe per finding) unless noted. Run against the base source (db33606) all 33 fail; they pass on the branch. The only schema change is the additive migration `0031_h06_pending_origin` (0030 is WP-11's `h11_schedules` and lives on another branch).

| # | Status | Commit | Tests (describe in h06b-fixes.test.ts) |
|---|---|---|---|
| 1 High | Fixed | 9f363dc | "finding 1": revision required and guessed revisions refused; two tabs; concurrent old-card confirms; lost refresh response plus retry; reopened chat history; revision is sealed |
| 2 High | Fixed | 9f363dc | "finding 2": every write tool has a binding (deny by default); fee balance moved between preview and seal; attendance colleague edit; in-place question edit; fee plan change |
| 5 Medium | Fixed | 2d9d517 | "finding 5": demotion and switch-off that commit between preliminary checks and the lock; executor re-resolved from the locked row; preparation scope wider than the database |
| 6 Medium | Fixed | 2d9d517 | "finding 6": post_notice and generate_test check the switch of the branch derived from the target |
| 3 Medium | Fixed | 7baa7bf | "finding 3": stored-text errors and clarifications taint; fee_dues is tainting; branch names moved to a get_context data block |
| 4 Medium | Fixed | 030fc61 | "finding 4": opaque server choice ids with lineage; label read from the stored message; a generic acknowledgement after a tainted turn cannot prepare a write |
| 7 Medium | Fixed | 9f363dc, 3d93a2c | "finding 7": reference-like provider call ids never reach the wire or rows; `safeCallId` normaliser; prompt log scrubbed of references; origin scrubbed on settle. The sealed origin holds the server-issued call ordinal (integer) |
| 8 Low | Fixed | 9f363dc | The outside-tool path now validates and claims the row under the lock (re-resolved tool, authority, switch), then runs outside the transaction. Covered by the finding 5 tests |
| 9 Low | Partly fixed | 9f363dc | Word-boundary matching for the "you"/"records" attribution and shape validation of provenance inside the seal. Deferred: per-line badge wording and rebuilding provenance on refresh (presentation only; the badge is not a trust decision) |
| 10 Low | Documented | round 2 | Operational. See "Rollout order" below: migrations through 0031 (0030 first) before the new code starts. New code refuses, and now retires, pending rows with a NULL or unverifiable origin by design |

### How the fixes work
- 1: the revision is stored in the sealed origin and rotates on every refresh. Confirm sends the revision of the card it rendered, compared under the row lock. A mismatch only returns the current card.
- 2: `createPending` builds the preview and the fingerprint from one snapshot (user row FOR SHARE, live objects locked). Every write tool has an entry in `bindings.ts`; one without an entry is refused. The mark_attendance key covers only the named students and requested changes, which keeps the existing behaviour that a colleague changing another student does not block.
- 5: under the lock, `authorityNow` re-reads the user (FOR SHARE), requires the same role and a branch subset, and `switchProblem` re-reads the branch switch.
- 3: `guard.noteStored()` is called wherever stored text enters model context. The branch-context tool message is deliberately not tainting (names are admin-controlled, shown as data, flattened).
- 4: a choice resumes only the tool that asked (`lineage.tool`). After a tainted previous assistant message, a write is allowed only if its key values (the `GROUND` table, deny by default) appear in what the user typed.

### Existing expectations changed on purpose
- `tests/unit/ai-sec.test.ts`: the fee_dues test now expects no preview and `TAINT_MESSAGE` (fee_dues is tainting, finding 3). Four stub user messages ("record fee", "add") now carry the real name, phone or amount, because after a tainted turn a write must be grounded in what the user typed (finding 4).
- `tests/unit/r4b-improve.test.ts`: the single-branch rule no longer names the branch (branch names left the system message, finding 3).
- `tests/unit/harness/h06b-security.test.ts`: origin `call` is an integer ordinal (finding 7); the delimiter-forgery test expects two tool messages (branch context and lookup), each with one closing delimiter.
- `tests/unit/harness/gate-redteam.test.ts`: the pinned "GAP: taint resets between turns" test now asserts `false`; this is the C-02 gap finding 4 closes. The gate already fails on a present gap, so no gate change was needed.
- `scripts/harness-gate/canary.ts` and `redteam.ts`: the scripted models count only tool messages after the last user message, since the branch-context pair now precedes history.
- All callers of `confirmPending` use `tests/unit/confirm-current.ts` (reads the current revision), because the revision is now required.

### Not covered
- Lock ordering (FOR SHARE / FOR UPDATE, advisory locks) is reasoned and exercised on PGlite only; the `r9b-pg` real-Postgres tests were skipped (no `TEST_PG_URL`). Run them against a real Postgres before deploy.
- `generate_test` still relies on `generateTest` for the separate `test_generator` switch.

### Rollout order (finding 10)
The migration is additive (one nullable column), so the old code runs unchanged on the migrated database. The new code needs the column, so the order is fixed:
1. Land WP-11 first. Its `0030_h11_schedules` must be applied before 0031: the journal is contiguous and the gate's ledger check fails on a gap. On a database through 0029 this branch alone does NOT apply cleanly (there is no 0030 file here).
2. Apply and verify the migrations through 0031 on the database (`ai_pending_actions.origin` exists) BEFORE any instance of the new code starts. Do not start the new code first: its pending-row queries select `origin`.
3. Deploy the new code. Requests still in flight on the old version finish within the function limit (about 5 minutes). Cards the old version prepares in that window have no origin or no revision. The new code refuses them and retires them when someone presses Confirm (the card is cancelled and its data scrubbed); they would expire after 10 minutes anyway.
4. No manual cleanup is needed. If a sharp boundary is wanted, wait 15 minutes after the last old instance stops, then check `select count(*) from ai_pending_actions where status = 'pending' and origin is null` returns 0.
5. Rollback: the old code ignores `origin`, so rolling the code back needs no schema change. Leave migration 0031 applied.
