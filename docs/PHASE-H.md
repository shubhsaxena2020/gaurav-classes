# PHASE-H: leave, correction, certificate and complaint requests

Built 3 Dec 2026 from `docs/ERP-STUDY.md` sections 1 (Attendance requests, Student life) and 5 (row H). Phases A to G (`PHASE-AB.md`, `PHASE-D.md`, `PHASE-E.md`, `PHASE-C.md`, `PHASE-F.md`, `PHASE-G.md`) are on `main` but **not deployed or migrated on the live database**; this phase is local only too: nothing here was deployed, no migration ran against any non-localhost database, no Vercel setting was touched. Read "Deploy order" before applying anything. Numbers at 10,000 students: `docs/SCALE-H.md`.

## What shipped

| Item | What it does |
|---|---|
| Four kinds of request, one table | `service_requests` (migration 0013) holds **leave** (date range, leave or medical, reason, optional note), **attendance correction** (a marked class of the last 30 days, the mark asked for, reason), **certificate** (bonafide, attendance, fee-paid, optional purpose) and **complaint** (category, text). One inbox, one decision path, one concurrency guard. Status: pending, approved, rejected, withdrawn, closed (a complaint is "open" until it is answered and "closed"; an approved certificate reads "Issued"). |
| Who may ask | A **student** only for themselves. A **parent** only for a child linked to them: the child id in the form is checked through `viewerContext`, the same gate every family screen uses, so another family's child (or a missing one) is refused with nothing written. Staff cannot send requests. A login can have 20 requests waiting at once. |
| Student and parent screen | `/requests` (a plain page, **no JavaScript needed**): four collapsible forms, "Your requests" with status, the decision and note, a **Withdraw** button while pending, and an "Open certificate" link once issued. Every form is a plain `POST` to `/api/requests/create`, `/withdraw`; the answer is a `303` back with a green or red message. `/home` (still zero client JavaScript) links to it ("Leave and requests"). A parent with several children switches child exactly as on the other parent pages. |
| Approval inbox | `/approvals` (side menu "Requests", with a waiting-count badge): Waiting / Decided, filtered by kind, keyset-paged (waiting oldest first, decided newest first). `/approvals/<id>` shows the request, what it would change, and the decision form (approve or reject with a note; a complaint is answered and closed). Decisions are plain form posts to `/api/requests/decide`. |
| Who sees and decides what | **Owner**: everything. **Branch admin**: requests of their branches. **Teacher**: leave requests of students actively enrolled in one of **their** batches, and correction requests for a class of one of their batches; never certificates or complaints. A request outside the caller's reach is "not found" (never "forbidden"), so ids cannot be probed. Students and parents have no approval pages (routes, queries and the decide endpoint all refuse). |
| Approve / reject | **Reject and "close" need a note** (the requester reads it); an approval note is optional. Everything, including the audit row and the message to the requester, happens in **one transaction behind one conditional UPDATE** (`... where status = 'pending'`): two approvers deciding at once cannot both win. The loser waits for the winner's row lock, finds nothing pending and is told "already decided or withdrawn". A withdrawal races a decision the same way (tested). |
| Approved leave | Changes attendance **in the same transaction** as the decision (rules below), then rebuilds `attendance_monthly` for every touched batch-month. |
| Approved correction | Changes exactly that student's mark on exactly that sheet (a request for "present" deletes the exception row; any other code is upserted), then rebuilds that batch-month. Nobody else's mark and no other class changes. |
| Certificates | A request is approved ("Issue certificate") by an admin of the branch or the owner. Approving freezes the certificate's content (name, class, batches, branch address; for **attendance**: classes, attended, percent from the summary; for **fee-paid**: fee total, received, balance) into the request's `result`, so a printout never changes later. `GET /api/requests/<id>/certificate` is a **standalone, script-free page** (print or "Save as PDF" from the browser; a print stylesheet hides the hint) readable only by the person who asked and by admins of that branch, only once approved. Everyone else gets 404. |
| Complaints | Visible to admins of the student's branch and the owner only. An admin writes a reply and closes it ("Reply and close"); the family reads the reply on `/requests` and in the inbox. |
| Notifications (phases E and F) | A **new request** writes one event in the creating transaction with one row for each admin of the branch and the owner (new role `admin`), and one for each teacher who may decide it (leave: teachers of the student's active batches; correction: teachers of the class's batch; certificate and complaint: no teacher rows). The message carries the kind, the student, the dates and no complaint text. A **decision** writes one event with one row for the requester only (labelled with the child for a parent), with the decision and the note. Both ride the phase F push job when VAPID keys exist. These events never appear in "Sent notices" (the staff WhatsApp lists exclude them). **Admins now have an inbox** (`inbox.view` includes them; it was teachers, students and parents), which is how they hear about requests; they can turn on phone alerts there too. |
| Audit | `service.create`, `service.approve`, `service.reject`, `service.close`, `service.withdraw`, each with ids and counts (kind, student id, how many classes changed), **never names, reasons or complaint text**. A decision's audit row is written inside the deciding transaction: if the decision rolls back so does its audit row, and a decision cannot exist without one. |

