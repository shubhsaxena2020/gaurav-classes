# Gaurav Classes exam demo

Use a private demo instance. Anyone who can reach the pilot can sign in as the sample owner. All fees, timings, staff other than Gaurav Sir, students and practice results are fictional. Never pay the sample UPI address.

## Run locally

With no database URL set, start a fresh PowerShell session in this worktree and run

```powershell
$env:DEMO_DATASET = "exam"
$env:DEMO_PILOT = "1"
npm run dev -- -H 127.0.0.1 -p 3314
```

Open [the pilot](http://127.0.0.1:3314/demo) once before presenting so the development server can compile and seed. PGlite data resets when the process restarts. Leaving out `DEMO_DATASET` keeps the existing school fixture. Without the exact flag `DEMO_PILOT=1`, the page returns 404 and both server actions refuse requests.

For a persistent demonstration use an **empty, migrated, disposable PostgreSQL database**. Point the existing migration URL at it, check that no higher-priority URL is set, and run `npm run db:seed-pitch` once. Precedence is `MIGRATE_DATABASE_URL`, `POSTGRES_URL_NON_POOLING`, `DATABASE_URL`, then `POSTGRES_URL`. The transaction refuses existing users, centres or programmes. A second invocation fails without changing data. Point the app at that same database with `DATABASE_URL` and enable the pilot only on the private instance. The dataset flag never writes to PostgreSQL. Use a fresh database for another day so the sample dates and practice windows are current.

## Two-minute walkthrough

1. Choose **Owner** on `/demo`. Use **Open dashboard** to get a second tab. Select **Bring the centre to life** on the first tab and keep it open. Stay signed in as owner in that browser profile throughout the run.
2. At the start, Aditi Tiwari pays ₹500 in cash. Open Fees → Payments to see the new GC receipt. Around 40 seconds, the Bank PO Morning sheet is saved. At 80 seconds an SSC CHSL Evening application appears in Admissions. At 120 seconds a classmate submits SSC timed practice. Open Tests to see the submission. Refresh views without live updates.
3. Return to `/demo` to switch roles. Front desk can review the request. The Maths teacher can open Attendance and Tests. Aditi has a separate open test, earlier results, homework and revision sheets. Her parent Sunita can review attendance, progress, the same fee statement and a leave request. Use separate browser profiles for simultaneous logins.
4. Turn off `DEMO_PILOT` and restart after the pitch. The demo uses the existing shared demo password. Discard the sample database before real use.

## Changes to the screens

- Owner replaces the old role label. Existing permission keys and stored roles are unchanged.
- Student and admission forms, imports, list and detail views, approval previews, receipts and assistant cards use exam or level and institution wording. Timetable and attendance still use “class” for a teaching session.
- Sign-in, programme, batch, fee plan, certificate, generator and assistant examples use exam preparation. Sample labels appear in staff and family headers and beside sample batches on registration.
- Student and dues search fields have room on a phone. Dashboard tile headings wrap. Attendance alerts distinguish the batch percentage from the number of students below the threshold. Requests include certificates and attendance changes. The audit log labels attendance saves.
- Receipts mark the sample UPI code and printed copy as “Do not pay”. The assistant leaves room for the phone navigation bar and the amount on a receipt. Practice assignments and comments vary by batch. Open papers include classmates’ submissions. The wins form uses an SSC example, sample wins stay inside the centre, and the public results page requests no indexing during the demo.

Sample catalogue and logins are in `src/db/exam-config.ts`, the original practice items in `src/db/exam-questions.ts`, and the seed in `seed-exam.ts` and `exam-history.ts`. Run `npm test -- tests/unit/exam.test.ts` for the isolated PGlite checks.
