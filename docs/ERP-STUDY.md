# ERP study: what a real college ERP teaches Gaurav Classes

Date: 2026-12-02. Method: read-only walk through the student side of a working college ERP (a classic server-rendered, DataTables-style ASP.NET app used by a few thousand students), plus a read of this repo's SPEC, BUILD-PLAN and README. Nothing was submitted or changed; no personal data, marks or fee amounts are recorded here. Screenshots, if any, live only in the git-ignored `.private/` folder.

What I could not see from the student view: how staff create a substitution, whether the timetable shows cancelled or swapped classes (the week I looked at was empty because the exam period had just ended), and any push or SMS behaviour. Statements about those are marked "not observed".

---

## 1. ERP module inventory

| Module | What it does | Good | Weak |
|---|---|---|---|
| Login and account | One login for roll number plus password; separate flows for new registration, forgot/change password, and a distinct "create parent login". Banner says all passwords expired and must be changed. | Parent login is a first-class concept, not an afterthought. | No visible 2FA or "remember device"; forced global password expiry is annoying and the page text is stale. |
| Home / notices | Landing page is a notice board: ~18 recent notices, each a PDF link (exam rules, bus routes, holidays, scholarship deadlines, debarred/dues lists). Tabs: institute, helpline. Side links: Academic Plan, Paper Pattern, Exam Calendar, Coordinator List, Guidebook, Archive. | Single place for every circular; archive exists; coordinator list tells you who to call. | Notices are PDFs, not structured: no search, no tags, no targeting by class/section, no read receipts, no push. Titles do all the work. A hostel notice and an exam notice look identical. |
| Dashboard ("My Account") | Widgets: attendance summary (total lectures, present, absent, percent with and without a "PF" adjustment), inbox count, documents count, job inbox, profile card (roll no, section, contact), fee shortcuts, "Today's class" grid, quick links (notes, library, feedback, marks, achievements, requests), a rotating vision/mission banner. | Attendance percentage is on the first screen, with the exact formula printed. Requests are grouped under one heading. | Overloaded: ~40 tiles and links on one page, many duplicates (library appears 4 times). Personal address and phone sit on the dashboard in plain view. Hard to find the one thing you came for. |
| Timetable | "My TimeTable": a week grid, rows Monday-Saturday, columns are numbered periods 1st to 9th with explicit clock times (period lengths of 45-55 min, a lunch gap, then afternoon periods). A **Change Date** date picker jumps the grid to another week and shows a "Date is Successfully Changed" toast. A "Today's class" grid also sits on the dashboard. | Period numbering plus clock times is clear; date picker lets you look at any week, including next week; same data on the dashboard. | The empty week gave no message (just a blank grid), so "no classes" and "nothing loaded" look the same. No legend, no sign of changes, cancelled or swapped classes in what I saw (not observed either way). No calendar export, no list view, no "next class" countdown. |
| Attendance | Period-level detail per date: one row per day with P-1..P-9 cells holding P / ABS / O (other-activity attendance) / M (medical). Totals up top: total lectures, absent + OAA, O.A. attendance, medical leave, percentage with and without an adjustment bucket. Formula shown: 100 - ((absent - OAA) / total) * 100. Also a **semester-wise percentage** page and a **biometric attendance** page. | Period-level truth. Codes cover on-duty/activity and medical, so a fair percentage can be computed. Formula transparency builds trust. Export to Copy/CSV/Excel/PDF/Print on every table. Only exception days are listed (days with a 100% present record are omitted), which keeps the list short. | Only past attendance, no warning at a threshold, no "how many classes can I still miss" calculator, no per-subject percentage on this screen. |
| Attendance requests | Separate flows: Student Attendance Request (correction), Student Medical Request, "Delegation" (on-duty), Day-scholar gate pass. Counts shown as badges on the dashboard. | Corrections go through a request, with status, instead of a phone call. Medical and on-duty are distinct. | Request pages are buried behind badge tiles; the Attendance Request URL redirected me back to the dashboard when opened directly (route depends on dashboard state). |
| Lecture/session feedback | "Session Feedback": rate a class, only within 48 hours of the faculty marking attendance for it. | Smart rule: feedback is tied to a real, attended session and expires. Also a general Student Feedback and "My Comments / Advice". | None noted; it is the best-designed rule I saw. |
| Notes / study material | "Download Notes": a table of faculty-uploaded files with faculty name, subject code, description, upload date, sorted newest first. Also curated interview-question PDFs, video tutorials, study material hub. | Per-subject, dated, attributable to the faculty member. | Many descriptions are just "." or ","; subject shown only as a code; items from two years ago sit beside current ones; no chapter/unit structure, no search by topic, no progress. This is exactly what a coaching content library should not be. |
| Assignments | "Lab Assignments": rows with section, subject code, number, end date, status, action. An expired assignment shows "Blocked". | Deadline enforcement is automatic. | Nothing for theory assignments; no submission-status colouring; no reminder before the deadline. |
| Online tests | "Online Exam / Online Training": a results table with test name, marks per question, negative marks, marks out of, percentage, and a View button to review. Test names carry a date and class code. Tests are MCQ, sectioned (Section A/B), used for class tests, assignments and exam-prep. | Review of attempted tests is available; negative marking supported; per-test percentage. | No rank, no topic analysis, no trend chart over time, no comparison with class average. Cryptic test names. |
| Exams | Exam Calendar (CT I, CT II, university exam; empty when I looked), Paper Pattern, Academic Plan (semester calendar with dates for assignments, class tests, final exam, and a syllabus coverage rule), a debarred/dues list issued as a PDF notice, "UFM cases" notices. "My Marks" tile on the dashboard. | Academic Plan states syllabus-coverage deadlines per exam, which is great planning information. | Exam Calendar was empty; plan page heading carried a wrong, older year; debarment lists as PDF notices (privacy and error risk). |
| Fees | Heads: academic, annual bus (day scholars), exam bus (hostellers), hostel agreement, enrolment/exam fee, other dues. Pages: Fee Statement (date, transaction id, head, mode, remark, debit, credit, balance), Headwise Fee Balance (Academic, Hostel AC, Bus, Others), Payment Receipt List (status, transaction id, bank reference, amount, created, details). Online payment through the bank gateway. | Head-wise balance and a ledger-style statement are exactly what parents expect; online payment with a receipt list; fee blocks exam entry (a notice lists students stopped for unpaid dues). | Receipts are a list, not a printable branded receipt I could see; no instalment schedule or "due on" reminders visible; dues-blocking is announced publicly by PDF. |
| Library | Issued books table (accession no, title, author, issue and return date), history table with return and fine columns, fine surfaced from the dashboard. Notice asks students to return books. | Fine and due dates visible. | Not relevant to coaching beyond a possible "lending shelf". |
| Hostel and transport | Hostel agreement and fee, hostel notices, bus routes by gender and date as PDFs, bus fee heads, day-scholar gate pass, "registration of four-wheelers". | Operational notices cover real daily life. | Routes as PDFs, not a searchable route/stop list. Coaching centres rarely need hostel; transport may matter. |
| Student life | Clubs (join), events list, sports join list, activity wall / college wall (discussion), "Share your achievement" request, mentor, grievance cell, certificate request and list, placement, job inbox, upcoming interviews, CV format, resume/media manager. | Certificate request with a status list and a grievance channel are good service features. | Much of this is campus-only. For coaching, only mentor, grievance, certificate request and achievements carry over. |
| Documents | "My Documents / Media Manager": student uploads and stores documents (counts shown). | Central place for documents. | No categories visible, no expiry or verification state. |

