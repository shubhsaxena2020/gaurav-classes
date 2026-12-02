# PHASE-G: CSV bulk import

Built 3 Dec 2026 from `docs/ERP-STUDY.md` sections 4.4 and 5 (row G). Phases A to F (`PHASE-AB.md`, `PHASE-D.md`, `PHASE-E.md`, `PHASE-C.md`, `PHASE-F.md`) are on `main` but **not deployed or migrated on the live database**; this phase is local only too: nothing here was deployed, no migration ran against any non-localhost database, and no Vercel setting was touched. Read "Deploy order" before applying anything. Numbers at 10,000 students: `docs/SCALE-G.md`.

## What shipped

| Item | What it does |
|---|---|
| Four imports | **Students and guardians**, **batches**, **enrolments**, **weekly timetable slots**. Each has a downloadable CSV template (header and two sample rows, UTF-8 with a BOM so Excel opens it), a column guide on the page, and a dry run before anything is saved. Page: `/imports` (admins only: owner and branch admins). |
| Flow | **Upload** (the file is read, every row checked against the same rules as the forms, every row stored with its verdict in `import_rows`) -> **dry run** (counts: will be added / already there / have a problem; a table of problems with spreadsheet row number, column and reason; the whole list downloadable as CSV with the row's own values so it can be fixed and uploaded again) -> **confirm** by an admin of that branch -> **chunked commit** with a progress bar -> **result** (added, re-enrolled, already there, not imported because of a problem in the file, refused while importing). Nothing but the staging tables is written before the confirm. |
| Real-world files | UTF-8 with or without a BOM, UTF-16 (Excel "Unicode Text"), Windows-1252 (Excel "CSV (Comma delimited)", with a warning that non-Latin names may not have survived), CR / LF / CRLF line ends, comma / semicolon / tab delimiters, quoted commas, doubled quotes and newlines inside quotes, trailing and in-between blank rows (a blank row still counts, so row numbers stay the spreadsheet's), header names in any case or punctuation and a few aliases (`Mobile Number`, `Student Name`, `Parent Phone`...), unknown columns ignored with a note, rows wider than the header reported. Phones: `+91`, `91`, spaces, dashes, brackets and a leading `0` are fine; Excel's `9.87654E+09` gets its own message ("format the column as Text"). Dates: `DD/MM/YYYY` (also `-` and `.`, one or two digits) and `YYYY-MM-DD`; two-digit years are refused as ambiguous. Times: `07:30`, `7:30`, `07:30:00`, `7:30 PM`. Days: `Mon`, `Monday`, `1` to `7`. |
| Limits (stated on the page) | **4 MB** per file (Vercel's request body limit is 4.5 MB), **10,000 rows** for students and enrolments, **1,000** for batches, **2,000** for the timetable. A file over a limit is refused with the number and the limit, before any row is read. |
| Chunked commit | `confirmImport` queues an `import.commit` job on the phase F queue (key `import:<id>`, so one per import). A chunk is **one transaction**: 500 students, 250 enrolments, 50 batches (or the whole file for a timetable). It first locks the import row (`for update skip locked`), so the browser, the cron and a retry never apply the same chunk; the caller that loses the lock reports "busy" and waits. The progress bar on the page asks the server to run chunks for up to 6 seconds at a time and shows rows done / total. If the page is closed or the function times out, the job (drained by the daily cron, by the next change, or by the owner's **Run jobs now** on the System page) continues from the rows still waiting. A chunk that throws is retried by the queue (5 attempts, growing delay); on the last attempt the import is marked **stopped** with the reason. |
| Audit | Every import writes `import.upload`, `import.confirm` and `import.done` (or `import.fail` / `import.cancel`) with the kind, row counts and byte size, **never names or phone numbers**. Batches created by an import also write the form's own `batch.create` row each. All show in the audit log with readable labels. |

## Natural keys (what "the same row" means)

A re-import of the same file finds each row already there and skips it. **Existing rows are never changed by an import** (not even when the file has a different school or guardian for them): an import only adds.

| Import | Key | Notes |
|---|---|---|
| Students | **branch + phone + name** (name compared ignoring case and repeated spaces) | Two brothers on one parent's phone are two students (different names) and both import; the dry run counts how many new students share a number with another student, as a note, because it can also be a typing mistake. The same phone and name twice **in one file** is a problem row ("same student and phone as row N"). The same phone and name in another branch is a different student. The key is not a database constraint (phone+name is not unique in the table; the student form also allows a second student on one phone), so two imports into one branch at the same moment are serialised by an advisory lock per branch. |
| Batches | **branch + batch name** (ignoring case) | A removed batch's name cannot be reused (the table's unique index includes removed rows): reported as a problem. |
| Enrolments | **student + batch** | The student is found by phone in the import's branch; `student_name` is needed only when several students share that phone. A student who is already actively enrolled is "already there". A student who left the batch (dropped or completed) is **re-enrolled**, exactly as the Enrol button does, and counted as "re-enrolled". |
| Timetable | **batch + day + start + end** | A row that matches an existing slot on those four values is "already there" even if room, teacher or subject differ (an import never edits a slot). |

## The rules are the forms' rules

The checks are the ones the forms make, written against data loaded once instead of one query per row, so 10,000 rows stay fast; a test per kind asserts that the import accepts exactly what the form accepts. The commit **re-checks against live data** under the same locks the forms take (a batch row lock for seats, the timetable advisory lock, the branch lock for students), so what the dry run saw can change before the commit and nothing is violated.

- **Students**: `clean()` of the student form (name at least 2 and at most 80, phone and guardian phone normalised to 10 digits), the form's length limits (guardian name 80, class 40, school 120).
- **Batches**: name 2 to 80, unique in the branch, programme must exist and be on, seats 1 to 500 (blank means 40), end date not before start date, teachers (`teacher_phones`, separated by `;` or `|`) must be active teachers of that branch, optional default fee plan of that branch. Created through `createBatch` itself, in a savepoint per batch.
- **Enrolments**: `enrolStudent`'s rules: same branch (batches are looked up by name inside the import's branch only), batch open, seats left (counted as the dry run goes, so row 41 of a 40-seat batch is a problem row; checked again at commit under the batch lock), not already enrolled. Optional `fee_plan`, `discount` (rupees) and `discount_reason` follow `applyFeePlanTx`: plan of this branch and switched on, discount not above the fee, a reason of 3+ characters when there is a discount. A fee plan cannot be set on an enrolment that already has payments (the row is refused at commit with that reason).
- **Timetable**: `addSlot`'s rules and the **same clash functions** (`findClashes` and `placementClashes`): batch, teacher (at any branch; another branch's class is never named) and room within the branch, touching times are fine, the teacher must be assigned to the batch, plus the one-off classes of the next four weeks. Rows are checked in file order and an accepted row occupies its time for the rows after it, so two rows of one file that clash with each other cannot both pass (the later one is the problem row, "row N of this file" named in the reason).
- **A timetable is all or nothing.** A timetable file with any problem row **cannot be confirmed** (the button is off and the page says why): fix it and upload again. The commit is one transaction under the timetable lock; if anything clashes at that moment (someone booked a clashing slot with the form after the dry run) the whole import stops, nothing is applied and the page says which row now clashes. Tested on a real Postgres by racing an import against the form: either all three slots go in and the form is refused, or the form wins and the import applies none.
- The other three kinds apply the good rows and skip the problem rows (the confirm button says "Import 9,850 good rows, skip 150"); the skipped rows are in the error list, and uploading the corrected file later adds only what is missing.

## Branch scoping and permissions

- Only **owner and branch admins** (`imports.manage`); teachers, students and parents get a redirect from the pages and a 403 from the download endpoints. Signed-out visitors go to the login.
- An import belongs to **one branch**, chosen when uploading (a branch admin's list contains only their own branch; the owner's contains all). `createImport` calls `assertBranch`; reading, confirming, cancelling, the error list and the progress call all filter by the caller's branches, so another branch's import is a 404 (not a 403, so its existence is not revealed). All rows go into that branch: there is no per-row branch column, so a file cannot smuggle rows into another branch.
- The commit runs as **the admin who confirmed** (their access is re-read when each chunk runs): if they were deactivated or lost the branch in between, the import stops with that reason and applies nothing more.

## Retention (staged rows hold names and phone numbers)

`import_jobs` rows (counts, who, when, chunk times: no personal data) stay. `import_rows` are removed **30 days after a finished import** (so the error list stays downloadable for a month) and **at once for a cancelled one**; an upload nobody confirmed for **7 days** is cancelled by the nightly job and its rows removed. Both rules are in `RETENTION` and run in the phase F daily job.

## Migration 0012 (additive)

New tables `import_jobs` (FKs to `branches` and `users`) and `import_rows` (primary key `(job_id, line)`, cascade from the job; index `(job_id, status, line)` for "the rows still waiting"). Nothing is dropped, renamed, changed or backfilled; no index on an existing table. The old code keeps working on a migrated database.

## Environment variables

None new. Importing needs the phase F job queue to exist (migration 0011), and `CRON_SECRET` (already required by phase F) for the daily drain that finishes an import whose page was closed.

## Deploy order

This extends `docs/PHASE-F.md` (which extends C, E and D). Nothing below has been run against the live database; the owner (or someone with the production connection string) does it.

1. **Take a backup** (the Backup page, or `pg_dump`). Everything is additive, but it is the live data.
2. **Apply migrations 0006 to 0012 before the new code goes live**: `MIGRATE_DATABASE_URL=<non-pooling Supabase URL> npm run db:migrate` applies whatever is pending, in order (0006 A, 0007 B, 0008 D, 0009 E, 0010 C, 0011 F, **0012 G: `import_jobs`, `import_rows`**). All additive, so the code that is live now keeps working until step 4.
3. **Environment variables**: nothing new for G. Confirm the phase F ones are as PHASE-F says (`CRON_SECRET` mandatory; `VAPID_*` optional).
4. **Deploy** (`vercel deploy --prod --yes`). **Do not deploy phase G code without migration 0012**: the new page and the nightly retention job read the new tables (the retention job would fail and, with it, the phase F clean-up).
5. Catch up stragglers for phase D as in PHASE-F step 5 (only if someone marked attendance with the old code in between).
6. **Live checks.** The phase D, E, C and F lists first. Then phase G, signed in as **a branch admin**:
   1. Open **Import from CSV** in the side menu. The four templates download and open in Excel with their column names.
   2. Make a file of five students with `Sample` names and **unused** phone numbers (or use the students template as is, after changing the phones). Upload it as Students: the page shows "Will be added 5" and "nothing has been saved". Check the **Students** page: they are not there yet.
   3. Confirm. The progress bar fills; the result says "Added 5". They appear on **Students**. Upload the **same file again**: "Already there 5", and the confirm button stays off.
   4. Put one row with a bad phone in a copy of the file: the page lists that row's number, the column and the reason; "Download the full list" gives a CSV.
   5. As that branch admin, check the branch list on the upload form shows only their branch; sign in as the other branch's admin and open the first import's address: it is "not found".
   6. As the owner, open **Audit log**: `CSV file uploaded for import`, `CSV import confirmed`, `CSV import finished`, with counts and no names.
   7. **Time the first real import**: the import's page keeps the time of every chunk. A 10,000-row file should take well under a minute on the live database (`docs/SCALE-G.md` has the estimate); if a chunk takes over 5 s, tell whoever maintains the system.
   8. Delete the five test students from the Students page (deactivate) afterwards.
7. **Importing the real centre**, in this order (each import looks things up in the one before): batches, then students, then enrolments, then the timetable. Use the owner's guide below.

Rollback: redeploy the previous code. The two new tables stay (unused, harmless). Rows already imported are ordinary students, batches, enrolments and slots and are removed the ordinary way; there is no "undo import" (the audit row and the import page tell you what was added, and a re-run adds nothing).

## Tests

| Suite | Result |
|---|---|
| Unit, PGlite (`npm test`) | 419 passed, 15 skipped (the real-Postgres ones). New: `tests/unit/import-csv.test.ts` (13: BOM, CRLF/CR/LF, delimiters, quoted commas and newlines, blank rows keep numbering, unclosed quote names its row, UTF-8/UTF-16/Windows-1252, every phone format, Excel scientific notation, DD/MM/YYYY and the dates it refuses, times, weekdays) and `tests/unit/phase-g.test.ts` (31: dry run reports row/column/reason and writes nothing; 1,203 rows in 3 chunks with timings; an import interrupted after one chunk resumes through the job queue; busy / already finished chunk does nothing; cancel; audit rows without personal data; file limits and messages; the import accepts exactly what the student form and `createBatch` accept; natural keys including "student made by the form counts"; enrolment seats at dry run and again at commit; closed batch, re-enrol of a dropped student, fee plan and discount rules; timetable clashes against existing slots and between rows, never revealing another branch; a clash after the dry run applies nothing; branch admins cannot import into, read, confirm or cancel another branch's import; teachers and students are refused; the confirming admin losing access stops the import; retention). |
| Unit with real Postgres 16 (`TEST_PG_URL`, local Docker, removed afterwards) | 434 passed, 0 skipped. New in `pg-concurrency.test.ts`: two imports of one 1,200-row file run by twelve runners at once leave exactly 1,200 students (created + skipped add up); six runners on one import apply every chunk once; an import and two Enrol clicks racing for the last seats of a 3-seat batch fill it with exactly 3; an import of three timetable slots racing a clashing form booking (three rounds): all three slots or none, never two. |
| e2e, local production build, 1 worker | Full run: 89 passed, 17 skipped (screenshot, live-only and push-on specs), 0 failed (was 85 passed before this phase). New `tests/e2e/phaseg.spec.ts` (4): the whole student flow in the browser (templates with BOM, dry run with row numbers, error CSV download, nothing saved before the confirm, progress to result, re-upload adds nothing and the button is off), a file with a missing column is refused with a message, a clashing timetable cannot be confirmed, branch isolation (404 for another branch's import and error list, one-branch picker) and permissions (teacher, student, parent, signed out). |
| `tsc --noEmit`, eslint | clean. |

One small fix outside the import code, found by running the whole suite repeatedly: `enqueueDailyJobs` created the daily retention job with `run_after` = the real clock, while the drain it is called with can use an earlier `now`, so `phase-f.test.ts` "the daily tick enqueues one retention job per day" failed about one run in three on a fast machine (the job was not yet due). It now sets `run_after` to the tick's own `now`. No behaviour change in production (both are the same instant).

## Decisions worth knowing

- **Staging table plus a dry run, rather than validating and inserting in one pass**: the owner sees exactly what will happen, the commit can be resumed after a timeout, and a bad file costs nothing. The price is the staging storage (about 700 bytes a row, 20 MB for three 10,000-row imports, purged after 30 days).
- **Existing rows are skipped, never updated.** An update path ("fix the school of 3,000 students by re-uploading") is a different feature with much sharper edges (silent overwrite of fixes made by hand since); the natural keys would also have to be unique constraints. Not built.
- **No per-row branch column and no auto-created programmes, teachers or fee plans.** One import = one branch (the upload form picks it); programmes, teachers and fee plans are looked up by name or phone and a missing one is a problem row. This keeps a branch admin's file from touching other branches or inventing structure.
- **Guardians are two columns on the student** (`guardian_name`, `guardian_phone`), because that is how the system stores them (the student form has the same two fields). A parent *login* is a separate thing (the student's page links one), not part of the import.
- **The browser drives the commit, the queue guarantees it.** The page calls a server action that applies chunks for 6 s per call, so a 10,000-row import shows live progress and finishes in seconds, but nothing depends on the page staying open.
- **The chunk is the unit of atomicity** for students, enrolments and batches (a failing chunk rolls back and is retried, rows that were applied before it stay). The **file** is the unit for a timetable.
- **A timetable of more than 2,000 rows** (a very large centre) needs splitting; the one-transaction commit under the global timetable lock must stay short for the forms.

## How to import your existing students (for the owner)

You need your student list in Excel or Google Sheets. Do this once per branch. Nothing is saved until you press the green button, and you can stop at any point.

1. **Download the template.** In the side menu open **Import from CSV**, press **Template** next to "Students and guardians". Open the file in Excel. The first row has the column names: do not change them. The next two rows are only examples: delete them.
2. **Fill it in**, one student per row. Only `name` and `phone` are needed; guardian name and phone, class and school are optional but useful. Copy and paste from your own sheet if it has the same information in another order. Phone numbers can have +91, spaces or a leading 0. If Excel shows a phone as `9.87654E+09`, select the column, format it as **Text**, and type the numbers again.
3. **Save as CSV**: File > Save As > **CSV UTF-8 (Comma delimited)**. (In Google Sheets: File > Download > Comma-separated values.)
4. **Upload.** Back on **Import from CSV**, choose "Students and guardians", choose the branch, choose your file and press **Upload and check**. This only checks the file.
5. **Read the report.** You see how many rows will be added, how many are already in the system (they are skipped), and how many have a problem. Each problem names the **row** (the same number you see in Excel, the column names row is row 1), the **column** and what is wrong. Press **Download the full list** to get the problems as a file you can open in Excel. Fix those rows in your original file and upload it again: students that are already in are skipped, so uploading the same file twice never makes duplicates.
6. **Press the green button** ("Import 3,200 rows"). A bar shows the progress; you can leave the page, the import finishes by itself. You get a count of added, skipped and refused rows at the end, and the people appear on the **Students** page.
7. **Then the rest**, in this order: **Batches** (needs your programmes to exist already), **Enrolments** (puts each student into a batch; it finds the student by phone and the batch by name), **Weekly timetable** (a timetable is imported all or nothing: if any class clashes with another, the whole file waits until you fix it).

Good to know: one file can have up to 10,000 students (a bigger centre uploads two files); the file can be up to 4 MB; two students may share a parent's phone number, but the same name and phone twice is treated as the same student; the uploaded rows are deleted from the system 30 days after the import (the students stay, of course).

## Open items

- **No update-by-import and no undo-import** (see Decisions). A mistake in an import is fixed the ordinary way, student by student.
- **No parent logins, fee payments or attendance history in an import.** Only the four kinds above (the ERP study scope for G). Opening balances for fee dues would be its own import.
- **Non-Latin names in a Windows-1252 CSV** cannot be recovered (Excel replaced them with `?` when saving); the page warns, and "CSV UTF-8" avoids it.
- **The commit time on the live database is estimated, not measured** (`docs/SCALE-G.md`).
- **The import page has no polling when JavaScript is off**: the import still finishes from the queue, but the page needs a reload to show it.
- **Phase A to F open items stand.** H to K are still open.
