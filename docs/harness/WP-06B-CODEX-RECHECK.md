# WP-06B fix recheck

Static review of `db33606..c4eb22b` against the ten findings in `WP-06B-CODEX-REVIEW.md`. Line references are at `c4eb22b`. The verdicts reflect code inspection, including the regression test source and the domain write paths. No tests or migrations were run.

**Result** â€” 2 complete, 7 partial, 1 missing.

## 1. Complete â€” Refresh reuses the old approval capability

Confirm compares the submitted revision with the sealed row revision under the row lock. Refresh rotates it in the same transaction as the preview update. A queued Confirm from an old tab or a retry after a lost refresh response returns the current card without executing. The UI submits the revision it renders, and reopened history loads the current pending card. `src/server/ai/agent/pending.ts:206`, `src/server/ai/agent/pending.ts:216`, `src/server/ai/agent/pending.ts:238`, `src/components/assistant.tsx:57`, `src/components/assistant.tsx:67`, `src/server/ai/agent/loop.ts:131`.

**New regression.** Already-open cards from `db33606` have a valid old seal with a string call ID and no revision. After deployment, history still renders their preview and Confirm button, but Confirm rejects the old format without retiring the row. For example, a fee card prepared a minute before deployment cannot be confirmed after reload and must be prepared again. `src/server/ai/agent/guard.ts:231`, `src/server/ai/agent/pending.ts:67`, `src/server/ai/agent/pending.ts:169`, `src/components/assistant.tsx:117`.

## 2. Partial â€” A seal can attest to a state the preview never represented

All six write tools now have bindings. Fee balance arithmetic is rebuilt under the enrolment lock. Named attendance statuses are read under the class lock. Publish binds question contents under the test lock shared by the editor. These close the original balance, named-student and in-place question edit examples within those locks. `src/server/ai/agent/pending.ts:110`, `src/server/ai/agent/bindings.ts:43`, `src/server/ai/agent/bindings.ts:61`, `src/server/ai/agent/bindings.ts:120`, `src/server/ai/agent/bindings.ts:170`, `src/server/ai/testgen/review.ts:59`.

**Remaining gaps.** The add-student binding reads the batch and plan without locking either. If a clerk changes the price of the same fee plan after Confirm compares its binding, `enrolStudent` and `applyFeePlanTx` can apply the new price without another confirmation. Even a refresh before execution displays only the plan name, so an in-place price change can yield identical visible lines. Generation binds document metadata and the batch label, but it neither binds the programme and subjects nor passes the selected source snapshot into generation. Changing the batch's programme after preview can produce a draft for a different set of subjects with the same binding. The notice refresh also keeps the old `To` line after a batch rename. `src/server/ai/agent/bindings.ts:84`, `src/server/ai/agent/bindings.ts:109`, `src/server/ai/agent/bindings.ts:113`, `src/server/ai/agent/bindings.ts:155`, `src/server/students.ts:265`, `src/server/fees.ts:95`, `src/server/ai/testgen/generate.ts:160`, `src/server/ai/testgen/generate.ts:252`.

**New regression.** The replacement attendance renderer computes every `from` value from the initial snapshot. If the same student is in both the absent and late lists, a student initially marked present is shown as both `present to absent` and `present to late`. The sheet stores only `late`. The previous renderer updated its working status after each proposed change and showed `absent to late` on the second line. `src/server/ai/agent/bindings.ts:132`, `src/server/ai/agent/bindings.ts:142`, `src/server/ai/agent/tools.ts:382`, `src/server/attendance.ts:184`.

## 3. Partial â€” Stored text can enter model context without taint

`fee_dues` is flagged, and tagged preparation failures and lookup clarifications now taint. Branch names moved out of the system message, but the synthetic `get_context` result goes directly into the message list and never reaches the guard. If an owner-supplied branch label contains prose that the model follows, the branch block alone leaves the turn eligible to prepare a write. The delimiter and whitespace changes affect formatting only. `src/server/ai/agent/tools.ts:108`, `src/server/ai/agent/resolve.ts:63`, `src/server/ai/agent/loop.ts:58`, `src/server/ai/agent/loop.ts:184`, `src/server/ai/agent/loop.ts:279`.

**New regression.** The action joins branch names using commas and the context builder splits on commas to derive both names and branch count. An account with one branch named `North, Campus` is shown two branch names and loses the single-branch instruction. The model may ask the user to choose between two branches that do not exist. `src/actions/assistant.ts:34`, `src/actions/assistant.ts:52`, `src/server/ai/agent/loop.ts:55`, `src/server/ai/agent/loop.ts:67`, `src/server/ai/agent/loop.ts:81`.