### Cross-cutting UX observations
- **Navigation:** left drawer (collapsible), top bar with inbox, logout and search; dashboard tiles duplicate the drawer. About 40 distinct destinations; the student-relevant core is: dashboard, timetable, attendance, notes, tests, fees, notices.
- **Tables:** every list is a client-side DataTable with page length (10/25/50/100/All), search box, and Copy/CSV/Excel/PDF/Print. Great for staff, but it loads whole tables to the browser: fine for a few thousand rows, a trap at larger scale.
- **Mobile (checked at 390 px):** the page reflows without horizontal scroll, drawer collapses. Usable, but the dashboard is a long scroll and wide tables rely on the table's own scrolling. It is a responsive website, not an installable app; no push.
- **Speed:** server-rendered pages opened in about a second or two each; no obvious spinner pain. The cost is full page reloads.
- **Notifications:** an "inbox" counter exists, but notice delivery is otherwise pull (open the site). No evidence of push, SMS or WhatsApp in the student UI.
- **Annoying:** expired-password banner on the login page, duplicate links, tiny tiles, PDF-everything for notices, generic subject codes instead of subject names, and no obvious "what happened today" feed.

---

## 2. Gap list versus Gaurav Classes

Already built (from README/SPEC): auth and roles, branches, programmes/batches, admissions and enrolments, fee plans/instalments/receipts/dues/refunds/cash close, attendance (one sheet per batch per day), weekly timetable with clash detection but **no exceptions**, content library, tests with ranks, student/parent PWA, announcements with WhatsApp share lists, reports, AI drafts, English only.

