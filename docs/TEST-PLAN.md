# TEST-PLAN

For the later rounds: an end-to-end test round, a bug hunt, and a comparison against other coaching-centre products. This says what exists, what to run, and what each round should look for. Known weak spots are in `KNOWN-RISKS.md`.

## 1. What is already automated

| Suite | Command | What it proves |
|---|---|---|
| Lint, types | `npm run lint`, `npm run typecheck` | Style, React purity rules, strict types |
| Unit and data-layer (Vitest, in-memory Postgres via PGlite) | `npm test` | Branch isolation for every table, role rules, money and fee logic, receipt numbers, attendance %, timetable clashes, content visibility, test scoring and windows, parent isolation, CSV import, AI guards, student logins, question and draft-test edits, cash reopen, keep-alive route, rate limits, backup export and restore, first-admin script |
| Real-Postgres races | `TEST_PG_URL=postgres://... npm test` (CI sets it) | Receipt numbers unique and gap-free under parallel requests, no over-payment, seats, cash-close vs payment |
| Migrations | `npm run db:migrate` against an empty Postgres (CI) | The SQL applies on a real server |
| End to end (Playwright, 1 worker, production build, demo data) | `npm run test:e2e` | Whole flows through the browser, role gating, phone-width layout (360 px), zero-JavaScript home, PWA, accessibility scans |
| Accessibility | in `tests/e2e/phase10.spec.ts` ("accessibility (axe)") | axe-core WCAG 2.0/2.1 A and AA rules on the main public, staff, student and parent screens: zero serious or critical violations |
| Performance | `node scripts/lighthouse-student-home.mjs <url> 3` | Student home Lighthouse mobile performance (median 97 at last measure) |

Screenshots of every phase live in `docs/screenshots/` (`SHOTS=1 npx playwright test screenshots`).

Run heavy suites at BelowNormal priority and with 1 Playwright worker on the main laptop.

## 2. Round A: end-to-end pass (human or agent, against a fresh deploy)

Use the demo logins in the README. Do each flow twice: once as the happy path, once with a deliberate mistake. Record a pass or a short note for each line.

**Owner (9000000001)**
1. Sign in; dashboard shows all branches; switch branch and check numbers change.
2. Create a branch with a UPI ID; create a branch admin and a teacher; reset a password; deactivate and reactivate.
3. Programmes and subjects: add, remove.
4. Backup: download the zip, open `manifest.json`, confirm no password hashes in `data/users.json`; try the same URL as a branch admin (must be refused).
5. Fees > Daily cash close: close a day, reopen it with a reason, check the audit log row, close again.
6. Audit log: every action above appears, with no phone numbers or passwords.