## 4. Partial â€” Clarifications and acknowledgements lose provenance across turns

Choice IDs are resolved server-side against the latest answer, and a bare acknowledgement directly after a tainted answer is blocked when the grounding values are absent. The rule still uses words from the previous request plus the reply, so a bare `OK` after a tainted answer can prepare a fee preview if the earlier request already contained the student's name and amount. The rule does not check the payment mode, date or other terms. A tainted choice is restricted to its tool, but its label enters the grounding text and the choice is never bound to one field or to the remaining approved arguments. Clean `ask_user` choices have no tool restriction. A neutral intervening answer also clears `lastTainted`, and a selected label is persisted as a regular user message without its lineage. `src/server/ai/agent/guard.ts:68`, `src/server/ai/agent/guard.ts:77`, `src/server/ai/agent/guard.ts:97`, `src/server/ai/agent/loop.ts:101`, `src/server/ai/agent/loop.ts:177`, `src/server/ai/agent/loop.ts:286`, `src/server/ai/agent/loop.ts:320`.

**New regression.** A fresh, complete fee instruction can be refused after an unrelated tainted answer. For example, a user types `Record â‚¹1,000 cash for Priya Shah`, the model supplies a valid amount of `1000`, and the grounding tokenizer compares `1` and `000` with `1000`. A second UI regression affects existing and older choice cards. Their buttons look active, but a pre-fix card has no ID and an older valid card fails the latest-answer lookup. The UI first echoes the label as if submitted, then shows the stale-choice reply. `src/server/ai/agent/guard.ts:66`, `src/server/ai/agent/guard.ts:69`, `src/server/ai/agent/guard.ts:83`, `src/server/ai/agent/loop.ts:114`, `src/components/assistant.tsx:136`, `src/components/assistant.tsx:183`.

## 5. Partial â€” Authority may change before the write commits

Confirm resolves its executor from the locked row and reads live authority again. The user-row lock serializes changes to role, active status and password revision. The branch switch row lock also serializes an update to the specific switch it locks. Branch membership revocations can still commit independently. `updateStaff` writes `users` and deletes `user_branches` in separate statements. If the first statement commits, Confirm can take its user-row lock and read the old memberships, then the removal can commit before the domain write. A fee clerk removed from branch A in that window can still record a payment there with the request scope. For an all-target notice, a null branch also takes no switch-row lock, so the last enabled branch can be switched off after the check and before the notice commits. `src/server/staff.ts:116`, `src/server/staff.ts:122`, `src/server/ai/agent/pending.ts:77`, `src/server/ai/agent/pending.ts:88`, `src/server/ai/agent/pending.ts:221`, `src/server/ai/agent/pending.ts:263`.

**New regression.** The stale-revision response returns the current card before the locked authority and switch checks. If a fee Confirm passes its preliminary checks, another tab refreshes the card, and an administrator removes the user's access before the first Confirm acquires its lock, that request can still receive the refreshed balance. The write is blocked, but the updated card is disclosed after revocation. `src/server/ai/agent/pending.ts:175`, `src/server/ai/agent/pending.ts:182`, `src/server/ai/agent/pending.ts:216`, `src/server/ai/agent/pending.ts:221`, `src/server/ai/agent/pending.ts:231`.

## 6. Partial â€” Batch-targeted confirms can check the wrong branch's switch

The original two-branch switch-off case is covered at preparation and Confirm: both tools resolve the target batch and Confirm checks its current branch's `assistant` switch even if another branch is enabled. Generation carries and verifies the previewed branch at the claim and retains its separate `test_generator` check. The batch notice still stores an empty `branchId` and does not verify the previewed branch. If a batch is reassigned during maintenance, an owner can receive a refreshed notice for the new branch with the same `To` line, then confirm it against that branch's switch. The notice domain function resolves the batch again for delivery. See finding 8 for generation after the claim. `src/server/ai/agent/tools.ts:418`, `src/server/ai/agent/tools.ts:428`, `src/server/ai/agent/tools.ts:437`, `src/server/ai/agent/bindings.ts:81`, `src/server/ai/agent/bindings.ts:158`, `src/server/ai/agent/pending.ts:228`, `src/server/announcements.ts:82`, `src/server/ai/testgen/tool.ts:34`, `src/server/ai/testgen/generate.ts:175`.

No distinct new defect identified in the target-branch switch fix. The stale display and later generation write are covered in findings 2 and 8.

## 7. Complete â€” Provider call IDs are retained as unsanitized metadata

