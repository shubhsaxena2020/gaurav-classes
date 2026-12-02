# KNOWN-RISKS

Honest list of what is weak, unproven or deliberately left out, for the test and bug-hunt rounds and for the owner's go-live decision. Severity is for a real centre with real families: **High** can hurt people or money, **Medium** hurts daily use, **Low** is polish. Each line says what to do about it.

## Go-live blockers and decisions

| # | Risk | Sev | Detail and next step |
|---|---|---|---|
| 1 | Vercel Hobby is non-commercial | High | A paying centre needs Vercel Pro (about 20 USD a month) or another host before real fees are recorded. Owner decision. |
| 2 | Real production database only lightly exercised | Medium | Since 2 Dec 2026 the live site runs on Supabase and the bug hunt (BUGHUNT-1) ran the read-only e2e suite plus one write lifecycle (admission, fee, payment, refund, attendance, timetable) against it. Money flows beyond that single lifecycle, parallel front-desk use and the first R2 upload still need a human smoke test. |
| 3 | ~~Silent fall-back to demo data when the database is unreachable~~ | Fixed | Fixed in BUGHUNT-1: production now fails the request (and retries the next one) instead of serving throw-away data. A paused Supabase project therefore shows an error page, not fictional data. |
| 4 | Cloudflare R2 path untested against a live bucket | Medium | Signing is tested against AWS's published vector only. First PDF upload and open must be checked by hand. |
| 5 | Supabase free tier pauses after 7 idle days | Medium | Daily keep-alive cron added; if the cron is misconfigured or `CRON_SECRET` does not match, the project can pause. Check Vercel > Cron Jobs after go-live. |
| 6 | Free-tier ceilings | Medium | 500 MB database, 10 GB R2, Vercel function time. Fine for hundreds of students, not tracked by the app. |

## Security and privacy

| # | Risk | Sev | Detail and next step |
|---|---|---|---|
| 7 | Rate limits are per server instance, in memory | Medium | Serverless runs several instances, so a determined attacker gets a multiple of each limit and counters reset on a cold start. Sign-in is still protected by the database lockout (5 wrong passwords, 15 minutes). A shared store (Upstash/Redis or a Postgres table) is the proper fix if abuse appears. |
| 8 | The public admission form can be spammed | Low | Honeypot plus 6 requests an hour per address per instance; nothing becomes a student without approval, so the cost is inbox noise. |
| 9 | No two-factor sign-in | Medium | SPEC lists 2FA for staff; not built. Owner and admins sign in with a password only. |
| 10 | Video and file protection is a deterrent, not DRM | Medium | YouTube unlisted links can be shared; the watermark and the access log discourage it. Downloadable notes can be forwarded. Bunny Stream is the upgrade path. |
| 11 | Backup files contain personal data and are plain zip | Medium | Owner-only download, audited, never includes password hashes or sessions, but the file itself is unencrypted once saved. Store it privately; do not email it. |
| 12 | Restore leaves nobody able to sign in | Low | By design (no hashes in a backup). The owner runs the admin script, then resets staff and students. A big centre will find that tedious; a future option is an encrypted full export. |
| 13 | Minors' data | Medium | Students are under 18. SPEC mentions a guardian consent flag and deletion on request; neither is built beyond soft deletes. Needs a policy before launch. |
| 14 | Axe covers only what automation can see | Low | Roughly a third of accessibility problems. No manual screen-reader pass was done; colour contrast of every state (hover, disabled) is not scanned. |
| 15 | Audit log holds ids, never names or numbers | Info | Good for privacy, but reading it needs the admin screens to resolve ids. Reopened cash closes keep the old figures only in the audit entry. |

## Functional gaps (known, accepted for now)

| # | Gap | Sev | Detail |
|---|---|---|---|
| 16 | A student studying at two branches is two records | Medium | Enrolment is within the student's own branch. |
| 17 | One attendance sheet per batch per day; no holiday calendar or bulk shifts | Medium | Single cancel / move / extra / substitute / room change exist since phase B (a cancelled class has no sheet). Closures and bulk changes are phase C; sheets per class and the attendance percentage rules are phase D. |
| 18 | One attempt per test, no practice mode, no subjective answers, no images or maths markup in questions | Medium | Plain text MCQ and numeric only. |
| 19 | Results are not instant | Low | They appear when the teacher publishes after the window closes (a deliberate rule that replaced the SPEC's "instant result"). |
| 20 | The doubt assistant (RAG), web push, payment gateway, WhatsApp API, native apps, transcripts | Info | Not built; see SPEC section 11. |
| 21 | Parent screens show no announcements and show the UPI ID as text, not a QR | Low | Phase 7 limits. |
| 22 | English only | Info | Owner decision of 2026-12-02. The catalogue structure in `src/lib/i18n.ts` would allow a language back. Content items still carry a language tag. |
| 23 | Demo data is per server instance | Info | Why stateful e2e tests skip on `*.vercel.app` and run locally and in CI. |
| 24 | Editing a draft test replaces its question rows | Low | Safe because a draft with no attempts has no answers; question ids inside the test change, so do not bookmark them. |
| 25 | A student's sign-in number follows the student's number | Low | Changing a student's phone also changes the login number; it is refused if another account already uses it. Parents sign in with their own number. |
| 26 | Only the owner can reopen a cash close; the old close row is deleted | Low | The old expected and counted figures survive in the audit entry only. |
| 27 | Export and backup load every row into server memory | Low | Fine for the data sizes of this product; a very large database would need streaming and a longer function limit. |

## Process risks

| # | Risk | Detail |
|---|---|---|
| 28 | Axe, Lighthouse and screenshot runs depend on a local machine's speed | Lighthouse scores swing 88-100 on the same build; judge by the median of several runs. |
| 29 | Playwright e2e is long (about 15 minutes locally on one worker) | Run it at low priority; CI runs it once per push. |
| 30 | Test-only time travel is not available in the browser suites | Tests that need a window to close use the real clock (a one-minute test), which is slow by design. |