## What approved leave does to attendance (one place)

A leave covers the dates `from`..`to` (at most 31 days; it may start up to 30 days back and end up to 180 days ahead) for **every batch the student is actively enrolled in**. Classes are looked at one by one:

| The class in the range is... | What approving does | Why |
|---|---|---|
| Already marked **absent** | The mark becomes **leave** or **medical** (the type the family asked for). | That is the point of a retrospective leave, and excused days do not lower the percentage. |
| Already marked **present** or **late** | **Left as it is.** | The student was there. The record of what happened is not rewritten, and present and leave count the same anyway. |
| Already marked **leave** or **medical** | Left as it is (a medical mark is not downgraded to leave). | Already excused. |
| **Not marked yet** (a future class, or a past class nobody has marked), or **not generated yet** | Nothing to change now; the student is **pre-marked** for that date (`attendance_premarks`). The mark page for that class starts them as leave or medical, so the teacher sees it and saves it. | "Future classes pre-marked so the teacher sees it when marking." Until a sheet is saved nothing is counted. |
| **Cancelled** or **moved away** | Nothing: such a class never has a sheet and never counts, so the leave has no effect on it. It is counted in the result ("N cancelled or moved classes need nothing"). If the class is later restored and held, the day's pre-mark applies to it like any other unmarked class. | Phase D's rule: cancelled classes are not in the denominator. |
| A class the teacher saves **after** the approval | A student saved as **absent** who has an approved leave for that date is **recorded as the leave** instead; saved as present or late stays that. | The order of "teacher saves" and "admin approves" cannot matter: tested on real Postgres with the two racing. |

An approved leave is **not reversible from the request** (nothing "revokes" it): an admin who approved by mistake edits the sheet like any other mark, and a pre-mark for a day can be overridden by saving the student as **present** (a saved sheet is the truth; only "absent" is turned into leave). The reason for these asymmetries is that the percentage rule never counts excused days against a student, so the safe direction of an error is "too much leave".

Two more rules, both from phase D's edit window: **a teacher cannot approve a request that would change a sheet older than 7 days** (the approval is refused, **rolled back completely** and stays waiting; an admin decides it). A teacher may approve a leave of a student in one of their batches even when it also covers that student's classes in another teacher's batch: leave is about the student, not the batch.

The summary and the sheets cannot disagree: every change goes through the same `rebuildMonthly` the mark page uses, in the deciding transaction. `rebuildMonthly` now also takes a per-batch-month advisory lock (after the per-class lock everywhere, so no deadlock), because a decision and a saved sheet can rebuild the same month.

## The rules for corrections

A student or parent can ask for a correction only for a **counted class of the last 30 days that the student was on the roster for**, and only for a code **different** from the one it holds now. One correction can be waiting per student and class (a partial unique index, so a double click or two parents asking at once leave one request; tested with six at once on real Postgres). If the mark changed between the request and the decision, approving still sets the **asked-for** mark and the result records what it was.

## Decisions worth knowing

- **One table for four kinds**, not four tables: the inbox, the sidebar badge, the decision guard, the audit and the notification code are written once. The cost is a few columns a kind does not use.
- **Leave applies to the student, not to a batch**, so a teacher of one batch can decide it. The alternative (a leave request per batch) would make a parent send the same request three times.
- **Plain form posts, not server actions**, for every student and parent action: the pages work with JavaScript off, like `/home`. The `back` field is checked as a same-site path, the request must be same-origin, and the answer text travels in the query string and is shown escaped (it can only ever show plain text on our own page).
- **The certificate is frozen when approved**, not generated live: an attendance certificate printed in January must say what it said in December.
- **Admins get an inbox** (and with it `/inbox/alerts`) rather than a second notification surface. This closes an open item of phase E ("Admins have no inbox"). The sidebar badge counts what the caller can decide, independently of notifications.
- **Counts the percentage rule needs no change**: leave and medical already counted as attended (phase D). What changed is how many marks are leave.