The assistant replaces provider call IDs with server-issued positions before reusing them in messages. The seal persists an integer call ordinal and pending-row cleanup clears the origin. The provider parser normalizes malformed IDs, and opted-in prompt logs replace generated pseudonym references before truncation. A missing or non-string provider ID can therefore no longer crash seal construction, and an echoed roster reference in an ID is discarded before the next assistant request. `src/server/ai/agent/llm.ts:10`, `src/server/ai/agent/llm.ts:101`, `src/server/ai/agent/loop.ts:206`, `src/server/ai/agent/loop.ts:213`, `src/server/ai/agent/guard.ts:192`, `src/server/ai/agent/lifecycle.ts:20`, `src/server/ai/boundary.ts:213`.

No distinct new defect identified in call-ID handling or pseudonym scrubbing. The pending-card format incompatibility is covered in finding 1.

## 8. Partial â€” Outside-tool claim did not validate the row it claimed

The outside path now validates the locked revision and transitions that row to `running` in the same transaction. The work then runs with the request scope after the lock is released. There is no fresh authority or `assistant` switch check before web imports or the draft save. If an admin removes an actor's access while a model call is in flight, generation can still insert a run, question rows and a draft using the earlier scope. The generator's separate feature checks do not fence those database writes. `src/server/ai/agent/pending.ts:252`, `src/server/ai/agent/pending.ts:257`, `src/server/ai/agent/pending.ts:270`, `src/server/ai/agent/pending.ts:302`, `src/server/ai/testgen/generate.ts:175`, `src/server/ai/testgen/generate.ts:241`, `src/server/ai/testgen/generate.ts:362`.

**New regression.** If the new claim transaction commits `running` but the connection drops before its commit acknowledgement, `confirmLocked` skips the runner and enters the generic transaction failure path. It only treats `confirmed` as a successful outcome, and `markFailed` updates only `pending` rows before scrubbing. The client gets a generic failure, while retries of the claimed generation card report it is still being processed. The available reconciliation scans financial tools only, so the generation card can remain stranded. `src/server/ai/agent/pending.ts:35`, `src/server/ai/agent/pending.ts:46`, `src/server/ai/agent/pending.ts:259`, `src/server/ai/agent/pending.ts:270`, `src/server/ai/agent/pending.ts:279`, `src/server/ai/agent/pending.ts:292`.

## 9. Partial â€” Provenance badges overstate attribution

The word-boundary check fixes `cash` versus `cashless`, and the seal now covers nested provenance. Attribution still searches serialized read results for whole-word coincidences, and the UI shows global badges from the original card while rendering refreshed lines. The seal still omits `preview`. If a partial repair changes a stored fee card's displayed amount while leaving its payload and origin alone, history returns the changed amount with the valid revision, and Confirm can post the original amount. `src/server/ai/agent/guard.ts:50`, `src/server/ai/agent/guard.ts:168`, `src/server/ai/agent/guard.ts:205`, `src/server/ai/agent/guard.ts:220`, `src/server/ai/agent/pending.ts:127`, `src/server/ai/agent/loop.ts:133`, `src/components/assistant.tsx:95`.

**New regression.** History newly replaces the saved card snapshot with raw `origin.provenance` from the pending row. If a repair leaves `provenance` as `{}` or removes `badges` from it, reopened history passes that malformed object to the component. The expression `c.provenance?.badges.length` throws before Confirm can reject the malformed seal. `src/server/ai/agent/loop.ts:133`, `src/server/ai/agent/pending.ts:67`, `src/server/ai/agent/guard.ts:232`, `src/components/assistant.tsx:95`.

## 10. Missing â€” NULL-origin enforcement depends on completing rollout

The migration remains nullable and additive, and the new handlers still refuse NULL-origin pending rows. The diff contains no enforced cutover, drain or one-time legacy invalidation. During a mixed-version rollout, an instance predating the origin check can still prepare and confirm a NULL-origin card after migration, and starting the updated app before the migration makes pending-row queries reference a missing column. `drizzle/0031_h06_pending_origin.sql:3`, `src/server/ai/agent/pending.ts:161`, `src/server/ai/agent/pending.ts:171`, `src/server/ai/agent/guard.ts:230`.

**New regressions.** At this commit the journal skips index 30 and there is no `0030_h11_schedules.sql` in the tree. The repository's static ledger check requires `idx ===` the entry's array position, so a gate run on this checkout reports a gap. Separately, the new Fixes section still tells operators to apply `0030` first. An operator using that instruction on a database through `0029` has no `0030` file here and could start the app before the required column exists. `drizzle/meta/_journal.json:208`, `drizzle/meta/_journal.json:216`, `scripts/harness-gate/ledger-check.ts:36`, `tests/unit/harness/gate-ledger.test.ts:30`, `docs/harness/WP-06B-CODEX-REVIEW.md:112`.

