# R7: one centre (Namak Factory), no multi-branch

Gaurav sir now has a single centre, at Namak Factory, Kanpur. The product used to be multi-branch. This note is the survey and the design.

## Survey: where branches appeared

| Area | What was there |
|---|---|
| Schema | `branches`, `user_branches`, and a `branch_id` column on ~60 tables (students, batches, enrolments, fees, payments, attendance, content, tests, announcements, AI tables, notifications ...). Unique keys that include the branch: `batches(branch_id,name)`, `payments(branch_id,receipt_no)`, `cash_closes(branch_id,close_date)`, `ai_bank_questions(branch_id,fingerprint)`, `collections_daily`, `ai_switches`, `branch_counters` (composite primary keys). |
| Server | `Scope` (`src/server/scope.ts`): super admin sees all branches, everyone else only their `branchIds`; `branchCond`, `assertBranch`, `inScope`, `narrow` (header switcher). Every query takes a Scope. `branches.ts` (CRUD). `dashboards.branchComparison`. Reports `byBranch`. AI service switches per branch. |
| Roles | `super_admin` (owner), `branch_admin`, `teacher`, `student`, `parent`. Branch admins and teachers can belong to several branches (`user_branches`). |
| UI | Header branch switcher (+ cookie `gc_branch`), `/branches` list/new/edit, branch pickers in the student, batch, fee plan, announcement, question bank, import, AI source, closures, bulk-shift, wins, reminder forms; branch filters on batches, students, staff, audit, fee plans, reports; branch columns/labels on almost every list; owner dashboard "Branches compared"; staff form branch checkboxes; contacts per branch; AI settings per branch; receipts printing the branch name. |
| Exports | CSV exports (collections, dues, attendance, test results, wins) had a Branch column. |
| Public | `/register` asked the parent to choose a branch; `/results` showed the branch; login blurb said "Each branch sees only its own". |
| AI agent | `resolveBranch`, branch arguments on tools, "Their branches" in the system prompt, branch column in result cards. |
| Seed / tests | The demo seed had three branches (Geeta Nagar, Kalyanpur, Kakadeo); unit and e2e tests relied on them (cross-branch isolation tests, switcher e2e). |

## Design decision

The preferred design held up after the survey, so it is what was built:

* **Keep** the `branches` table, every `branch_id` column and the Scope engine. Dropping them is a destructive schema change touching ~60 tables for no user-visible gain, and the isolation engine is exactly the safety net we want if a second centre ever returns.
* **The product is single-centre.** One active branch, named **Namak Factory**. The server resolves it: a form no longer asks for a branch, it posts the single centre id in a hidden field; the public admission form omits it and the server uses the only active branch. Anything a client posts is still checked by `assertBranch`/`inScope` and, for the public form, against active branches.
* **Removed from the UI:** header switcher and cookie (`setBranchAction`, `selectedBranchId`, `narrow` call sites), `/branches/new` and `/branches/[id]` (the `/branches` URL now redirects to `/centre`), branch pickers, branch filters, branch columns and labels, "Branches compared", branch checkboxes on the staff form, Branch column in CSV exports, the branch on the public results page.
* **New `/centre` page** (nav item "Centre"): the owner edits name, address, phone, receipt prefix and UPI; admins read it. There is no way to add a second branch from the app (`createBranch` stays in the server layer for tests and ops only).
* **Roles:** the database enum value `branch_admin` is unchanged (no enum migration, existing logins and sessions keep working). It is presented as **Centre admin** everywhere (`ROLE_LABEL`, staff form). `super_admin` keeps its permissions (owner-only: staff admins, centre settings, programmes, backup, system). Multi-branch membership of a user is irrelevant now: the migration puts every user on the one centre.
* **Owner dashboard** shows the centre's figures directly (the same sections an admin sees); the branch comparison widget is gone.
* **Server-side:** with one branch the Scope of every user resolves to that branch. A user can never reach archived branches' rows because the migration moves all rows, and `listBranches` returns active branches only.

## Data migration `0021_r7_single_centre` (SQL, idempotent, non-destructive)

1. Survivor = oldest live branch (active first, then `created_at`, then id). It is renamed **Namak Factory** and re-activated if needed. Its code and receipt prefix are kept so existing receipt labels do not change.
2. For every other branch (oldest first): all rows of every table with a `branch_id` column are re-pointed to the survivor (found dynamically through `information_schema`, so no table is forgotten). The audit log is history and is left as written. The branch itself is only set `active = false`, never deleted.
3. Collisions, resolved deterministically and logged to `audit_log` (`centre.merge`, one row per merged branch with the details as JSON):
   * `batches(branch_id,name)`: a clashing batch becomes `"<name> (<CODE>)"`, then `"<name> (<CODE> 2)"` ...
   * `payments(branch_id,receipt_no)`: when numbers overlap, the merged branch's series is offset past the survivor's highest number (relative order kept); the old label is appended to the payment note (`[was KP-00007 at Kalyanpur]`). The survivor's `receipt` counter is raised to the new maximum.
   * `cash_closes(branch_id,close_date)`: same-day closes are summed into the survivor's row (note says so); the removed row is stored in the audit details.
   * `collections_daily`: colliding day/mode rows are summed; the merged row is stored in the audit details.
   * `ai_bank_questions` fingerprints get `:<CODE>`; `ai_switches` and `branch_contacts` keep the survivor's own values and adopt only what is missing; `user_branches` rows are re-pointed (duplicates dropped).
4. Re-running changes nothing (no rows reference the archived branches, nothing is logged). On a one-branch or empty database it only sets the name.

Tested on PGlite (`tests/unit/r7-single-centre.test.ts`) and on a throwaway Postgres 17 (see `R7-REPORT.md`).

## Seed, tests, docs

* `seed(db)` (demo mode, `db:seed-demo`, AI eval) builds the three fictional branches and then folds them with the very SQL of migration 0021, so the demo world is one centre and the migration is exercised on every cold start. `seed(db, { multiBranch: true })` / `createTestDb("multi")` keep the three-branch fixture for the unit tests that prove scope isolation still works.
* e2e tests that drove the switcher, pickers and branch columns were rewritten for the single-centre UI.