**Branch admin (9000000002)**
1. Public form `/register` (signed out) > Admissions > Approve and enrol > open the student > create the student login > sign in as that student in another browser.
2. Duplicate phone: submit a second request with the same number; the inbox warns; link to the existing student.
3. Student page: edit, change the phone (the sign-in number follows), drop an enrolment, link a parent login.
4. Fees: assign a plan with a discount and a reason; collect part payment by cash and UPI; try to overpay (refused); print the receipt; refund; check dues and the WhatsApp reminder link.
5. Cannot see or open anything of the other branch (try the other branch's student and receipt URLs).
6. Reports: each tab, CSV export opens in a spreadsheet, cells starting with `=` are defused.

**Teacher (9000000011)**
1. Attendance: mark a batch of 30+ students from a phone, under 30 seconds; correct yesterday; try 10 days ago (refused for a teacher).
2. Content: add a chapter, a YouTube video, a PDF (try a renamed `.exe`: refused), schedule an item for later, unpublish.
3. Question bank: add each question type, edit one, CSV import with a deliberately bad row (nothing imported, line numbers shown).
4. Test: build from the bank, edit the draft, publish, confirm a published test cannot be edited, publish results only after the window closes.
5. Notes: review a student's shared note (approve, reject).
6. Cannot touch a batch they do not teach.

**Student (9000000021 or one you created)**
1. `/home` works with JavaScript disabled; installable app; offline page when the network is off.
2. Watch a video: the watermark with the student's name is on top; open a PDF through the signed link; try the link again after 10 minutes (expired) and as another student (refused).
3. Take a timed test: answers autosave, reload mid-test keeps them, submit needs a second tap, no second attempt; let the clock run out on another test (auto-submit); no marks or answers until the teacher publishes results.
4. Fees, attendance, notes upload (PDF, PNG, JPG ok; renamed exe refused; over 3 MB refused).

**Parent (9000000031)**
1. Only the linked child's attendance, fees and published results; switch child if two are linked; tamper with the child cookie (must not show another child).

**Cross-cutting**
- Every screen at 360 px: no sideways scrolling, tap targets usable.
- Keyboard only: reach every control, visible focus, forms submit with Enter.
- Wrong inputs on every form keep what was typed and show a plain-language message.
- Sign out everywhere: after a password reset the old session stops working.

## 3. Round B: bug hunt (adversarial)

Things the automated suites do not try hard enough. Time-box each to 20-30 minutes.

| Area | Ideas |
|---|---|
| Isolation | Swap ids in URLs and form posts (student, batch, enrolment, receipt, test, attempt, note, question) across branches and roles; the answer must be 404 or forbidden, never data |
| Concurrency | Two admins collect the same last rupee; two students take the last seat; submit and auto-submit racing; two tabs editing the same draft test; reopen a cash day while a payment is being recorded |
| Time | Tests around midnight India time, windows crossing a day, daylight-free but timezone-sensitive date inputs, clock skew between browser and server on the timer |
| Input | Very long names, emoji, RTL text, quotes and `<script>` in every text field and CSV; numbers like `1,50,000`, `0.25`, `1e3`, negative amounts; huge CSVs and question text at the limits (200 KB CSV, 500 rows, 100 questions per test) |
| Auth | Lockout counters, rate-limit windows, session cookie replay after logout or password reset, `next=` open redirect attempts on sign-in, same-origin checks on plain POST routes |
| Files | PDFs with a wrong extension, polyglot files, zero-byte files, 3 MB boundary, duplicate names, a signed link shared to another account |
| Backup | Restore into a non-empty database (must refuse), a truncated or edited zip (checksum error), restore then compare totals of payments, dues and attendance |
| Rate limits | Burst the public form, sign-in, uploads and file-open routes from one address and from several; confirm the message is readable and recovery happens |
| Demo vs real | Everything above again against a real Postgres (CI uses one for races and migrations only); the in-memory demo database hides some Postgres behaviours |

Report each bug with: role, URL, steps, expected, actual, and whether data from another branch or user was exposed (that is always severity one).

## 4. Round C: comparison with other products

Compare against two or three products a Kanpur coaching centre would realistically use or be pitched (for example a generic institute ERP, a Teachmint or Classplus style app, a Google Classroom plus spreadsheet setup). Score each 0-3 on the lines below and note what is better, worse or missing in Gaurav Classes.

1. Admission to first class: steps and minutes for the front desk.
2. Fee handling: part payments, receipts, dues chase, daily cash close, refunds, GST, audit trail.
3. Attendance on a phone: taps to mark 40 students; parent visibility.
4. Content and video protection: what stops a link being shared; offline use.
5. Tests: question types, negative marking, ranks, analysis, result timing, import.
6. Parent experience: what a parent sees without being taught.
7. Branch and role separation: can one branch see another's money or students.
8. Data ownership: export, backup, restore, leaving the product.
9. Cost at 500 and at 2,000 students, and the free-tier ceilings (500 MB database, 10 GB R2).
10. Reliability on a slow phone: first load, installability, behaviour with no network.
11. Language: English-only is a decision; note how much it hurts for parents.
12. Things this product intentionally does not do (payment gateway, native apps, doubt assistant, web push, WhatsApp API).

## 5. Exit criteria for the later rounds

- No cross-branch or cross-user data exposure found, or each one fixed with a regression test.
- Full unit suite and full Playwright suite green locally and in CI on the final commit.
- Axe: zero serious or critical on the covered screens; new screens added to the scan list in `phase10.spec.ts`.
- A restore from a fresh backup into an empty real Postgres succeeds and the totals match.
- `KNOWN-RISKS.md` reviewed: every open item either accepted by the owner in writing or scheduled.