## Migration 0013 (additive)

New: enums `service_request_kind`, `service_request_status`; tables `service_requests` (with indexes: waiting requests in arrival order, branch + status, requester, student, batch, and the one-open-correction unique index) and `attendance_premarks`; new values `request_new` and `request_decided` on enum `notification_kind` and `admin` on enum `notification_role`. Nothing is dropped, renamed or changed, nothing is backfilled. **`ALTER TYPE ... ADD VALUE` inside a migration transaction needs PostgreSQL 12 or newer** (0009 already needs 15 for `NULLS NOT DISTINCT`, so nothing new is asked of the database). The old code keeps working on a migrated database (it never reads the new enum values; an old inbox page would show an unknown kind only if a request existed, and no request exists until the new code runs).

## Deploy order

This extends `docs/PHASE-G.md` (which extends F, C, E and D). Nothing below has been run against the live database; the owner (or someone with the production connection string) does it.

1. **Take a backup** (the Backup page, or `pg_dump`). Everything is additive, but it is the live data. The backup is schema-driven, so the two new tables are included automatically.
2. **Apply migrations 0006 to 0013 before the new code goes live**: `MIGRATE_DATABASE_URL=<non-pooling Supabase URL> npm run db:migrate` applies whatever is pending, in order (0006 A, 0007 B, 0008 D, 0009 E, 0010 C, 0011 F, 0012 G, **0013 H: `service_requests`, `attendance_premarks`, two notification enum values and a role**). All additive, so the code that is live now keeps working until step 4.
3. **Environment variables**: nothing new for H. Confirm the phase F ones are as PHASE-F says (`CRON_SECRET` mandatory; `VAPID_*` optional; with them, approvers and requesters get phone alerts for requests too).
4. **Deploy** (`vercel deploy --prod --yes`). **Do not deploy phase H code without migration 0013**: the side menu counts waiting requests on every staff page, the mark page reads `attendance_premarks` and `/inbox` reads the new enum values, so every staff attendance page would fail.
5. Catch up stragglers for phase D as in PHASE-F step 5 (only if someone marked attendance with the old code in between).
6. **Live checks.** The phase D, E, C, F and G lists first. Then phase H:
   1. As a **student** (a real or demo login) open `/home`: the "Leave and requests" link is there. Open it, send a leave request for tomorrow ("Sample request, please ignore"). It shows under "Your requests" as Pending.
   2. As the **teacher of that student's batch**: the side menu has **Requests** with a badge of 1, and the inbox has a "Request" item. Open the request: the page says what approving will do. **Reject** it without a note: refused. Reject with a note. As the student, `/requests` shows Rejected with the note, and the inbox has the reply. Check the student's attendance percentage did not move.
   3. Send another, approve it as the **branch admin**. Open the mark page for that class tomorrow (or a past one with the student marked absent): the student starts as **Leave**. Check **Attendance > monthly report** after saving.
   4. As a **parent** of two children, send a request for each (child switcher at the top of `/requests`); try the other child's request list: each child's requests carry the child's name.
   5. Send a **bonafide certificate** request, issue it as a branch admin, open the certificate as the student, print preview, confirm the branch address and today's date. Another student's login opening the same link gets "Not found".
   6. Send a **complaint** as a parent: the teacher's side menu shows no new request; the branch admin's does. Reply and close it; the parent reads the reply.
   7. As the **other branch's admin**, open the first request's address: "not found".
   8. As the owner, open **Audit log**: `Request sent`, `Request approved`, `Request not approved`, `Complaint answered and closed`, with counts and no names or reasons.
   9. Delete nothing: requests are records. Withdraw or close your test requests; mark the test student's sample day back to present if you used a real student.
7. **Tell the families**: the link on `/home`, what a leave request does, and that the reply comes to the inbox.