Ranked by value to a multi-branch coaching business:

| # | Feature | Why it matters | Priority |
|---|---|---|---|
| 1 | **Timetable exceptions** (cancel, reschedule, extra class, substitute, room change, holiday) with notifications | Schedules change constantly; parents currently find out by phone. The ERP shows the empty-week problem: without exceptions the grid lies. | **Must** |
| 2 | **Notification centre + per-recipient delivery log** (in-app inbox, web push, WhatsApp lists) | ERP has only an inbox counter; coaching needs "did the parent see the change". | **Must** |
| 3 | **Bulk CSV import** of students, batches, enrolments, timetable slots, with dry-run validation | A 10,000-student launch is impossible by hand. | **Must** |
| 4 | **Pagination, search and filters on every list** (server-side) | The ERP's load-everything DataTables is the thing to avoid. | **Must** |
| 5 | **Period/session-level attendance** (multiple sessions per day per batch) tied to timetable slots | README admits one sheet per batch per day; coaching has several lectures per day. Also required for cancellations to mean something. | **Must** |
| 6 | **Attendance codes and corrections**: present, absent, late, on-leave (approved), medical; student/parent leave or correction *request* with approval and status | ERP's best idea: codes plus request flows with status badges. | **Must** |
| 7 | **Attendance threshold alerts** with a "classes you can still miss" line | Already have a low-attendance flag; add student-facing clarity and the formula printed. | Should |
| 8 | **Structured notice board**: targeted by branch/programme/batch, categories, attachments, pinned, expiry, read receipts, search | ERP's PDF-circular wall is the cautionary example. Existing announcements cover scope; add read receipts and categories. | Should |
| 9 | **Test analytics**: rank, topic analysis, trend over time, class average (partly built) plus review of attempted tests | ERP only shows score; ranks and trends are the coaching differentiator. | Should |
| 10 | **Assignment/DPP deadlines with auto-lock and reminders** | ERP's blocked-after-deadline row; add pre-deadline reminders. | Should |
| 11 | **Per-session feedback within 48 h of attendance being marked** | Cheap, strong quality signal for teachers; ERP's cleanest rule. | Should |
| 12 | **Mentor / grievance / certificate request** with status list | Fee certificates and bonafide letters are real coaching requests. | Should |
| 13 | **Fee dues gating** with a private (not public) block list and grace period setting | ERP blocks exam entry for dues; coaching can block content per batch (already optional). Keep it private. | Should |
| 14 | **Syllabus plan per batch** with units and target dates, completion tracked by teachers | ERP's academic plan states coverage deadlines; coaching parents like this. | Should |
| 15 | **Holiday/closure calendar** per branch and global, bulk-applied to timetable | Needed for the exceptions model (section 3). | Should (Must if #1 ships) |
| 16 | **.ics calendar feed** per student/parent/teacher | Phones show schedule changes natively. | Later |
| 17 | **Transport (bus routes and stops)** | Only if a branch runs buses. | Later |
| 18 | **Documents locker** (ID, marksheet, previous school) with verification status | ERP has it; coaching admission needs it. | Later |
| 19 | **Library/lending shelf and fines** | Rare for coaching. | Later |
| 20 | **Clubs, events, sports, placement, job inbox** | Campus features; not a coaching need. | Skip |

---

## 3. Schedule-change design

### 3.1 Principle
Keep `timetable_slots` as the recurring template. Never mutate the template for one-off changes. Materialise **occurrences** (a slot on a date) and layer **exceptions** on top. The student view, attendance and notifications all read occurrences, so every change flows everywhere from one place.

### 3.2 Data model (additions)
- `timetable_occurrences` (id, slot_id null, batch_id, branch_id, date, start, end, room, teacher_id, status `scheduled|cancelled|rescheduled|extra|completed`, source `template|exception`, exception_id null, version int). Unique (slot_id, date) where slot_id is not null. Generated lazily for a rolling window (say 4 weeks ahead) by a daily job and on demand when a user opens a future week.
- `timetable_exceptions` (id, branch_id, kind `cancel|reschedule|extra|substitute|room_change|holiday|bulk`, scope `occurrence|batch|teacher|room|branch|all`, target ids, date range, new_start, new_end, new_room, new_teacher_id, reason (enum plus note), status `draft|published|reverted`, created_by, published_at, reverted_by). Bulk changes are one exception with many affected occurrences, kept together for undo.
- `closures` (branch_id null = all branches, date_from, date_to, title, kind `holiday|exam|weather|event`). Publishing a closure creates cancel-type exceptions for covered occurrences.
- `notification_events` (id, kind, occurrence/exception ref, created_at) and `notification_recipients` (event, user, channel `inbox|push|whatsapp`, state `queued|shown|opened|acknowledged`, shown_at, opened_at). One event fans out to students, linked parents and the teacher(s).
- `audit_log` rows for every create, publish and revert (who, what, before/after ids), reusing the existing audit pattern.

### 3.3 Exception types and rules
| Type | What it does | Rules |
|---|---|---|
| Cancel | Occurrence status = cancelled, reason mandatory | No attendance sheet can be opened; fee reminders unaffected; counts as neither present nor absent; shown struck-through, not hidden. |
| Postpone / reschedule | Original occurrence cancelled with link to a new occurrence (new date/time/room/teacher) | New slot must pass full clash check (batch, teacher, room) exactly like template insertion, under the same advisory lock. Show "Moved from Tue 5 pm" on the new one. |
| Extra class | New occurrence, source=exception | Same clash check; optional "attendance counts" toggle (extra classes can be excluded from the percentage denominator). |
| Substitute teacher | Same occurrence, teacher swapped | Check new teacher's clashes across all branches; the original teacher is freed; attendance can be marked by the substitute only. |
| Room change | Same occurrence, room swapped | Room clash check (same branch); notify only students of that batch. |
| Holiday / closure | Cancels all occurrences in scope for a date range | Per branch or global; creates one exception per occurrence under one `closure_id`; reverting the closure restores them. |
| Bulk change | Shift all classes of a teacher/batch/branch by a date or time offset, or swap a teacher for a date range (long leave) | Dry-run preview listing every affected occurrence and every clash; apply only if clash-free or admin confirms exclusions; one undo for the lot. |

### 3.4 Clash and attendance rules that follow
- One function `canPlace(batch, teacher, room, date, start, end, ignoreOccurrenceId)` is used for template slots, exceptions and bulk previews. It runs under the existing advisory lock keyed by branch (teacher check spans branches without naming the other branch's batch, as today).
- Attendance sheets belong to an **occurrence**, not to a day. A cancelled occurrence has no sheet. A rescheduled one has its sheet on the new occurrence. Past occurrences are immutable except through an audited correction.
- Percentage = present (plus approved leave/medical, per branch setting) over completed, countable occurrences. Cancelled and holiday classes never enter the denominator.
- If an occurrence is changed after attendance was already marked, the change is refused; the admin must reopen the sheet (audited).
- Edits are versioned (`version` increments); notifications quote the version so a stale message cannot override a newer one.

### 3.5 Notification flow (free channels only)
1. Admin or teacher drafts the exception. A preview shows affected batches, the number of students and parents, and any clashes.
2. On publish: a transaction updates occurrences, writes the audit row and inserts the `notification_event` plus recipient rows (this must be fast and reliable; sending is separate).
3. **In-app:** the student/parent home "Today" card shows changed items with a badge (Cancelled, Moved, Room changed, Substitute, Extra); a notification inbox lists them with unread state. This works with zero third-party cost.
4. **Web push** (PWA, free): a background worker sends to subscribed devices, batching per user so a bulk change is one message ("3 classes changed today"). Android works well; iOS requires add-to-home-screen.
5. **WhatsApp:** no paid API. The staff page generates one `wa.me` link per family per change (the existing WhatsApp list screen), pre-filled with a short template; a person presses send. Track "sent by staff" state so the same family is not messaged twice. Prioritise same-day changes and show a "not yet informed" count.
6. **Email:** free tier (for example a transactional provider's free quota) for parents who gave an email; digest style, optional.
7. Teachers get the change in their own Today view and push; a substitute teacher gets an explicit "you are covering" item.
8. Acknowledgement is optional per change (parents tap "Seen"); staff can see who has not opened a same-day change and chase by WhatsApp.

### 3.6 Audit
Every exception stores created_by, reason, published_at and revert info; the audit log keeps before/after occurrence ids. Notification delivery rows give a per-recipient timeline. Reports: changes per teacher, cancellations per batch per month, late changes (published less than 2 hours before start).

---

## 4. Scale plan for 10,000+ students and hundreds of batches

### 4.1 Honest sizing (rough, per year, 10,000 active students)
| Table | Assumption | Rows/year | Approx size with indexes |
|---|---|---|---|
| attendance_marks, **one row per student per session** | 10k students x about 4 sessions/day x 300 days | about 12 million | 1.2-2 GB (this alone breaks the 500 MB free DB in about 4-5 months) |
| attendance, **absentees/exceptions only** (default present, store absent/late/leave) | about 8-12% exceptions | about 1.2 million | 100-200 MB |
| attendance with a per-session compact record (bitmap or array of absent student ids) plus per-student monthly summary | one row per session, about 400 batches x 4 x 300 | about 480k session rows + 120k monthly rows | 50-100 MB |
| content_progress | 10k x ~100 items touched | ~1 M | 100-150 MB |
| content_access_log | 10k x ~200 events | ~2 M | 250-400 MB (prune or aggregate after 90 days) |
| attempt_answers | 10k x ~40 tests x ~40 questions | ~16 M | 1.5-2.5 GB (needs archiving or compact JSON per attempt) |
| payments, instalments | small relative | <200k | <50 MB |
| notification_recipients | 10k x 3 recipients x ~1 event/day | 10 M+ | 1 GB+ (purge after 30-60 days, keep aggregates) |

Conclusion: the current "one row per student per session" shape does not fit 10k students on a 500 MB free database. Three data-shape decisions are mandatory before scale: store attendance as exceptions or per-session compact records; store test answers as one JSON blob per attempt (and drop raw rows for old tests); give notifications and access logs a retention window.

### 4.2 Supabase free-tier limits (verify current numbers before relying; vendors change them)
- 500 MB database: see the above; this is the first wall.
- Project pauses after about 7 days of inactivity (the keep-alive cron already exists; fine for a live product but it signals the tier is not for production).
- Connection limit: a handful of direct connections and a pooler with a modest client limit. Vercel serverless functions open many short connections; use the transaction pooler (port 6543, `prepare:false` as already done), keep the Drizzle pool at 1-3 per function instance, and never run long transactions. Advisory locks for clash checks must be transaction-scoped.
- Egress about 5 GB/month and shared compute: reports must be indexed queries, not full scans.
- No point-in-time backups on free; the app's export is the only safety net.
**Upgrade trigger:** move to the paid tier (about $25/month for 8 GB and daily backups) when any of: DB above 350 MB, a paying branch goes live (commercial use), more than 1,500 daily active students, or any report takes more than 2 s. Vercel Hobby is non-commercial per the SPEC flag, so a paying centre needs Pro (about $20/month) at launch regardless.

### 4.3 Database
- **Indexes** (check each against real query plans): `attendance(session_id)`, `attendance(student_id, date)`, `payments(branch_id, received_on)`, `payments(enrolment_id)`, `enrolments(batch_id, status)`, `enrolments(student_id)`, `timetable_occurrences(batch_id, date)`, `timetable_occurrences(teacher_id, date)`, `timetable_occurrences(room, date)`, `notification_recipients(user_id, state, created_at)`, `students(branch_id, name text_pattern_ops)` or trigram for search. Use partial indexes for live rows (`WHERE deleted_at IS NULL`).
- **Keyset pagination** (order by `created_at, id`, 25-50 per page) on every list; no `OFFSET` for deep pages, no loading whole tables, no client-side DataTables.
- **Search:** `pg_trgm` GIN index on student name and phone for type-ahead (works within Postgres free tier); normalise phone numbers once at write time. Full-text search for content titles; no external search engine at this size.
- **Partition or archive:** by academic year for attendance, access logs and notifications; roll old years into summary tables and a cold export (CSV in object storage).
- **Summary tables:** monthly attendance percentage per student and per batch, daily collection totals per branch, refreshed incrementally on write or by nightly job, so dashboards read hundreds of rows, not millions.

### 4.4 Bulk import
CSV templates for students, parents/guardians, batches, enrolments and timetable slots. Flow: upload, parse in a streaming way, validate every row into a staging table with a clear error report (row number, column, message), show a dry-run summary (creates, updates, duplicates, clashes), then commit in chunks of 500 inside transactions. Idempotent by a natural key (phone for students; branch plus batch code for batches). Import jobs are rows in an `import_jobs` table with progress, so a timeout in a serverless function resumes instead of failing. Keep file limit around 5-10 MB and 10,000 rows per file.

### 4.5 Background jobs on a free budget
No always-on workers on Vercel. Use Vercel Cron (frequency is limited on Hobby) calling idempotent endpoints, plus a `jobs` table with `status`, `run_after`, `attempts` and a small "drain" endpoint that processes N jobs per call (also pinged by the keep-alive). Jobs: generate occurrences for the next 4 weeks, fan out notifications, send push, refresh summaries, purge logs, import chunks. Each job must be safe to run twice. If volume outgrows this, move the drain to a small always-on host or a queue service.

### 4.6 Caching and report performance
- Cache public pages and static assets at the edge; cache per-user pages only briefly. Tag-based revalidation for timetable and announcements.
- Cache the next 7 days of a batch's occurrences (small, hot, changes rarely) and invalidate on any exception publish.
- Reports read summary tables, run with an indexed date range, return paginated rows, and export through a streamed CSV rather than building the file in memory. Long reports are queued as jobs and downloaded when ready.
- Keep PWA service worker caching limited to notes and the app shell.

### 4.7 Operational
Read replicas are not on free tier; keep heavy reports off the peak 6-9 pm student window by scheduling. Add basic query timing logs and a slow-query list in admin. Load-test with a seeded 10,000-student dataset before launching a second branch.

---

## 5. Proposed build phases (each about 2-3 hours for one agent)

| # | Phase | Deliverable | Acceptance checks |
|---|---|---|---|
| A | Pagination, search and index pass | Keyset pagination and search box on students, enrolments, payments, dues, batches; trigram indexes; shared list helper | Seed 10,000 students; each list page returns in under 300 ms server time; `EXPLAIN` shows index use; no list loads more than one page of rows; tests cover page boundaries and stable order |
| B | Occurrences + exceptions core | `timetable_occurrences`, `timetable_exceptions`, generator, `canPlace`, cancel / reschedule / extra / substitute / room change in admin and teacher UI | Occurrence generation is idempotent; clash rules identical for template and exception (test matrix); a cancelled occurrence has no sheet; revert restores the original; audit rows written |
| C | Closures and bulk changes | Holiday calendar per branch/global, bulk shift or teacher swap with dry-run preview and single undo | Holiday cancels exactly the in-scope occurrences; preview lists clashes; undo restores; a 200-occurrence bulk change finishes within a request limit |
| D | Session-level attendance | Attendance sheets per occurrence, attendance codes (present, absent, late, leave, medical), exceptions-only storage, monthly summary table, percentage rules | Marking 40 students stays under 30 s; denominator excludes cancelled classes; summary equals recomputed value on fixtures; storage test shows row count tracks absentees, not students |
| E | Notification centre | `notification_events/recipients`, in-app inbox with unread badges on Today card, change badges on student/parent/teacher views, staff "not yet informed" list with wa.me links | Publishing an exception creates one recipient row per student, parent link and teacher; each recipient sees it in the inbox; WhatsApp state prevents double-send; branch isolation tests pass |
| F | Web push + retention | Push subscription, batched delivery job, purge jobs for logs and notifications, jobs table and drain endpoint | A bulk change sends one push per device; failed push retries up to a limit; purge job removes rows past retention; running any job twice changes nothing |
| G | CSV bulk import | Templates and import for students/guardians, batches, enrolments, timetable slots with staging, dry run, error report, chunked commit, job progress | A 10,000-row student file imports end to end; bad rows reported with line numbers; re-import creates no duplicates; clashing timetable rows are rejected not half-applied |
| H | Leave, correction and request flows | Student/parent leave and attendance-correction requests, approval with status, medical vs leave codes feeding the percentage; certificate and grievance requests with status list | Approved leave changes the percentage by rule; rejected request changes nothing; every decision is audited; parent can only request for own child |
| I | Summary tables and report performance | Monthly attendance, daily collections, test aggregates; streamed CSV; slow-job queue for big reports | With 10,000-student seed, dashboard and the three main reports load under 1.5 s; CSV of 50,000 rows streams without memory growth; totals reconcile with source tables |
| J | Structured notices, feedback and plan | Notice categories, targeting, pinned, expiry, read receipts; per-session feedback open for 48 h after attendance; syllabus plan with unit targets | Student sees only targeted notices; feedback is refused after 48 h and for unattended sessions; read-receipt counts match opens |
| K | Scale rehearsal and tier check | Seed 10k students and a year of simulated data, query plan review, DB size report, connection test with parallel load, upgrade checklist in RUNBOOK | DB size and growth per month documented against 500 MB; no query over 1 s at p95; 50 parallel requests do not exhaust connections; written upgrade trigger list |

**Status (3 Dec 2026):** phases A and B are built and written up in `docs/PHASE-AB.md` (numbers at 10,000 students in `docs/SCALE-A.md`), D in `docs/PHASE-D.md` (`docs/SCALE-D.md`), E in `docs/PHASE-E.md` (`docs/SCALE-E.md`) C in `docs/PHASE-C.md` (`docs/SCALE-C.md`), F in `docs/PHASE-F.md` and G in `docs/PHASE-G.md` (`docs/SCALE-G.md`), H in `docs/PHASE-H.md` (`docs/SCALE-H.md`), I in `docs/PHASE-I.md` (`docs/SCALE-I.md`). J and K are open. Phase J (structured notices, session feedback, syllabus plan) is built and written up in `docs/PHASE-J.md` (numbers in `docs/SCALE-J.md`); local only, migration 0015.

Order: A, B, D (together define the new core), then E, C, F, G, H, I, J, K. A and B can start immediately; D must follow B because attendance attaches to occurrences.
