# R32 Codex review

Reviewed `git diff 943eeb8..9bb358c`. Line numbers refer to `9bb358c`. This was a static review. The test suite was skipped.

## Medium

1. **The wait cap collapses the spacing between password checks** (`src/server/auth-core.ts:52`, `src/server/auth-core.ts:54`). The code keeps assigning slots 750 ms apart, but any slot beyond four seconds gets the same relative delay. If ten requests from an already saturated IP reach the scheduler together on one instance, requests seven through ten all proceed to the user lookup around the four-second mark. The burst can grow with the queue. Bound admission to the actual available slots and define an explicit overload response for requests that cannot be served within the wait budget. The four-request test at `tests/unit/r32.test.ts:22` exercises only the uncapped schedule.

2. **A project ref in the username can satisfy the pin on an unrelated host** (`src/db/release-check.ts:126`, `src/db/release-check.ts:128`). The username fallback accepts any host and any single-component role prefix before the ref. If both URLs point to a physical clone on a private hostname, and the clone accepts a copied role whose name ends in the expected ref, both URLs pass the project-ref check. A clone that retains the original system identifier and database name also passes the database identity check. Require a recognized Supabase pooler hostname and supported username format before deriving the ref from the username.

3. **Concurrent attempts can all pass the IP check before saturation is recorded** (`src/server/auth-core.ts:96`, `src/server/auth-core.ts:98`, `src/server/auth-core.ts:104`). The threshold is read before password verification, and failures are counted afterward. If the current IP count is 59 and a burst reaches the read before its first failed password is recorded, every request in that burst can proceed to bcrypt without pacing. The same gap recurs at window expiry. Atomic failure increments preserve the final count but provide no admission control for attempts already in flight. Include in-flight work in the admission decision if the brake is expected to hold across the threshold transition.

## Low

4. **The scheduler can leave a shared IP with a backlog after the requests have finished** (`src/server/auth-core.ts:51`, `src/server/auth-core.ts:53`). Each attempt advances the schedule by 750 ms even when it waits only four seconds. If a busy coaching centre saturates the IP and submits 100 sign-ins close together, the scheduler can reserve about 75 seconds of slots while the artificial waits end after roughly four seconds. An otherwise valid sign-in shortly afterward can still receive the full four-second delay even if the earlier requests have finished. Subsequent attempts keep extending the reservation. Bound the stored backlog to the work the scheduler actually admits.

5. **A configured but blank project pin silently disables the check** (`src/db/release-check.ts:140`, `src/db/release-check.ts:141`). If a release job defines `RELEASE_EXPECTED_PROJECT_REF` with an empty or whitespace-only value because a variable was misconfigured, it can proceed with the database identity check alone. A physical clone with the same system identifier and database name can then pass. Preserve the opt-in behavior for an absent variable and reject an explicitly blank value.

6. **Preflight probes both databases before rejecting an invalid pin** (`src/db/preflight.ts:30`, `src/db/preflight.ts:32`, `tests/unit/r32.test.ts:66`). If a release URL clearly names a different project, preflight still attempts to connect to it before reporting the mismatch. An unreachable target can therefore consume the connection timeout even though the URL already supplies enough information to reject it. Evaluate the configured pin before opening either connection. The test checks for the function name in source text, so it passes with the current ordering.

## Seed label

No defect identified in the label change at `src/db/seed.ts:153`. `Mon-Sun` includes the Sunday slot described in the diff. The new assertion at `tests/unit/r32.test.ts:74` checks the label prefix.

## Fixes

All six findings were checked against 9bb358c and confirmed real; none rejected. Each regression test was run against the old code first and failed there.

Design constraint kept: a shared centre IP is never locked out. Pacing delays; wait cap stays 4 s.

| # | Status | Commit | Test (tests/unit/r32.test.ts) |
|---|---|---|---|
| 1 | Fixed | 8da2d1d | "#1 requests that do not fit the wait budget..." |
| 2 | Fixed | f493cdc | "#2 the username fallback only applies to a Supabase pooler host..." |
| 3 | Fixed | 8da2d1d | "#3 attempts already in flight count towards saturation..." |
| 4 | Fixed | 8da2d1d | "#4 a burst leaves no phantom backlog..." |
| 5 | Fixed | f493cdc | "#5 an explicitly blank or whitespace pin fails..." |
| 6 | Fixed | 553d65f | "#6 runPreflight rejects a wrong pin before opening any connection" (behavioural; replaces the source-text check) |

Tests for all six: 0bd20bc.

### Scheduler redesign (#1, #3, #4)

One bounded in-memory admission queue per IP (`src/server/auth-core.ts`):
- A slot (one per `paceMs`) is granted only if its wait fits `maxWaitMs`. The stored next-slot therefore never runs more than `maxWaitMs + paceMs` ahead, and rejected requests reserve nothing (#4).
- Overload behaviour (explicit): a request that cannot be scheduled within the budget is not checked and not counted as a failure. It returns `{ ok: false, busy: true, error: BUSY_LOGIN }` ("Many people are signing in from your network right now. Please try again in a few seconds."). At most about `maxWaitMs/paceMs + 1` (6 at defaults) sign-ins per IP per instance reach the password check in a burst, never all at once at the cap (#1). A correct password goes through on retry or as soon as the queue drains.
- In-flight attempts per IP are counted synchronously on entry. Saturated = durable failures + other in-flight attempts >= 60, so a burst arriving at count 59 is paced (#3). Near the threshold this can pace a couple of concurrent honest users by a slot; it only delays.
- Limits: state is per server instance (as before); a busy answer is the one case where a shared-IP user must retry.

### Pin (#2, #5, #6)
- #2: `projectRefOfUrl` derives from the username only on `*.pooler.supabase.com` with a single `role.ref` username; other hosts return null (fails closed under a pin).
- #5: `projectRefProblems` fails with a "set but blank" message when the value is defined but empty/whitespace; `undefined` still skips.
- #6: `runPreflight` computes the pin problems from the URLs first and returns them before any connection is opened.
