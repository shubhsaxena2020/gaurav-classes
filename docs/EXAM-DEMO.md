# Gaurav Classes exam demo

Use an isolated demo instance. Anyone with the access code can sign in as the sample owner and read saved centre-plan answers. Keep it private. All fees, timings, staff other than Gaurav Sir, students and practice results are fictional. Never pay the sample UPI address.

## Run locally

With no database URL set, start a fresh PowerShell session in this worktree and run

```powershell
$env:DEMO_DATASET = "exam"
$env:DEMO_PILOT = "1"
$env:DEMO_CODE = Read-Host "Private access code"
npm run dev -- -H 127.0.0.1 -p 3316
```

Open [the pilot](http://127.0.0.1:3316/demo) and enter the code once before presenting so the development server can compile and seed. PGlite data resets when the process restarts. Leaving out `DEMO_DATASET` keeps the existing school fixture. The pilot requires both `DEMO_PILOT=1` and a nonblank `DEMO_CODE`. Each address gets five attempts per ten minutes. The signed access cookie lasts seven days, including after sign-out. Use separate browser profiles for different people. While the flag is on, the sample password also requires that cookie. Use a strong `AUTH_SECRET` in production.

For a persistent demonstration use an **empty, migrated, disposable PostgreSQL database**. Point the existing migration URL at it, check that no higher-priority URL is set, and run `npm run db:seed-pitch` once. Precedence is `MIGRATE_DATABASE_URL`, `POSTGRES_URL_NON_POOLING`, `DATABASE_URL`, then `POSTGRES_URL`. The script prepares the sales history in an isolated local database and inserts it in batches. The target transaction refuses existing users, centres or programmes. A second invocation fails without changing data. Point the app at that same database with `DATABASE_URL` and enable the pilot only on the private instance. The dataset flag never writes to PostgreSQL. Use **Refresh sample day** before presenting on another day.

To rehearse locally, set the same demo variables in a second PowerShell session, set `$env:PITCH = "1"` and `$env:E2E_BASE_URL = "http://127.0.0.1:3316"`, then run `npx playwright test pitch.spec.ts --project=desktop --workers=1`. This writes sample orders, a plan answer and pilot activity. Use only the local disposable exam instance.

## Two-minute walkthrough

1. Choose **Owner** on `/demo`. Use **Open dashboard** to get a second tab. Select **Bring the centre to life** on the first tab and keep it open. Stay signed in as owner in that browser profile throughout the run.
2. The pilot refreshes the sample classes and records Aditi Tiwari’s ₹500 cash payment. Look for the GC receipt in Fees → Payments. At 24-second intervals it saves Bank PO attendance, requests SSC CHSL admission, places a workbook order, confirms payment and issues the bill, then submits a classmate’s SSC practice set. **Refresh sample day** alone updates the class times and practice window without posting money or changing historical balances.
3. Return to `/demo` to switch roles. Front desk can review the request. The Maths teacher can open Attendance and Tests. Aditi has a separate open test, earlier results, homework and revision sheets. Her parent Sunita can review attendance, progress, the same fee statement and a leave request. Use separate browser profiles for simultaneous logins.
4. Copy the answers and take the instance offline before disabling the pilot. Disabling the flag also restores the shared sample password. Never leave that database publicly reachable. Discard the sample database before real use.

## Changes to the screens

- Owner replaces the old role label. Existing permission keys and stored roles are unchanged.
- Student and admission forms, imports, list and detail views, approval previews, receipts and assistant cards use exam or level and institution wording. Timetable and attendance still use “class” for a teaching session.
- Sign-in, programme, batch, fee plan, certificate, generator and assistant examples use exam preparation. Sample labels appear in staff and family headers and beside sample batches on registration.
- Student and dues search fields have room on a phone. Dashboard tile headings wrap. Attendance alerts distinguish the batch percentage from the number of students below the threshold. Requests include certificates and attendance changes. The audit log labels attendance saves.
- Receipts mark the sample UPI code and printed copy as “Do not pay”. The assistant leaves room for the phone navigation bar and the amount on a receipt. Practice assignments and comments vary by batch. Open papers include classmates’ submissions. The wins form uses an SSC example, sample wins stay inside the centre, and the public results page requests no indexing during the demo.

Sample catalogue and logins are in `src/db/exam-config.ts`, the original practice items in `src/db/exam-questions.ts`, and the seed in `seed-exam.ts` and `exam-history.ts`. Run `npm test -- tests/unit/exam.test.ts` for the isolated PGlite checks.