Rollback: redeploy the previous code. The two new tables and the enum values stay (unused, harmless); old code never writes to them. Approved leave already applied stays applied (the sheets were really changed); the pre-marks are inert without the new code.

## Tests

See the numbers in the "Tests" table at the end of this file.

New `tests/unit/phase-h.test.ts` (26): a student asks only for themselves (a forged child id is ignored), a parent only for their own child (another family's child, a missing child, an unlinked child and staff all refused, nothing written); leave validation (real dates, order, 30 days back, 31 days long, kind, reason length); the 20-open-requests cap; **approved leave by rule** (absent to medical, present and late stay, a cancelled class skipped, the percentage and the summary follow, another student's absence untouched, the summary equals a recomputation); pre-marks and the mark page starting the student as medical, a saved sheet winning, and "absent" saved over an approved leave becoming the leave; existing leave stays; leave over only cancelled classes changes no count; two overlapping approvals; **reject needs a note and changes nothing** (marks, summary, pre-marks), audited, no reason text in the audit; **withdraw** (only the requester, only while pending, never approvable afterwards); a second decision refused; correction (offered classes, exactly one mark changes and the summary follows, go to leave/medical/late, refusals: no-op, duplicate, old class, someone else's class, bad code; ask again after a decision); the 7-day teacher window with full rollback; certificates (frozen snapshot, who can read it, rejected never readable, bonafide and fee-paid content); complaints (admin only, reply visible, teacher never sees it); **branch and batch isolation** (branch admin, other branch's admin, the owner, a teacher of the batch, a teacher of another batch, students and parents, the badge count); queue filters and a stable cursor, tampered cursor; **notifications** (a new request tells the batch teacher, the branch's admins and the owner, not the requester and not another branch's admin, and stays out of Sent notices; a decision tells the requester only, labelled with the child); routes. `tests/unit/pg-concurrency.test.ts` gains one real-Postgres test: ten deciders (owner, branch admin, teacher; approve and reject mixed) race for one request three times: exactly one fulfilled, one audit row, one message, and the effect matches the single decision; approve racing withdraw; approve racing `saveSheet` for the same class (the student ends on leave and the summary equals the sheets in all four rounds); six simultaneous duplicate corrections leave one. `tests/e2e/phaseh.spec.ts` (6, JavaScript switched off for the family side): leave end to end with the teacher, withdraw, reject needs a note, a parent forging another family's child and another branch's admin getting 404, correction, certificate (HTML has no script, another login gets 404), the home link and the admin inbox.

## Open items

- **Certificates cannot be uploaded** (the ERP-STUDY wording was "upload/print"): only the generated page. A staff PDF upload would need file storage per request; not built. The page prints cleanly, which is what the centre's forms need.
- **No "revoke an approved leave"** and no way to see which approved leave caused a leave mark except the request's own `result` and the audit row. A mistaken approval is fixed by editing the sheet.
- **`attendance_premarks` rows are never purged** (at most 31 per request, a few thousand a year). A retention job in phase F's queue could drop them once the day is older than a year.
- **A leave request is for all of the student's batches**, even if the family only means one (for example a missed evening batch). Per-batch leave was not asked for.
- **Complaints have no "reply without closing" and no reopen**; a closed complaint is final, the family sends a new one.
- **Withdrawing does not tell the approvers** (the pending badge simply drops). A withdrawn request's earlier notification stays in their inbox.
- **Nobody is told when a request has waited long** (no reminder or escalation). The Waiting list is oldest first, which is the nudge.
- **Requester names on a request are stored as typed at the time** (`requested_by_name`); a renamed parent shows the old name on old requests, as `audit_log` does.
- **Error and success messages travel in the URL** (plain text, shown escaped). Someone can craft a link whose text says something misleading on our own page; there is no markup or link possible in it, so the exposure is wording only.
- Phase D, E, F and G open items stand, except "Admins have no inbox" (phase E), which this phase closes.

## Tests

| Suite | Result |
|---|---|
| Unit, PGlite (`npm test`) | 445 passed, 16 skipped (the 16 are the real-Postgres-only tests) |
| Unit with real Postgres 16 (`TEST_PG_URL`, local Docker, removed afterwards) | 461 passed, 0 skipped |
| e2e, local production build, 1 worker | 95 passed, 17 skipped (existing), desktop and mobile projects |
| `tsc --noEmit` | clean |
