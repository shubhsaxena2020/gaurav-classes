# BUILD-PLAN

Each phase is sized for one agent in about 2-3 hours, ends with a commit and a deployed preview, and has acceptance checks. Follow SPEC.md. Reuse conventions from `C:\Users\shubh\Projects\myra-clinic-ms` (db layer, auth, audit, migrations embedding, vercel.json). Demo data is fictional only.

| # | Phase | Deliverable | Acceptance checks |
|---|---|---|---|
| 0 | Scaffold + CI + deploy | Next.js 16 + Tailwind 4 + Drizzle + PGlite demo mode, `/api/health`, Vercel project linked, Supabase DB (Shubh creates via Vercel > Storage) env wired, lint/typecheck/vitest/playwright scripts | `npm run build` passes; `/api/health` green on Vercel and local; demo mode boots with no env |
| 1 | Auth, roles, branches, audit | users, sessions, bcrypt+jose, lockout, 2FA optional, role guard + scoped data-access layer, branches CRUD, staff, audit log | Unit tests: a branch admin cannot read another branch's rows; student cannot hit admin routes; login lockout works |
| 2 | Academic structure + students | programmes, subjects, batches, students CRUD, registration-request form + approval inbox, enrolments | Create batch, request admission, approve, student appears enrolled; duplicate phone warned |
| 3 | Fees and receipts | fee plans, instalments, payments, UPI deep-link QR, receipt print/PDF with per-branch numbering, dues list, refunds, daily cash close | Over-payment blocked atomically; receipt numbers unique per branch under concurrent requests (test); dues total matches payments |
| 4 | Attendance + timetable | session marking (mobile, defaults all present), monthly %, low-attendance flag, weekly timetable with clash detection | Mark 40 students in <= 30 s e2e; clash detected; percentage correct on fixture |
| 5 | Content library | chapters/items, YouTube ID adapter, R2 signed-URL adapter for PDFs, publish/schedule, progress + resume, access log, watermark overlay | Student of batch A cannot fetch batch B item (API and signed URL); expired signed URL fails; unpublished item hidden; watermark visible in player |
| 6 | Tests | question bank, test builder, timed attempt, negative marking, results + rank + topic analysis, CSV import | Scoring matches hand-computed fixture; cannot reopen submitted attempt; attempt window enforced server-side |
| 7 | Student/parent mobile UX + PWA | student home, batch page, player, notes viewer, fees/attendance views, manifest + service worker, Hindi/English catalogue | Playwright at 360 px has no horizontal scroll; installable; Lighthouse mobile >= 90 (student home); language toggle persists |
| 8 | Announcements, student notes, reports | announcements by scope, WhatsApp link lists, student note upload + moderation, collections/dues/attendance reports + CSV | Magic-byte check rejects renamed .exe; report totals reconcile with payments; private note not visible to others |
| 9 | AI layer | AI switches, fee-reminder drafts, MCQ draft generator (teacher approves), `ai_calls` log, pseudonymisation helper; pgvector + doubt assistant behind flag | With AI off or no credits the UI shows a clear message; generated questions stay draft; answers cite batch content only; no PII in logged prompts |
| 10 | Hardening + docs | rate limits, Supabase keep-alive cron, backup export, a11y pass, seed demo, README + runbook | Playwright full-flow demo (admin enrols student, teacher uploads, student watches and takes test) green; keep-alive hits DB; export restores in a clean DB |
| 11 | Handover to later phases | Test plan and known-risk list for E2E, bug-hunt and comparison rounds | Checklist doc committed |

Notes: phases 1-3 are the critical path and the most valuable pilot slice (branches, students, fees). Do not integrate payment gateways, native apps or Bunny until after phase 10. Watch CPU on the main laptop: run Playwright with 1 worker.
