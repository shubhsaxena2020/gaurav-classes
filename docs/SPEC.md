# Gaurav Classes Management System — SPEC (Phase 2: Defining)

Status: build-ready draft. Facts about the client are unconfirmed (see RESEARCH.md section 1); everything client-specific is configuration, not code.

## 1. Product in one paragraph
A multi-branch coaching-centre system: admins run branches, batches, enrolment, fees, attendance and timetable; teachers publish videos, notes and DPPs per batch and run tests; students and parents get a mobile-first portal (installable PWA) to watch or download what their batch is entitled to, take tests, ask doubts and see fees/attendance. AI helpers are assistive, always draft-then-human-approve, and switchable off.

## 2. Stack (reuse sibling projects)
Siblings (`myra-clinic-ms`, `gym-ms`) use: Next.js 16 App Router + React 19, TypeScript, Tailwind 4, Drizzle ORM on Postgres (Supabase pooler, `prepare:false`, SSL), jose JWT sessions with bcryptjs, zod, Vitest + Playwright, in-memory PGlite demo fallback, migrations embedded at build, `vercel.json` region pinned near the DB, 2FA, audit log, soft deletes.

Decision: **same stack and patterns**, copy conventions rather than code:
- Auth stays app-side (jose + bcrypt) as in siblings. Roles enforced in the app on every route/action (siblings run Postgres RLS off). Because this system has students under 18 and content-gating, add **row-scoped queries by branch/batch in a single data-access layer** and test them.
- Supabase used as plain Postgres plus Storage only (no Supabase Auth), so the app is portable.
- DPDP-style consent ledger and audit log pattern reused (minors' data: parent/guardian consent flag on enrolment).
- Demo mode: PGlite seeded with fictional students; never real data in demo.

**Licence flag (Q2):** Vercel Hobby is non-commercial. A paying centre is commercial, so go-live on Hobby is a ToS risk. Build and demo on Hobby; budget Vercel Pro (~$20/mo) or move to Cloudflare Pages / a Hobby-compatible host before real fee collection.

## 3. Roles and permissions
| Role | Scope | Can |
|---|---|---|
| Super admin (owner) | All branches | Everything: branches, staff, settings, fee plans, reports, AI switches, audit log |
| Branch admin | One or more branches | Students, enrolment, fees, attendance, timetable, announcements, branch reports |
| Teacher | Assigned batches | Upload/manage content, mark attendance, create tests, answer doubts, review student notes |
| Student | Own enrolments | Consume content of enrolled batches, take tests, ask doubts, upload notes (moderated), see own fees/attendance |
| Parent (read-mostly, MVP+) | Linked children | View attendance, fees, test results, announcements; pay-by-UPI instructions |

Rules: content visibility = student has an **active enrolment** in that batch (fee-block optional per batch, admin choice); students never see other students' data; student-uploaded notes are private until a teacher approves them for the batch.

## 4. Modules
1. **Branches** - name, address, phone, working hours, per-branch receipt numbering, per-branch admin(s). Seed with Geeta Nagar, Kalyanpur, Kakadeo as placeholders (names to confirm).
2. **Academic structure** - Programmes (e.g. Class 9-10, 11-12 Commerce/Science, SSC/Bank/Police) > Subjects > Batches (programme + branch + timing + teacher(s) + capacity + fee plan + start/end). One batch lives in one branch; a student may hold several enrolments (even across branches).
3. **Students and enrolment** - admin creates the account (self-registration only creates a *pending* request that admin approves, to keep strangers out). Fields: name, phone, guardian phone, class, school, branch, photo (optional). Enrolment = student + batch + fee plan + discount reason.
4. **Fees and receipts (UPI-friendly)** - fee plan: total, instalments with due dates, per-student overrides. Payments recorded by admin: cash / UPI (UTR note) / bank / cheque. Static UPI QR with amount and reference (UPI deep-link `upi://pay?...`) shown for student/parent; **no payment-gateway integration in MVP** (zero fee; admin confirms by checking the bank/UPI app). Receipt PDF/print with running number per branch, partial payments, dues list, daily cash close (pattern from myra billing). Refund/cancel with reason. GST: coaching services are generally taxable; keep a configurable GST field default off and ask the CA (Q8).
5. **Attendance** - per batch per session; teacher marks from phone in under 30 seconds (default all present, tap absentees); QR self-check-in is later. Monthly percentage; low-attendance flags.
6. **Timetable** - weekly recurring sessions per batch with room/teacher, exceptions (holiday, extra class, cancelled), teacher clash detection, calendar feed (.ics) later.
7. **Content library** - per batch: Chapters/Topics > Items of type Video, Notes (PDF), DPP (PDF), Link (live class: YouTube Live/Meet). Draft/Published, publish-at schedule, order, tags, language (Hindi/English). Free-preview flag. Progress tracking and resume position. Download rules in section 8.
8. **Tests and quizzes** - MCQ (single/multi, negative marking), numeric, optional subjective answer by photo/PDF upload (teacher marks manually). Timed, window-limited, shuffle, instant result, rank within batch, topic-wise analysis, question bank by subject/topic/difficulty, CSV/Word import template. Practice mode (untimed) and scheduled test mode.
9. **Doubts** - student posts text + optional image against a lesson or topic; AI first-pass suggestion visible to teacher only; teacher replies; status open/answered/closed; FAQ-promote useful answers to the batch.
10. **Announcements and notifications** - per branch/batch/all; in-app, web push (PWA), and **WhatsApp click-to-chat lists** (wa.me, free, as siblings do) for fee reminders and absentee alerts. No paid SMS/WhatsApp API in MVP.
11. **Student notes upload** - student uploads own notes (PDF/image <= 10 MB), private by default, teacher can approve to share with the batch (credit shown). Virus/magic-byte checks and file-type allowlist as in myra.
12. **Reports** - collections by day/mode/branch, dues ageing, enrolment funnel, attendance by batch, test performance, content engagement (views per item), teacher activity. CSV export; Tally day-book CSV later.
13. **Settings/Audit** - branding (logo/colours), languages, numbering formats, AI switches, backup/export, audit log (logins, financial writes, content access, exports), 2FA for admin roles, device list.

## 5. AI automations (only ones that earn their place)
Principle: assistive, draft-only, logged, per-feature kill switch, pseudonymised input, graceful message when no credits. Free/cheap models first (provider choice is a build-time config; siblings use the Vercel AI SDK `ai` package).

| Automation | Why it genuinely helps | Guardrails |
|---|---|---|
| **Doubt assistant over batch notes** (RAG: embed the batch's published PDFs/transcripts with pgvector in Supabase; answer with citations to page/lesson) | Teachers drown in repeat doubts; a cited first answer cuts response time and helps at 10 pm when no teacher is online | Answers only from that batch's content; shows citations; "not found in notes" instead of guessing; teacher can edit/approve; student sees label "AI draft" until teacher confirms (configurable) |
| **Auto-generated practice questions** from a chapter's notes | Biggest teacher time-sink is writing DPP MCQs | Output lands in question bank as *draft*; teacher approves each; never auto-published |
| **Fee-reminder drafts** (English, polite, amount/date filled from data) | Admin staff chase dues daily; consistent tone | Template-first, AI only rephrases; sent via wa.me link by a human click, never auto-sent |
| **Attendance anomaly alerts** (rule-based first: 3 absences in a row, drop below 75%, sudden pattern change) | Early dropout/parent-call trigger | Deterministic rules, no ML needed; the "AI" part is only the drafted parent message |
| **Lecture transcript + chapter summary** (later; needs audio; Whisper-class models, costs compute) | Searchable lectures, feeds the doubt assistant | Post-MVP; optional |

Rejected as hype: AI "proctoring", face-recognition attendance (privacy for minors), auto-grading subjective answers without teacher review, predictive "rank prediction".

## 6. Data model (Postgres / Drizzle). All tables have `id uuid`, `created_at`, `updated_at`, soft-delete `deleted_at` where noted.
Identity: `users`(id, role enum, name, phone unique, email null, password_hash, branch_scope, active, totp, locale) · `sessions` · `login_attempts` · `parent_links`(parent_user, student_user).
Org: `branches`(name, address, phone, receipt_prefix, active) · `branch_staff`(user, branch, role) · `settings`(key, value, branch null).
Academic: `programmes` · `subjects` · `batches`(branch, programme, name, start/end, capacity, fee_plan, fee_block bool, active) · `batch_teachers`(batch, teacher, subject) · `enrolments`(student, batch, fee_plan, discount, discount_reason, status, joined_on) · `registration_requests`(public form data, status, reviewed_by).
Schedule/attendance: `timetable_slots`(batch, weekday, start, end, room, teacher) · `timetable_exceptions` · `attendance_sessions`(batch, date, slot, marked_by) · `attendance_marks`(session, student, status P/A/L, note).
Fees: `fee_plans` · `fee_instalments`(enrolment, due_on, amount) · `payments`(enrolment, branch, amount, mode, utr, received_by, received_on, receipt_no, status) · `refunds` · `cash_closes`.
Content: `chapters`(batch, subject, title, ord) · `content_items`(chapter, type video|notes|dpp|link, title, lang, status, publish_at, free_preview, storage_kind youtube|r2|supabase|bunny, storage_ref, size, duration, allow_download) · `content_progress`(student, item, seconds, completed) · `content_access_log`(user, item, kind view|download, at, ip hash).
Tests: `questions`(subject, topic, type, body, options json, answer, explanation, difficulty, source ai|manual, approved) · `tests`(batch, title, window, duration, negative_marking, shuffle) · `test_questions` · `attempts`(test, student, started, submitted, score) · `attempt_answers`.
Engagement: `doubts`(student, batch, item null, body, image_ref, status) · `doubt_replies`(doubt, author, body, is_ai_draft, approved) · `announcements`(scope branch/batch/all, title, body, pinned) · `student_notes`(student, batch, file_ref, status private|pending|shared, approved_by).
AI/RAG: `doc_chunks`(item, batch, text, embedding vector, page) · `ai_calls`(feature, user, tokens, decision) · `ai_switches`.
Governance: `audit_log` · `consents`(subject, purpose, by_guardian bool, at).

Indexes: (batch_id), (student_id, status), payments(received_on, branch), content_items(chapter, status), attendance_marks(student, session). Row scoping helper: every query passes `{userId, role, branchIds, batchIds}`.

## 7. Screens per role
**Super admin:** Dashboard (today collections, dues, attendance, new requests) · Branches · Staff & roles · Programmes/Subjects · Batches · Students · Enrolments · Fees (plans, dues, payments, receipts, cash close) · Timetable · Announcements · Reports · AI settings · Audit log · Backup/export.
**Branch admin:** same minus global settings; scoped to branch; Registration requests inbox; Dues list with WhatsApp links.
**Teacher:** My batches · Today (sessions, mark attendance) · Content manager (upload, reorder, publish) · Test builder + question bank + AI draft review · Doubts inbox · Student notes review · Batch performance.
**Student (mobile-first):** Home (continue watching, today's classes, due tests, notices) · My batches · Batch page (subjects > chapters > items) · Video player (speed, quality via YouTube, resume) · Notes/DPP viewer + download where allowed · Tests (list, attempt, result, review) · Doubts (ask, thread) · My notes (upload/share) · Attendance · Fees and receipts (UPI QR) · Profile.
**Parent:** Child switcher · Attendance · Fees/due + UPI · Results · Announcements.
**Public:** Landing (courses, branches with maps, contact, demo class), Register/request admission, Login.

## 8. Video, content storage and security
**Honest constraints:** truly free, DRM-grade video protection does not exist. Choose by threat model: a small local centre's realistic threat is casual link-sharing to friends, not professional piracy.

| Option | Cost/limits | Protection | Verdict |
|---|---|---|---|
| **YouTube unlisted embed** | Free, unlimited size, adaptive quality, works on any phone | Link shareable if leaked; not DRM; shows YouTube suggestions at end unless `rel=0` | **MVP choice for videos** |
| Supabase Storage | 1 GB total, 50 MB per file, 5 GB egress on free | Signed URLs | Only small PDFs/images; NOT video |
| Cloudflare R2 | 10 GB free, zero egress, S3 API, signed URLs | Signed URLs, short expiry | **Choice for PDFs/notes/DPP and student uploads beyond Supabase limits** |
| Bunny Stream | ~$1/mo minimum, storage ~$0.01/GB, delivery ~$0.03/GB in Asia | Token auth, referrer lock, optional DRM (paid) | **Upgrade path** when centre wants protection; a 100 GB library costs ~$1/mo storage plus delivery; ask client budget |
| Cloudflare Stream | $5 per 1,000 min stored + $1 per 1,000 min delivered | Signed tokens | Not free; cost scales with viewing, skip |

**Decision:** MVP = YouTube unlisted (teachers upload to the centre's YouTube channel; app stores only the video ID) + R2 for PDFs. Wrap with: embed only inside the logged-in app, `rel=0`, `modestbranding`, domain-restricted embedding, watermark overlay of student name/phone drifting on top of the player (deterrent, cheap), and per-student content access log. Storage adapter interface (`youtube | r2 | supabase | bunny`) so switching to Bunny later is a config change per item.
**Downloads:** videos are *not* downloadable in MVP (YouTube); notes/DPP have an `allow_download` flag per item (default on for notes, off for tests). Signed R2 URL expiry 10 min, issued only after enrolment check. Offline: PWA caches notes the student opened; true offline video is later (needs Bunny/R2 + encrypted storage; explicitly out of MVP, because PW-class apps still fumble it).
**Other security:** bcrypt, lockout, 2FA for staff, HTTPS only, magic-byte file validation, rate limits on login and public forms with honeypot, CSRF-safe server actions, audit log of exports, no student PII in AI prompts (pseudonymise), backup export (JSON/CSV), minors' data minimisation and deletion on request.

## 9. Mobile strategy
Recommendation: **PWA first** (same Next.js codebase: installable, home-screen icon, web-push on Android, offline cache of notes, camera upload), reasons: zero extra codebase, no Play Store fee ($25 one-off for Android, Rs ~8,000/yr for iOS if ever), instant updates, fits the free-tier budget, and students already open links from WhatsApp. Limits: iOS push needs add-to-home-screen; no true background video download. **Phase 2 (only if demanded):** wrap the PWA with Capacitor or TWA for a Play Store listing (hours, not weeks), or Expo/React Native app sharing the API if native offline video becomes essential. Do not start with React Native: it doubles surface area for a one-agent build.
Design for 360 px width, large tap targets, low-data mode (default 360p hint, lazy images), English-only UI (decision 2026-12-02).

## 10. Language (decision 2026-12-02: English only)
The owner decided the product is English only: no Hindi catalogue, no language toggle, no Hindi WhatsApp templates or AI output. The notes below are the original assumptions, kept for history.

Students and parents in Kanpur: expect Hindi-first for parents and for UP Board / competitive batches, English for CBSE/commerce. Need: bilingual UI strings (Hindi/English toggle), Devanagari fonts (Noto Sans Devanagari), Hindi content titles and search, Hindi WhatsApp templates, Hindi-friendly numerals optional, names in both scripts. AI: Hindi/English answers; verify Hindi quality before enabling. Note: myra removed its Hindi UI to stay English-only, so budget i18n from day one here via a message-catalogue, not retrofit.

## 11. MVP cut vs later
**MVP (target: usable by one branch in a pilot):** auth + roles; branches/programmes/batches; students + enrolments + registration requests; fees (plans, payments, receipts, UPI QR, dues, daily close); attendance; basic timetable; content library with YouTube + R2 (videos/notes/DPP, publish, progress); MCQ tests with results; announcements + WhatsApp links; student notes upload (moderated); reports (collections, dues, attendance); PWA; English-only UI; audit log; AI: fee-reminder drafts + MCQ draft generation (cheap, low risk).
**Next:** doubts with AI assistant (RAG), parent portal, rank/analytics, timetable exceptions, subjective test uploads, web push, Bunny Stream, Capacitor wrapper, Tally export.
**Later/maybe:** native offline video, live-class integration, payment gateway, WhatsApp Business API, transcripts, SaaS multi-tenant (selling to other centres).

## 12. Non-functional targets
Lighthouse mobile >= 90 on public + student home; p95 page < 1.5 s on 4G (pin Vercel region near Supabase, bom1/sin1 as siblings); free-tier budgets documented (DB 500 MB: the model above is tiny; storage via R2); backup export weekly; keep-alive ping so Supabase free project is not paused after 7 idle days (a daily cron call, plus admin warning).