## Round 2 fixes

Code commit `b0fb6d4` (one commit; the items share files). Tests: `tests/unit/harness/h06b-round2.test.ts` (17 tests, all fail on `c4eb22b`, all pass now). Existing tests changed on purpose: `h06b-security.test.ts` (a tampered or unverifiable origin now retires the card instead of leaving it pending; the seal test covers the preview), `h06b-fixes.test.ts` (same; the batch notice payload now carries the batch's branch). Migration 0030 and the gate-ledger / r14 tag tests are expected to fail on this branch and were not touched.

| Item | Status | Commit | Test (round2 describe) |
|---|---|---|---|
| New: pre-fix cards with no revision | Fixed: Confirm retires any card whose origin cannot verify (cancel and scrub) with a clear message | b0fb6d4 | R1 |
| New: attendance from/to | Fixed: the lines follow a running status | b0fb6d4 | R2 |
| New: comma-split branch names | Fixed: names travel as a list (a string is still split on commas for old callers) | b0fb6d4 | R3 |
| New: tokenizer on "1,000" | Fixed: digit-group commas removed before tokenizing | b0fb6d4 | R4 |
| New: stale choice cards | Fixed: the server flags a dead choice (`stale`); the UI echoes the label only when accepted, disables buttons of older answers and of cards with no id | b0fb6d4 | R5 (server flag; UI covered by tsc only, no component test infrastructure) |
| New: stale revision before the authority check | Fixed: the revision comparison now follows the locked authority, switch and target checks | b0fb6d4 | R6 |
| New: claim commit ack stranding | Fixed: the claim writes a per-request token; if the commit's acknowledgement is lost the run proceeds because the row shows our token. Not done: a reconciler for generation cards left "running" by a crash (no claim timestamp to age them by; `createdAt` would fail a live run) | b0fb6d4 | R7 |
| New: malformed provenance crash | Fixed: `cardOfRow` drops a provenance that fails the shape check, and the component checks `Array.isArray` | b0fb6d4 | R8 |
| New: 0030 doc instruction | Fixed: review doc now says 0031 and 0030 is WP-11 | (docs commit) | n/a |
| #2 add-student binding | Fixed: batch and plan rows are read FOR SHARE at Confirm (a plan edit waits), the fee-plan line shows the price and GST | b0fb6d4 | #2 (price change refreshes the card). The lock itself is not exercised on PGlite |
| #2 notice To line | Fixed: refresh rebuilds the To line from the batch's current name | b0fb6d4 | #2 |
| #2 generate programme | Partly: the batch's programme is in the binding key. Not done: passing the previewed source snapshot into generation | b0fb6d4 | none (key only) |
| #3 get_context through the guard | Fixed with a heuristic: the branch block goes through `guard.record`, and a name that is not a plain label (letters, digits, `.,&'()-/`, up to 6 words) taints the turn. A branch name in plain words that happens to be an instruction cannot be told from a name | b0fb6d4 | #3 |
| #5 updateStaff transaction | Fixed: user update, membership writes and audit are one transaction, so the user-row lock covers the memberships | b0fb6d4 | #5 (one transaction; the lock ordering is reasoned, not raced) |
| #5 all-target notice switch lock | Fixed: a write with no single branch holds every assistant switch row FOR SHARE | b0fb6d4 | none (PGlite cannot show the ordering) |
| #8 fence before outside writes | Fixed: `ToolCtx.fence` re-reads authority and the branch switch before web imports and inside the final save transaction; a stop ends the run | b0fb6d4 | #8 |
| #4 bare OK / mode | Fixed: a bare acknowledgement is grounded in itself only; the payment mode is a grounded value. Not done: a tainted choice is still not bound to one field | b0fb6d4 | R4 |
| #6 notice branch | Fixed: the batch notice payload carries the previewed branch, and a batch moved to another branch is refused (the Confirm switch check uses it) | b0fb6d4 | #6/#9 |
| #9 preview in the seal | Fixed: the displayed card is part of the MAC (origin3), re-sealed on refresh. Not done: per-line badges and rebuilding provenance on refresh (presentation) | b0fb6d4 | #6/#9; `h06b-security` seal test |
| #10 rollout order | Documented in the review doc ("Rollout order"). No code change | (docs commit) | n/a |

Rejected: none. Every item was real against the code.

Notes: the sealed-origin format changed (`origin3` includes the preview), so cards prepared by round-1 code (`c4eb22b`) are retired at Confirm like pre-fix cards. They live 10 minutes, and the round-1 code was never deployed.
