# SCALE-G: CSV bulk import at 10,000 students

Measured 3 Dec 2026 on a **local** Postgres 16 (Docker container `gc-g-pg`, bound to 127.0.0.1 only, `--cpus=2`, removed afterwards) with the phase A seed (`scripts/seed-scale.ts`: 10,050 students over three branches, 245 batches, 13,507 enrolments, 988 weekly slots), so the duplicate check runs against a realistic table and not an empty one. `scripts/scale-timings-g.ts` refuses any host except localhost; nothing here touched the live database.

How it was measured: the script calls the same server functions the pages call (`createImport`, `confirmImport`, `runImportChunk`) through postgres.js with `max_pipeline: 1` (the production setting), a warm connection and no network. "Dry run" is everything the upload request does: read the file, parse it, check every row against the database, store every row with its verdict. "Commit" is the sum of the chunk transactions. The live database is Supabase in Mumbai behind the transaction pooler, so add the round-trip time to every statement (see "What this means on the live database").

Command: `SCALE_PG_URL=postgres://postgres:postgres@127.0.0.1:55436/gc_scale npx tsx scripts/scale-timings-g.ts`

## Students: 10,000 rows into Geeta Nagar (3,378 students already there)

File 802 KB (10,000 rows; every tenth phone as `+91 xxxxx xxxxx`, every tenth with a leading 0, every seventh name with a quoted comma).

| Step | Time |
|---|---|
| Upload, parse, check every row, store 10,000 rows (the dry run) | **855 ms** |
| Confirm (status change plus queueing the job) | 79 ms |
| Commit: 20 chunks of 500 rows | **2,862 ms** in total |
| Slowest chunk / median chunk | 172 ms / 142 ms |
| **Whole import, upload to last row** | **about 3.8 s** |

Time per chunk, in order (rows in ms): 160, 150, 146, 142, 144, 132, 128, 129, 136, 126, 127, 152, 152, 172, 142, 141, 135, 133, 143, 170 (each chunk is 500 rows, one transaction). The chunk time is flat from the first to the last: it does not grow with the number of rows already imported, because a chunk only looks at its own 500 phone numbers (one indexed `phone in (...)` lookup) and the rows still waiting (the `(job, status, line)` index).

Result: 10,000 created, 0 failed. Students in the branch: 3,378 before, 13,378 after. Process memory (RSS) rose from 134 MB to 243 MB while holding the 802 KB file, its 10,000 parsed rows and the existing-student key set; a serverless function with 1 GB has plenty of room.

## Re-importing the same file

Dry run **844 ms**: 0 new, 10,000 already there, 0 errors. The confirm is refused ("There is nothing new to import."). Students afterwards: 13,378, unchanged. (Parallel imports of the same file are in `tests/unit/pg-concurrency.test.ts`: two imports of one 1,200-row file run by twelve runners at once leave exactly 1,200 students.)

## A file with bad rows

10,000 rows of which 150 are wrong (empty name, missing or malformed phone): dry run **780 ms**, 9,850 new, 150 errors. The downloadable error report (300 lines, because a row can have two problems) builds in 19 ms and is 21 KB. It looks like this (row numbers are spreadsheet rows, the header is row 1, followed by the row's own values so the file can be corrected and uploaded again):

```
row,column,reason,name,phone,guardian_name,guardian_phone,class,school
2,name,Enter the student's name (at least 2 letters).,X,,,,,
2,phone,Enter the student's mobile number.,X,,,,,
69,name,Enter the student's name (at least 2 letters).,X,12345,,,,
```

## The other three kinds

| Import | Rows | Dry run | Commit | Chunks | Median chunk |
|---|---|---|---|---|---|
| Batches (500 seats each, 25 rows) | 25 | 66 ms | 620 ms | 1 | 620 ms (every batch goes through `createBatch`, with its audit row) |
| Enrolments (10,000 students into those 25 batches) | 10,000 | 1,073 ms | **4,854 ms** | 40 of 250 | 117 ms (slowest 220 ms) |
| Weekly timetable (25 batches x 8 slots) | 200 | 74 ms | 114 ms | 1 (one transaction for the file) | 114 ms |

Enrolments: 10,000 created, the 25 batches then hold exactly 10,000 active enrolments. A second timetable file with one clashing row and one good row: 1 new, 1 error; the confirm is refused ("A timetable is imported all or nothing") and the slot count stays 200.

## Storage

The staged rows are the only real cost: after all of the above, `import_rows` held 30,227 rows and takes **20 MB with its two indexes** (about 700 bytes a row: the row's values as JSON plus its verdict). Against the 500 MB free tier that is 4% for three 10,000-row imports. Retention (`docs/PHASE-G.md`) removes a finished import's rows after 30 days and an unconfirmed upload's after 7, so the table does not stay at this size.

## What this means on the live database

The measurements have no network in them. Per chunk the code makes about 12 statements (begin, lock the import row, load the confirming user, read the waiting rows, take the branch lock, look up existing students, insert, update the row statuses, count what is left, update the import, commit), and the dry run makes about 5 statements plus one insert per 1,000 rows. With a pooler round trip of 20 to 40 ms from the Mumbai function to Supabase, a chunk is roughly 0.3 to 0.6 s and a 10,000-student import roughly 6 to 12 s of commit plus 1 to 2 s for the upload request. These two numbers are an estimate from the statement count, not a measurement; the first real import on the live site will show the true figure on the import's own page (it records the time of every chunk).

The limits that matter on Vercel Hobby, and why the sizes are what they are:

- **Request body 4.5 MB**: the file limit is 4 MB. 10,000 student rows are about 0.8 MB, so the row limit (10,000) is reached long before the size limit.
- **Function time**: the upload request reads, checks and stores a file in about 1 s here (a few seconds on the live database); the commit is not one request, it is chunks. The browser asks the server to apply chunks for 6 seconds at a time while the page is open; the `import.commit` job (phase F queue) does the same from the daily cron or the next change if the page is closed. A chunk is one transaction of at most 500 rows, so a timeout in the middle loses at most one chunk, and the next caller continues from the rows still waiting.
- **Memory**: the whole file is held while it is checked (RSS +109 MB at 10,000 rows).
