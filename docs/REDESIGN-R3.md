# Redesign R3: the ERP features the client asked for

R3 adds the features of the client's college ERP that Gaurav Classes still lacked (see `docs/ERP-STUDY-2.md`, sections 7 and 8), built on the R1 UI kit and the R2 dashboards. Reference screenshots of the ERP were only looked at for layout; no name, ID, image or text from them is in the repo.

## Migration (deploy order matters)

One new migration, purely additive (new tables, new indexes, one new enum; no existing table is altered):

- `drizzle/0016_r3_erp_features.sql` (tables `branch_contacts`, `branch_key_contacts`, `teacher_remarks`, `homework`, `homework_done`, `wins`, `student_documents`, enum `document_status`).

**Deploy the migration first, then the code.** The old code ignores the new tables, so the migration is safe to apply to production before the new build goes live; the new code needs it (every new screen reads one of the tables, the contact, homework and wins sections of the student home read them too). Existing migration files were not touched. `src/db/migrations.generated.ts` is regenerated (`npm run build` does it).

## What was built

| # | Feature | Where | Who |
|---|---|---|---|
| 1 | Notice board: search, category filter, archive of expired notices, unread first, keyset paging | `/notices` (student, parent); `/announcements` gets search and "Show archive (expired)" for staff | student, parent, staff |
| 2 | Contacts / helpline per branch: office phone, WhatsApp, e-mail, hours, map link, key people by role; tap to call or WhatsApp | `/contacts` | admins edit; everyone reads (family: own branch only) |
| 3 | Month calendar: classes (cancelled struck through), tests, holidays, notice deadlines, homework due dates; keyboard reachable grid on desktop, agenda list on a phone | `/calendar` | family: own; staff: branch counts + events; teacher: own batches |
| 4 | Week timetable grid with a date picker, previous/next week, today highlighted, cancelled and moved classes shown with their badge | `/calendar/week` | all roles; staff can pick a batch |
| 5 | Fee statement: every charge, discount, GST, payment, refund with a running balance, instalment schedule with status, printable receipt, CSV | `/statement`, `/statement/receipt/[id]`, staff `/statement/[studentId]` | family: own; admins: students of their branches |
| 6 | Progress: test scores over time with the batch average, a line per subject, attendance for six months (inline SVG, no script) | `/progress`, staff `/progress/[studentId]` | family: own; staff: students they may see |
| 7 | Teacher remarks (audit logged, text never in the log): teachers write, parents and admins read, the student never sees them | `/remarks`, on `/progress` for a parent, on `/progress/[studentId]` for staff | teacher: own remarks only; admin: their branches |
| 8 | Document locker: ID proof, address proof, marksheet, photograph, other; PDF/PNG/JPEG up to 3 MB, kind sniffed from the bytes; admins verify or reject | `/documents`, `/api/documents/[id]/file` | student/parent upload, admins moderate |
| 9 | Homework / DPP with a due date and optional https attachment link; students mark done; teachers see "N of M done"; overdue highlighted; a card on the student home | `/homework` | teacher/admin assign; student marks; parent watches |
| 10 | Wins wall: exam, rank/score, name shown only with the family's consent flag; latest three on the student home | `/wins`, student home | admins post; everyone reads |
| 11 | CSV export (streamed a page at a time, 5000 rows at most, audited): fee statement, homework completion, remarks, wins | `/api/r3/export?kind=ledger|homework|remarks|wins` | scoped like the pages |

R2 follow-ups:

- The student home had up to three full "Rate your classes" forms. It is now **one compact card**: pick the class, tap 1 to 5, optional comment, "N more to rate after this one". Still a plain form that works without JavaScript.
- The owner "Attendance, last 30 days" chart now **skips days without classes** (it connects the days that had classes instead of drawing a gap that read as a drop to zero).

## Storage rule for photos and documents

The app already stores uploads (notes) behind `src/server/storage` (Cloudflare R2, or the in-memory demo store). Documents reuse exactly that path (`uploadStore`, `storeFor(...).signedGetUrl`, ten-minute signed links, the same byte sniffing as notes). No new service. In demo mode files live in server memory and vanish on a cold start; on a real deployment they need the `R2_*` variables, as notes already do. A photo for a win was **not** built (see open items).

## Security and scale

- Every read and write is scoped on the server: `viewerContext` for students and parents (themselves or the linked child), `branchCond` plus `staffStudent` for staff (a teacher only reaches students of batches they teach). A guessed id returns nothing (404 or empty), never another family's row.
- A family login never receives a student's real name on the wins wall unless consent is set (found and fixed while writing the tests: the server object carried the name even though the page did not print it).
- Every list is limited or keyset-paged (`src/server/paging.ts`); the staff month calendar reads per-day counts in one grouped query. Indexes are in the migration. The progress screen reads at most the latest 12 published results.
- Server actions validate input (lengths, phone, https links, dates), return `ActionState`, show toasts, confirm before deletes, and write to the audit log (`contact.*`, `remark.*`, `homework.*`, `win.*`, `document.*`, `r3.export`) with ids only. Marking homework done is not audited (high volume, student's own data).

## Tests

- `tests/unit/r3.test.ts`: 19 tests, each new read and write checked against the wrong role, branch, batch or family.
- `tests/e2e/r3.spec.ts`: ten flows (desktop) and one phone flow; `tests/e2e/r3z-shots.spec.ts` captures the screenshots in `docs/screenshots/r3/` (`SHOTS=1 npx playwright test r3 --project=desktop`).
- `tests/e2e/phasej.spec.ts` was updated for the compact rater.

## Open items

- **Photo for a win** is not built (a win has no image). It can reuse the document store when wanted.
- **Public wins page**: the `show_public` flag is stored and only accepted with name consent, but nothing renders it on the public site yet (the public `/home` is the signed-in student home, there is no public wins page).
- **Calendar**: no .ics export; notice deadlines and homework are shown only for the family and for admins (a teacher sees their own batches' homework and tests, not notices).
- **Documents** in demo mode are in memory; real use needs R2. No virus scanning beyond the byte sniff and the 3 MB cap.
- **Homework** has no reminder before the deadline and no auto-lock after it (it only highlights overdue).
- **Progress** per subject comes from the per-topic analysis of each published result, so a test with no subject on its questions shows under "General".
- The remark text is plain text, not threaded; there is no edit, only remove.
- Contacts: one office card per branch plus a list of people; no per-batch coordinator on the batch page yet.
