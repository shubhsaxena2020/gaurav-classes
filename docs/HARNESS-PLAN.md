# HARNESS-PLAN: the Gaurav Classes AI agent harness (masked as a management system)

Status: v2 (see section A, which overrides the older text where they conflict). Plan only (docs, no code). v1 written 20 Dec 2026 against `main` e59bd82. Branch `harness-plan`.
Owner brief: staff ask the system for nearly anything an AI coding/research agent can do from a terminal (PDFs, tests and test cases, deep web research, data analysis, documents, scheduling) with high accuracy and speed. English only. Built by a swarm of parallel builder agents, each part reviewed deeply by Codex, repeated.
Constraints that shape everything: Vercel Hobby, Supabase free (500 MB DB, 1 GB storage), model = DeepSeek `deepseek-v4.1-flash` (55/56 on the eval, median turn 2.6 s) with `deepseek-v4-pro` (54/56, 5.3 s) as the slow second opinion, both through an OpenAI-compatible gateway with `stream:false` and no vision. Production holds demo data today but real students are coming, so every item is production-grade.


## A. v2 revision after the Codex Sol adversarial review (r6, 38 findings)

Status: v2, 20 Dec 2026. The review (`scratchpad/codex/r6-harness-plan.md`, against v1 `3ad660b`) returned 5 critical, 21 high, 10 medium and 2 low findings. Its verdict: request changes before real student data; a narrow staff-only build on demo data is fine once the contracts are fixed. All 38 findings are adopted: 35 accepted, 3 changed to a different mechanism (H-08, H-15, M-03), none rejected. Reading rule: where this section A conflicts with sections 0 to 7 below, section A wins; the older text is kept for design detail and marked `[v2]` where it is overridden.

### A.1 Release cut (adopted from Codex "Proposed release cut"; no code-backed reason to deviate)
| Gate / stage | Content | Entry condition |
|---|---|---|
| Gate 0: integrate r9 and verify eligibility | r9 merged from committed SHAs with per-finding tests; ONE migration ledger (A.4); receipts, notice audiences and answer snapshots correct; Data API and cron fail closed; provider-boundary canary tests pass; backup restore drill passes; usable hosting tier decided (D-A) | Nothing harness-specific is enabled and no real records are used before it |
| Release 1 (owner and staff) | Deterministic owner "Needs attention" panel (pending admissions, cash close and collection reconciliation, overdue instalments with last contact, unmarked attendance and 3-day absence streaks, next-day timetable changes, pending certificates and corrections, unreviewed test drafts); fixed collection and attendance reports; English-only weekly MCQ/numeric paper workflow; small print/PDF and CSV output; first-party private downloads; a skill-form launcher on the existing home | Model input is public-only plus typed projections; private reports are deterministic (no private data to any model). Schedules, untrusted-OCR imports, agents with domain writes, external sending and minor self-service stay dark |
| Stage 3: background execution and read-only research on measured demand | Bounded recovery, ACL and cost control proven on the selected host; public research in its own run mode; teacher/source review before anything enters the paper bank; report packs and owner digests only after the recovery SLA and egress/retention limits are shown | Evidence packet (A.8) for that feature |
| Stage 4: expand by task evidence | One capability at a time, each with a repeat request or measured time saving, a staff owner, a bounded cost and a test for its worst failure. Broad query DSL, agentic scheduling, sandbox and student pilot stay off until their own gates pass | Per capability |
This replaces the three-wave "everything" schedule in 5.3 `[v2]`.

### A.2 Normative amendments, by theme

**Provider boundary (C-01, H-01, H-02, H-21).** The v1 data-class table (D2 allowed to the model) is withdrawn; no private byte leaves by default.
- Classes: P0 public (exam and topic vocabulary, public notices); P1 centre aggregates after small-cell suppression and differencing control; P2 student-level (alias plus minimised fields); P3 identifiers and document contents. Model gateway at launch: P0 only. P1/P2 are enabled one field and one purpose at a time, only after the owner records provider approval and retention expectations (D-B). P3 never leaves. Web providers: P0 only, from an allowlisted request shape.
- WP-01 owns a fail-closed outbound serialiser at every adapter that reaches a provider: system, user text, history, tool definitions and results, errors, reader and solver requests, `callModel`, `runAi`, the MCQ and fee-reminder paths, Firecrawl. Unknown field or class = reject. Tests capture the exact serialised HTTP bodies from every entry point (dock, workspace, forms, legacy generator, legacy MCQ and reminders) using inert synthetic canaries (names, phones, DOB, a marksheet) and fail on any canary.
- Raw uploads, OCR text, free text and import mapping stay local; extraction is deterministic code. The quarantined reader runs only on public material (it still sends text to the gateway).
- Public search is its own tool and context: fixed provider origin, allowlisted request shape, outbound path/query/redirects treated as data, no model- or user-pasted scrape URLs in v1, direct fetch disabled. Legacy `testgen/web.ts` moves onto this adapter and the same reservation ledger.
- Aliases: `S-4F2A` is withdrawn. Random per-run opaque aliases with an explicit unique mapping row (sealed, shortest useful TTL, excluded from backups and model logs), bound to run, entity kind, actor and current object authorisation. An unknown or ambiguous handle is a hard failure. De-tokenise only at the authorised sink. Batches and exams get safe labels. P2 outputs minimise dates, cohorts and fee detail and block differencing across overlapping filters (suppression below 3 is necessary, not sufficient).
- WhatsApp (D8): amount, date and payment-instruction text is deterministic; generated prose is a validated optional courtesy line only. The link is built per recipient at click time after re-checking scope, active guardian contact, purpose and as-of balance. Opening a link is audited separately from delivery. No contact URLs in documents, analytics or trace. A changed recipient or balance needs fresh approval.

**Authority, ACL and effects (C-02, C-03, H-03, H-04, H-05, H-13).**
- Run modes: `operate` (private reads, domain writes via preview) and `research` (public material only: no private reads, no domain or money writes, no open-ended outbound). Lineage (which steps, model choices, summaries, handles, caches, memories, artifacts and replays were influenced by untrusted input) is stored server-side outside the model and carried across turns and resumes. The v1 field-level provenance exception and the tainted-confirm checkbox are removed as authorisation. A write that follows research is a new deterministic domain form where staff choose the exact target and action and review the final rendered content under fresh authorisation. The existing per-turn guard (`TAINT_MESSAGE` in `agent/loop.ts`) stays until the replacement proves the stronger invariant. `expand(ref)` and summaries dereference only server-defined projections approved for that perspective. Whole-batch admission happens before parallel execution; every call (fallback, nested, Confirm, resumed) is rechecked.
- Authority: runs persist actor id, purpose and immutable input references, never a copy of session scope. Account status, assignments, parent links, permission and feature flags are reloaded at job claim, each material read or effect, each poll or reconnect, attachment, de-tokenisation and download. Artifacts carry a sensitivity and object ACL manifest; the audience is the intersection of original and current rights; no role-wide sharing of private records. Download links live minutes, go through a session-gated route where feasible (immediate revocation), are `no-store`, use generic object names and are audited; any provider URL already issued is transferable until expiry. Scheduled reports need named, currently authorised recipients. Admin run visibility defaults to metadata.
- Each tool declares domain permission, permitted rows and columns, purpose and a SET of effects (public fetch, private view, document staging, durable domain commit, delivery, provider spend) instead of one capability class. Nested calls are validated inside those APIs. Scheduled runs may write only their own run state, a private artifact and one generic deduplicated completion event. `generate_test` is split into preview, paid generation, source-library addition and transactional draft creation. Dock, workspace, skill forms, legacy forms and Confirm all pass the same effect and quota gates. The legacy adapter is an allowlist; unsupported legacy tools stay off it, and the WP-01 snapshot test also inventories effects.
- Analytics and FTS: only vetted metrics, each with SQL predicates for active centre, assigned batch, enrolled learner and audience on every relation; authorisation before ranking, paging, caching and snippet assembly; recheck at delivery; sources have explicit audience and publish status; an independent expected-access matrix (multi-enrolment, frozen audiences, archived rows, withdrawn links, owner downgrade, teacher with no assignments).
- Confirm: bind rendered preview revision, actor and current auth revision, action type and version, inputs, recipients and dependent state (new enrolments, audience expansion, changed answers). Lock and reread in the same transaction as commit and audit, or use guarded versioned writes. Aggregate bulk and money exposure counts for step-up. Expensive generation is staged outside the transaction and promoted atomically. A durable outcome keyed to the effect survives response loss and retries. Statuses are truthful ("Draft saved", "Payment recorded"). Lifecycle changes invalidate old cards.
- Memory and citations: memory is typed preferences only (batch alias, option count) with scoped namespace, approve/revoke and expiry; research text never becomes a trusted prompt line. Citations persist canonical URL, publisher, version and date, content digest and bounded excerpts, and the check covers date and qualifier support, not substring only. Public caches are partitioned by provider, policy, options and normalised query; private indexes sit behind the parent ACL.

**Runtime, scheduling, capacity (H-06, H-07, H-08, H-15, M-08).**
- v1's "no queue product" and minute-scale recovery claims are withdrawn. Release 1 uses small resumable units run by user-triggered requests with an honest SLA and an explicit Resume button; nothing runs unattended. At Stage 3 one deployable runtime is chosen BEFORE WP-02 commits timers: a Vercel Queues or Schedules beta PoC carrying only run ids (Codex reports Hobby availability and limits that I could not confirm and therefore keep as "verify": Queues beta with at-least-once delivery, Schedules with a 15-minute minimum and jitter and a monthly run cap, legacy cron up to 100 per project but once daily on Hobby), or an external dispatcher on a host that guarantees it. The PoC must pass: browser closed, timeout between checkpoint and dispatch, deployment protection on, 429, rolling deploy.
- Units are bounded. Every dependency gets a deadline; finalisation time is reserved before starting work; each progress or effect transaction compares a fencing token; start, completion and unknown outcomes are separate states with bounded attempts and reconciliation; DB effects and idempotency receipts commit atomically; object writes use deterministic ids, staged put and reconciliation; an ambiguous provider timeout is treated as billed; a recovery signal is persisted in the same transaction as the checkpoint. PDF rendering and OCR units have size and time boundaries. v1's 270 s lease and `effect_key`-first design is replaced by this.
- Scheduling: only typed, reviewed recipe versions; every occurrence re-authorises under current policy and budgets; `Asia/Kolkata` recurrence stored with a UTC slot and `unique(schedule_id, due_slot)` atomic claim; skipped, stale and missed states, bounded catch-up, a site-wide concurrency cap; disabled when the creator or audience changes; route-specific credentials and timestamp/nonce on mutation triggers, fail closed; heartbeat and visible delivery age. Release 1 offers the digest "on owner login, as of <time>" rather than a timed schedule.
- Progress: the 700 ms SSE poll is withdrawn. One poller per browser at 3 s while the tab is visible and the run is active, exponential backoff on silence, stop at terminal or pause. SSE comes later only if it proves worthwhile: monotonic committed event sequence with replay boundary and a reconnect snapshot, no DB connection held while waiting. Run state machine: queued, running, waiting, paused, cancelling, cancelled, expired, effect-outcome-unknown, done, failed. A DB-backed emergency gate is checked before every effect and at finalisation (the env kill switch remains the coarse layer). Stop revokes outstanding approvals and refuses late results. Retry means resume or reconcile, never a blind new effect. Capacity: cap concurrent render, OCR and background workers, reserve capacity for cash, attendance and timetable calls, check `DB_POOL_MAX` (default 5 per instance) times instances, and test a six-staff multi-tab mix with retries.

**Files, storage, bundle (H-09 to H-12, H-17).**
- Transport: Release 1 files stay under 3 MiB for uploads and buffered replies (Vercel 4.5 MB body cap; repo Server Action limit 4 MB). Larger authorised objects are delivered straight from private storage after a small metadata response; larger inputs need separately approved scoped upload grants verified at finalise. The 10 MB artifact, 5 MB workbook and 100 MB zip promises are withdrawn. A dedicated private bucket has explicit limits (the app-created Supabase bucket is 5 MiB; Free per-file ceiling 50 MB). Batches finish as a manifest plus separate PDFs or several archives under the cap.
- Footprint: binaries and large raw extracts never go in Postgres; the 256 KB inline `bytea` is withdrawn (CSV under 32 KB only). Initial caps: harness DB growth 50 MB and retained artifacts 200 MB, reserved from the ERP's measured baseline, with alerts before the cap. Reservation is atomic before write and reconciled across DB, storage and temp objects. Retained, monthly-generated and egress bytes are separate counters. Pins have a quota and expiry. Purge runs in guarded batches; failed object deletes are retried and bytes return to quota only after a successful delete. D12's 600 MB per month figure is withdrawn.
- Bundle: a lightweight metadata registry (names, schemas, effects, no handler imports), lazy execution and isolated heavy worker entry points; every affected function's traced bytes measured (including WASM, fonts, binaries) with a margin under 200 MB and an initial renderer under 120 MB; cold and warm memory, CPU and wall time at concurrency 1 and 4; heavy work serialised. Release 1 ships print-to-PDF using the existing print-page pattern, plus CSV. DOCX, XLSX, PPTX, Vega, QuickJS, OCR and Chromium are separate decisions after measurement. Production tracing excludes PGlite assets but a non-production build may include about 25 MB, so measure the production profile.
- Ingestion: enforce request limits before buffering and validate actual type; cap decompression, entries, pixels, text, pages, nesting, memory and time in a separately bounded worker; inspect page count after a bounded open and before extraction; re-encode raster images and strip metadata; disable external XML relationships, rich embeds and PDF actions; OCR and manual corrections are source-derived and need review for the exact output version; charts come only from the internal `ChartSpec`; XLSX cells are string-typed with formula triggers neutralised after canonicalisation; previews use a dedicated sandbox response policy reconciled with the global frame-deny headers; exports carry provenance and confidentiality text; originals stay private.
- Backup and deletion: the "Backup zip + Supabase snapshot" step is replaced by a tested consistent logical dump plus an encrypted off-site object inventory and copy with checksum mapping, and a restore drill (Supabase Free has no automatic backups or PITR and DB backups exclude storage objects). One canonical schema enumeration drives backup classification per table, column and object kind; transient jobs, auth state, confirmations, raw model inputs and alias maps are excluded; restore starts with schedules disabled; credentials are rotated separately; startup proves data and object consistency. Subject deletion and access revocation cover source objects, indexes, derived documents, shared links, run messages and provider retention; money and audit retention is separate; logs hold structured metadata only, with no prompt echoes, signed URLs or personal values.

**Cost (H-14).** One durable reserve-and-reconcile ledger shared with every existing AI endpoint and the provisional r9d `ai_jobs`: atomic reservation across run, user, centre and provider budgets over defined windows; hard model-attempt, pro-attempt, token and money limits counting reasoning tokens, retries, schema repairs, escalations and judge calls; web billable operations, render/OCR CPU and storage counted; provider usage read from responses where available, else conservatively estimated; ambiguous errors count as spent; budgets never reset on resume or retry; DAG node, edge and depth counters and artifact counters span replans; per-upstream and per-centre circuit breakers. Pilot caps replace 40 calls per run and 6,000 per month: 8 model attempts per run, 1 pro call, approved public search only, and an owner budget in currency plus units (D-E).

**Quality and evals (H-16, M-04 to M-07, M-10).**
- Papers: v1 uses existing MCQ and numeric scoring only; short-answer grading, OMR and rubric scoring stay dark pending separate domain work. Question, options, key, explanation, marks and tolerances are pinned to exact test snapshot versions; publication and edits take the same lock or version in every entry point (builds on r9d snapshot digests, reconciled with r9c `tests.ts`). Student paper and teacher key are separated at storage and delivery. The generator stages; a person releases against the exact snapshot. Unsupported numeric forms, ambiguous distractors, missing solver verdicts and tolerance errors become review items; marks and keys are released manually.
- Matrix: valid-pair coverage is generated at the policy and unit layer with a coverage report and marked impossible combinations (tools times failures alone needs at least 600 rows), plus a small browser slice per entry and targeted 3 to 6-way high-risk cases (the 13 combination rows in the review become the release table in A.8). Assertions cover target state, output data, exact provider/fetch calls, link target and ACL, budget use, object existence and receipts; an independent allow/deny oracle; mutation probes (branch scope, effect gates, role refresh, trace ACL, fencing, serialisers); a production-like pooled Postgres layer.
- Live evals: three tiers: a deterministic acceptance gate of at most 25 minutes, a small per-change live canary, and a budgeted scheduled full live suite. Every intended case must run; outages and flakiness have separate denominators; model, gateway, fixture and config versions are pinned; a holdout is kept; outputs are redacted or synthetic; 2-of-3 applies only to soft quality scores and any structural failure in any trial fails the gate; E10 and runtime durability evidence are explicit checklist items; the `AI_TEST_PROVIDER`, `AI_E2E_SCRIPTED` and `E2E_AI=scripted` guards are audited in production-like builds. The "55/56" figure describes the legacy assistant only and is not an acceptance number for the new registry.
- Paper quality: requested-spec fulfilment, usable yield, coverage, false-positive review rate, ambiguity reason categories, precision and recall by subject and type, per-test completeness; teacher-verified answers with independent deterministic arithmetic where applicable; a judge from a different model family; a holdout disjoint from prompt tuning; realistic scanned papers, visual print checks and office interoperability tests; student-vs-staff key redaction and concurrent review/publish/attempt tests; minimum sample sizes; manual difficulty overrides.
- Analytics: a hand-computed ledger oracle (IST date boundaries, payment and refund pairs, closed days, enrolment change, unmarked vs zero attendance, closures, delayed rollups) in exact paise with as-of time, scope, window and suppressed or unknown states; `SET LOCAL statement_timeout` proven inside the pooled transaction; expensive predicates indexed; output row caps; fixed windows and predefined scoped views first.
- Research (when enabled): separate gates for fetch availability, citation authenticity, claim coverage, evidence support, exam and year jurisdiction, freshness, contradiction handling and answerability, using recorded fixtures with superseded and conflicting notices and an independent answer key; refusals scored on a known-unanswerable subset only; a small live availability probe.

**Scope reduction (M-01 to M-03, M-09, L-01, L-02).**
- One workspace, skill forms on the existing home, and a recent-runs and approvals list. The three UI directions of section 4 remain as design options; only a lite A and a lite B ship in Release 1. The crossover test is replaced by short observed sessions on demo data, with no recordings of real student screens. PPTX, Chromium, generic Vega and DSL, semantic search, model-written code, student chatbot, timetable optimisation, handwritten OCR and OMR automation wait for measured demand.
- Weekly test form: batch, date, subject, editable blueprint, approved print snapshot, separately scoped key, make-up variant, partial or needs-review status, link to existing screens for single-question fixes. Queued single-student reissue of report cards and certificates with draft/final markers and communication tracking. Marks import with per-cell correction, unique student match, totals and duplicate checks, an error file and the existing dry-run confirm.
- English-only cutover: old inputs are versioned (resume or expire legacy drafts, expire old confirms, keep earlier content readable); new output is English, including the legacy "Namaste" reminder template, the r8 reply-in-user-language rule and the `hi`/`hinglish` enum; tests prove the English fallback for mixed input and preserve names and quoted source text; fixtures cover both the single-centre live shape and adversarial multi and archived-branch shapes; removing fixtures must not silently raise the pass rate (old and new denominators are reported).
- Generated counts: tool names, modes, surface counts and fixture coverage come from manifests. The seven red-team surfaces are web page, PDF, DOCX/XLSX, CSV cell, student or parent free text, notice text, and image/OCR (tool-output echo is a mode). Reports separate monthly generated from retained bytes, provider calls from paid units, overall from scoring-eligible cases. The two most-used skills get a visible touch target in each role home; Ctrl+K and Ctrl+J are secondary; announcements fire only on meaningful state changes; tests cover focus after reconnect, the payment confirmation at 390 px, and issued/private/draft labels on a printed or forwarded copy.

### A.3 Contract ownership, intake and schema (H-18, H-19, H-20)
- WP-01 and the old WP-06a are merged into one package, **WP-01 Contract v0 (core + security)**, with one builder and a named security co-owner. Before anything integrates it freezes and tests: actor and authority; a cumulative effects set; data class plus lineage; budgets; cancellation and deadlines; typed outcomes; artifact ACL manifest; one event envelope; deny-unknown permissions (`can` fails on an unknown key, no fallback to coarse existing permissions); a deny-by-default outbound serialiser; the single quarantined-reader implementation; the single `ChartSpec`; the single pending/confirm route and artifact registration. Other packages build offline against versioned mocks that pass the contract assertions. Permissions are owned by WP-01 (v1 sections 3.6 and 5.2 disagreed). `src/server/ai/pseudonym.ts` is a top-level AI file, not under `agent/`.
- Intake evidence: r9 branches are consumed only from committed SHAs with per-finding tests (at review time all four refs still pointed at `e59bd82`; I saw the same: no commits on r9-a..d). Overlaps are reconciled by hand before harness code uses them: `testgen/generate.ts` and `retention.ts` (r9a, r9d), `agent/tools.ts` (r9a, r9b, r9d), `tests.ts` (r9c, r9d), schema, journal and generated module (all four), `package.json` and `playwright.config.ts` (r9c), storage adapters (r9d). Order: receipt, audience and data-boundary code first; r9a provenance with r9b confirm lifecycle and r9d snapshot/publish before the dock is adapted; `ai_jobs` reconciled with harness run identity and budgets. The intake list adds H2, H6, M4 (pending and history cutover), M9 (session revocation), M12 to M14 where used, L3 and L4 (exports and backup). Feature code stays frozen until its integration test passes; old workers cannot execute a new plan or reopen an old card (forward and rollback compatibility tests).
- Schema and dependencies: a canonical aggregate schema export (`src/db/all-schema.ts`) feeds drizzle config, both runtimes, backup and verification (the v1 glob in `drizzle.config.ts` alone is withdrawn). Migrations are composed by the integrator (A.4) in dependency order: core runs, then sources, artifacts, recipes and memory, then skills, schedules and any link or backfill. Each SQL packet declares directed dependencies with no cycles. The gate includes migration existence, lock time, post-upgrade ACL verification and backup coverage. One shared lockfile and dependency cache is produced at the integration SHA; builders verify `npm ci` against it in an isolated checkout rather than running on a copied pre-D0 `node_modules`.
- Route subtrees: WP-09 owns `harness/**` except `runs/**` (WP-10) and `schedules/**` (WP-11). WP-02 owns the single registration of the retention job and run/step purge; WP-03 owns the artifact purge handler; WP-11 only calls them. WP-11 owns all cron route edits, reconciled with r9c.

### A.4 Migration integrator and timestamp plan (C-04)
- Single migration integrator: the coordinator. No builder edits `drizzle/meta/_journal.json`, `src/db/migrations.generated.ts` or snapshots; builders deliver SQL plus a dependency declaration.
- r9 ledger (all four worktrees used journal `idx:22`; r9a, r9b and r9d shared `when:1796600000000`): composed as r9a `1796600000100`, r9b `1796600000200`, r9c `1796600000300`, r9d `1796600000400`, journal indexes 22 to 25 in that order, file names keeping their letter suffix. Drizzle's migrator skips any migration whose timestamp is not above the latest applied one, so any staged DB that already applied r9c at `...300` is checked and reconciled explicitly (applied identity preserved). Production applied through 0021 only (R7 report), so there it is forward-only; staged DBs are rebuilt or reconciled before testing.
- Harness migrations follow, numbered by the integrator at merge in dependency order, unique and increasing from `1796600001000` in steps of 100, journal indexes from 26. The `0030_h<NN>` names in 5.4 are working names.
- Data API: confirm, and if unused disable, the Supabase Data API; otherwise harness tables live in an unexposed schema or carry explicit grants and function execute revokes inside the SAME migration transaction as the table, under the real migration role (an earlier sweep does not protect later tables). Gate: fresh install, last-production upgrade, each staged upgrade and migrate-again on real Postgres 17, with assertions for every named invariant (including H2 historic audiences) and REST/RPC denial for `anon` and `authenticated`; embedded SQL rebuilt and verified, because PGlite can mask journal problems.

### A.5 Revised packages: Wave 1 and deferrals
| WP | v2 scope | Wave |
|---|---|---|
| WP-01 Contract v0 (core + security, merged with 06a) | contract, lazy metadata-only registry, adapter allowlist, deny-unknown permissions, outbound serialiser, reader, `ChartSpec`, scripted-plan kit, effect inventory | Wave 1, first; others start offline on its mocks once the contract assertions pass |
| WP-02 Runtime | state machine, fencing, bounded units, durable outcomes, cost ledger, per-browser poll endpoint (no SSE), emergency gate, user-triggered resume; no timers | Wave 1 |
| WP-03 Artifacts | lazy print/PDF and CSV, private direct delivery, ACL manifest, byte reservation, purge handler, dedicated bucket | Wave 1 |
| WP-05 Metrics and owner exceptions | vetted metric catalogue, the "Needs attention" panel, fixed collection and attendance reports, hand-computed oracle | Wave 1 |
| WP-09 Workspace-lite | skill-form launcher on the existing home, recent runs, approvals, Confirm card, accessibility and 390 px | Wave 1 on mocks |
| WP-14 Evals and gates | tiered eval, coverage-report matrix, canary-capture harness, red team, release packet script | Wave 1, continuous |
| WP-06b Integration | one reviewed integration commit across model paths and the confirm lifecycle, after r9 SHAs merge | Wave 2 |
| WP-07 Paper studio | weekly MCQ/numeric workflow on r9d snapshots, public-only model input, key separation | Wave 2 |
| WP-08 Ops documents (reduced) | single-student reissue of receipts, report cards and certificates, no batch zips | Wave 2 |
Deferred behind measured demand (design kept in 5.4, not started): WP-04 research (Stage 3), WP-10 board and skills beyond the launcher, WP-11 schedules and timed digests, WP-12 ingest, memory and FTS (local extraction and dry-run mapping first), WP-13 planners (deterministic absence list first; optimisation and contact-link export separately gated). Wave 1 is 6 builder packages and Wave 2 is 3; the rest of the 20-agent capacity goes to Codex review slots, canary and red-team agents, bug hunts and integration checks.

### A.6 Codex r6 disposition
Verdicts: accepted = adopted as written or equivalently; changed = adopted with a different mechanism or narrower scope (reason given); rejected = none. Totals: 35 accepted, 3 changed, 0 rejected.
| ID | Verdict | Where handled |
|---|---|---|
| C-01 provider boundary at reader | accepted | A.2 provider boundary; WP-01 serialiser; A.8 canary gate |
| C-02 influence via structure | accepted (per-turn guard kept until proof) | A.2 authority, run modes; field-level exception and checkbox removed |
| C-03 stale authorisation | accepted | A.2 authority, ACL manifest, session-gated downloads |
| C-04 migration composition, Data API | accepted | A.4; coordinator sole integrator; r9a..d timestamps |
| C-05 Hobby eligibility | accepted | A.1 Gate 0; D-A |
| H-01 egress sinks | accepted | A.2 provider boundary (public search own context, legacy web moved onto it) |
| H-02 aliases | accepted | A.2 random per-run aliases, sealed mapping |
| H-03 permission gates | accepted | A.2 analytics and FTS predicates, access matrix |
| H-04 compound effects | accepted | A.2 effects set, `generate_test` split, adapter allowlist |
| H-05 Confirm | accepted | A.2 Confirm |
| H-06 lease not exactly-once | accepted | A.2 runtime (fencing, unknown-outcome state) |
| H-07 scheduled runs | accepted | A.2 scheduling; Release 1 digest on login |
| H-08 Hobby execution | changed: no queue promise; user-triggered resume in Release 1; Queues or Schedules PoC at Stage 3; the beta limits Codex cites stay "verify" because I could not confirm them | A.2 runtime, A.1 Stage 3 |
| H-09 transport limits | accepted | A.2 files; 3 MiB |
| H-10 storage exhaustion | accepted | A.2 footprint; 50 MB DB and 200 MB artifacts initial caps |
| H-11 bundle | accepted | A.2 bundle; print/PDF and CSV only in Release 1 |
| H-12 upload limits, publication | accepted | A.2 ingestion |
| H-13 memory, citations | accepted | A.2 memory and citations |
| H-14 costs | accepted | A.2 cost; 8 attempts per run, 1 pro |
| H-15 SSE and capacity | changed: 3 s per-browser poll instead of SSE at 700 ms; SSE only after proof | A.2 progress |
| H-16 wrong answers, scoring | accepted | A.2 quality; MCQ and numeric only |
| H-17 backup and deletion | accepted | A.2 backup; A.8 restore drill |
| H-18 contract and ownership | accepted | A.3 (WP-01 + 06a merged) |
| H-19 r9 intake | accepted (r9 refs confirmed to have no commits) | A.3 |
| H-20 migrations, schema, deps | accepted (aggregate schema export replaces glob-only) | A.3, A.4 |
| H-21 WhatsApp | accepted | A.2 provider boundary |
| M-01 owner exception lists | accepted | A.1 Release 1; WP-05 |
| M-02 last-mile release | accepted | A.2 scope reduction |
| M-03 oversized scope | changed: three UI directions kept only as design options, lite A + lite B ship, crossover replaced by observed demo sessions | A.2 scope, A.5 |
| M-04 eval matrix | accepted | A.2 matrix |
| M-05 eval reliability and cost | accepted | A.2 live evals |
| M-06 paper thresholds | accepted | A.2 paper quality |
| M-07 analytics oracle | accepted | A.2 analytics |
| M-08 state machine, kill switch | accepted | A.2 progress |
| M-09 English-only cutover | accepted | A.2 scope reduction |
| M-10 research scoring | accepted | A.2 research |
| L-01 generated counts | accepted | A.2 scope reduction |
| L-02 mobile cues | accepted | A.2 scope reduction |

### A.7 Decisions needing the owner
These supersede section 7 where they overlap. Each has a recommended default; none is applied by this plan.
| # | Decision | Why it matters | Recommended default |
|---|---|---|---|
| D-A | Hosting for real centre use | Vercel Hobby is for personal, non-commercial use only (Vercel terms; KNOWN-RISKS #1). Real attendance and parent communication at a paying centre is operational use even before the first fee is recorded, and losing the deployment loses the whole management system. Pro starts at about US$20 per month plus usage (verify) | Hobby stays for demo and test only. Choose and pay for a suitable commercial host before any real record is entered, then rerun hosting and privacy gates on that configuration. Not a harness decision, but harness Gate 0 depends on it |
| D-B | Provider data approval (C-01) | Today the gateway (OpenCode Go to DeepSeek) can receive identifiable text; the harness will add more paths | Approve public-only model input and deterministic private reports at launch. Approve P1/P2 fields only one field and purpose at a time, in writing, after you have the provider's retention and handling terms. Names, phones, guardians, DOB and documents never leave |
| D-C | Which first-release capabilities to ship | See A.1 | Ship exactly Release 1: Needs-attention panel, fixed collection and attendance reports, weekly MCQ/numeric paper with print/PDF and CSV, skill forms. Everything else (research, schedules, OCR, memory, board, student access, planners) waits for measured demand |
| D-D | Research and web provider | Needs a key and a credit budget; Stage 3 only | Decide at Stage 3; default Firecrawl with a daily credit ledger and public-only queries |
| D-E | Budget in rupees and units | Pilot caps (A.2 cost) | 8 model attempts per run, 1 pro call, owner-set monthly rupee cap enforced by the ledger; you set the number |
| D-F | Backup and restore drill | Needed before Gate 0 | Logical dump plus encrypted off-site copy of objects and one restore drill on a throwaway database |
| D-G | Scheduler and unattended runs | Stage 3 | None in Release 1 (digest on login). Decide after the Queues/Schedules PoC measures real limits |
| D-H | Student and parent access | Minors (KNOWN-RISKS #13) | Staff only; no free-text AI for parents; student pilot only after a minors' data policy and teacher-owned content exist |
| D-I | Step-up for risky writes | Bulk and money | Password re-entry at 20 or more rows or Rs 10,000 or more in aggregate |
| D-J | English only, and naming | Product | Enforce English; nav says "Workspace", dock says "Assistant"; the word agent appears only in admin settings |
Section 7's D2 to D16 stay as background; where they differ (D1, D3, D7, D12 and the data-class wording), this table and A.2 win.

### A.8 Release evidence packet and combination gate
One packet preserves: the final migration ledger and real Postgres upgrade checks (A.4); per-function traced size, memory and timing; bytes, credits and token budget observations; separate counts for deterministic and live evals; operator recovery evidence; the restore drill; the provider canary capture. Unmeasured items stay gates for their features: provider contract and pricing, Sandbox and Python limits, Firecrawl and Jina credit terms, exact bundle and OCR performance, current free-project configuration.
Combination tests that gate rollout (inert synthetic canaries; each proves the permitted path, the blocked path and state after retry): owner research then notice or fee; admin public search plus legacy generator with a pasted URL carrying a canary; teacher PDF/scan to studio; teacher FTS or `expand` across reassignment; student notes and practice (published vs unpublished, key vs paper, batch transfer); parent result with child switch and unlink while a link is open; admin and teacher schedule under role churn and triple ticks; two staff on one attendance occurrence with a stale preview; owner fee, payment and refund with crash after ledger commit; worker and deploy mid-run (fenced stale worker); report and notice link after the recipient list changes; sensitive output across PDF/CSV/XLSX/HTML/PNG, notification and backup; quota exhaustion, Supabase 429 or read-only and six tabs with a resume storm; previous-production to current upgrade with Data API checks before and after migrations.

---
## 0. Where we start (read this first)

What exists (all in `src/server/ai/**`, 2.7k lines):
- `agent/loop.ts`: bounded tool loop (6 steps, 4 tools/step, 120 s), `wrapToolResult` delimiters, per-turn taint (`ToolDefn.untrustedText` -> no write prepared in a tainted turn), one preview per turn, JSON-action fallback, 10-message history (30 days).
- `agent/tools.ts` (498 lines): `ToolDefn {name, perm, kind: read|write, schema, untrustedText, prepare(), execute()}`; 14 tools (`list_batches`, `find_students`, `fee_dues`, `top_dues`, `attendance_status`, `list_tests`, `list_paper_sources`, `add_student`, `record_fee`, `mark_attendance`, `post_notice`, `publish_test`, `ask_user`) including `generate_test`, registered from `testgen/tool.ts` by a side-effect import. `toolsFor(role)` filters by `can(role, perm)`.
- `agent/pending.ts`: single-use confirmation token bound to user + SHA-256(payload), 10 min, claimed by conditional UPDATE.
- `agent/call.ts`: `callModel` = kill switch, per-branch `ai_switches`, per-user caps (80/h, 40/min assistant) under an advisory lock, `ai_calls` row with a pseudonymised prompt copy.
- `agent/llm.ts`: `ChatLlm` seam (OpenAI tools format, 3 s gateway probe, scripted provider for CI).
- `testgen/**`: PDF/paper ingest (`unpdf`), bank, generator, independent solver pass, flags, review, print pages at `/tests/generator/[id]/print`; optional Firecrawl search (`web.ts`).
- Infra we can reuse: `jobs` table + `registerJob` + `kickDrain()` (after() based drain), `report_exports` (bytea artifacts), `storage/` (R2, Supabase Storage, demo; signed short-lived links), `lib/file-sniff.ts`, `lib/rate-limit.ts` (in memory), `scripts/ai-eval/**` (56 cases, baseline gate), `src/components/shell/command-palette.tsx` (cmdk), design system in `docs/DESIGN-SYSTEM.md` (red and white, no gradients).

What is weak and is being fixed on r9-a..r9-d right now (security review r2, H1-H6, M1-M14, L1-L4): H1 identifiable data to the model (pseudonymising what the MODEL sees), H4/M7/M8 test-generator integrity, H5/M2/M3 confirmation truthfulness and object-state binding, M1 taint bypass by attendance/batch reads, M5 PDF parse limits, M6 web quota not atomic, M11 cron secret, L1/L2 retention. The harness depends on these fixes. Section 5 defines an "R9 intake" checklist each package runs before building on a fixed area; Wave 1 touches none of the files r9 edits (`agent/loop.ts`, `agent/call.ts`, `agent/tools.ts`, `testgen/**`, `pending.ts`, `pseudonym.ts`, `lib/permissions.ts`).

Opinionated headline decisions:
1. Strangler, not rewrite. New code lives in `src/server/harness/**`; the current assistant keeps working through an adapter and is migrated onto the harness core only in Wave 2, after r9 lands.
2. Typed document model ("DocSpec") instead of letting the model write layout. The model emits validated JSON blocks; code renders PDF/DOCX/HTML/XLSX/PPTX. Accuracy and safety come from code, not prose.
3. Dual-context security (privileged planner vs quarantined readers): raw web/PDF/student text never reaches the context that can call write tools. This replaces the blunt "any untrusted read blocks all writes" rule with something that still lets research and paper-building be useful.
4. [v2: withdrawn, see A.2 runtime] No queue product. Long work = leased, checkpointed "advance" calls that chain themselves with `after()`, plus a free external tick. Works on Hobby; trace in Postgres.
5. Scoped tools only: no arbitrary shell, no arbitrary SQL, no browser automation, no outbound messages without a person pressing Confirm.
6. Ship dark: every capability behind a flag and the existing per-centre `ai_switches` model, default OFF, owner-only first.

## 1. Capability catalogue

Legend. Value: H/M/L for a coaching centre. Feasibility = on Vercel Hobby (fluid compute: 300 s `maxDuration` already used by `/assistant`, 250 MB unzipped function limit, about 2 GB memory, ~4.5 MB request body, crons daily only per the repo's own notes in `src/server/kick.ts`) and Supabase free (500 MB DB, 1 GB storage). Risk: the worst realistic failure. WP = owning work package (section 5). Figures marked "verify" must be re-checked by the owning agent against current vendor docs before building (Context7 / vendor docs).

### 1.1 Research and knowledge
| ID | Capability | Value | Feasibility on free tiers | External service / free option | Risk | WP |
|---|---|---|---|---|---|---|
| C01 | Deep web research with citations (plan sub-questions, search, read, cross-check, cited brief) | H | Good: chunked advance (section 2.4); each step is one provider call; 4 min deep mode over 2 or 3 advances | Firecrawl search/scrape (already wired, key optional, free credits are limited, verify); Jina Reader (free tier, rate limited, verify); Wikipedia and arXiv APIs free | Injection via pages (high), cost, wrong citations | 04 |
| C02 | Citation verifier: every claim sentence carries a source id and a verbatim quote; code checks the quote occurs in the fetched text | H | Pure code | none | Low | 04 |
| C03 | Syllabus and exam-pattern lookup (SSC, JEE, NEET, state boards) into a stored "exam profile" | H | Good | same as C01 | Stale or wrong patterns; label with fetch date | 04, 07 |
| C04 | Past-paper discovery and ingestion (find, show, add to source library after Confirm) | M | Good; existing `useWeb` path | same | Copyright; store link + extracted text only, show source | 04 |
| C05 | Per-centre memory and notes ("our batch naming", "Sir prefers 4 options", exam calendar) | H | Postgres rows, tiny | none | Memory poisoning from untrusted text; memories are proposals needing Confirm | 12 |
| C06 | Semantic search over the centre's own notes/papers (RAG) | M | pgvector is on Supabase free; embeddings need a provider (verify gateway offers one); fall back to Postgres full-text (`tsvector`) which is free and good enough for English | Postgres FTS (default), pgvector later | Cross-user leakage; scope filter in SQL | 12 |

### 1.2 Document and artifact generation
| ID | Capability | Value | Feasibility | Service / free option | Risk | WP |
|---|---|---|---|---|---|---|
| C10 | Question paper PDF with answer key and worked solutions (MCQ, numeric, short answer, sections, instructions, OMR sheet) | H | `pdf-lib` + `@react-pdf/renderer` (pure JS, about 3 MB bundle, 1 to 3 s for 4 pages); math via KaTeX/MathJax-to-SVG | none; chromium (`@sparticuz/chromium-min`, about 60 MB, 3 to 6 s cold) only as a fallback for high-fidelity HTML | Wrong key printed (mitigated by C21), layout overflow | 03, 07 |
| C11 | DOCX export of the same DocSpec (editable paper, circular, lesson plan) | H | `docx` npm, pure JS | none | Low | 03 |
| C12 | XLSX/CSV exports (fee ledger, attendance matrix, marks sheet) with formula-injection guard | H | `exceljs` (verify size) or CSV; 5 MB cap | none | CSV/formula injection from student text | 03, 05 |
| C13 | PPTX (parent-meeting deck, results day deck) | L | `pptxgenjs`, pure JS | none | Low | 03 |
| C14 | Report cards, progress reports, certificates, fee statements, receipts re-issue | H | Templates over DocSpec; data from existing server functions | none | Receipt identity drift (r2 H3, r9) | 08 |
| C15 | Notices, circulars, timetables (printable week grid), lesson plans, syllabus trackers | H | Same | none | Low | 08 |
| C16 | Charts in documents and chat (bar/line/heatmap) | M | Vega-Lite spec validated by schema -> SVG server-side -> PNG via `@resvg/resvg-wasm` for PDFs (verify bundle); UI renders SVG with Recharts-free path | none | SVG script injection (sanitise; only our renderer emits SVG) | 03, 05 |
| C17 | Artifacts library (list, search, pin, share to role, download, expire) | H | Table + storage; retention rules | Supabase Storage 1 GB (existing `storage/supabase.ts`) | Storage fill; per-user and per-centre byte caps | 03 |

### 1.3 Tests, questions, validation
| ID | Capability | Value | Feasibility | Service | Risk | WP |
|---|---|---|---|---|---|---|
| C20 | Test/question generation from sources, syllabus, weak-topic data (already exists; extended with blueprints: topic weightage, difficulty mix, Bloom level, section structure) | H | Chunked; 20 questions about 40 to 90 s today | DeepSeek | Hallucinated facts | 07 |
| C21 | Self-check solving: independent solver (flash) + second solver (pro) + code verification for arithmetic/algebra (safe evaluator), disagreement -> flag | H | Already partly there (`testgen/checks.ts`, `review.ts`); add ensemble and numeric recompute for every numeric/answer-bearing question | none | False agreement (both wrong); gold-set eval measures it | 07, 14 |
| C22 | Difficulty calibration: predict difficulty, then compare with real attempt data (`testStats`, attempts) and re-tag; flag items students all miss or all get right | M | SQL aggregate + small model pass | none | Small n (centre size) -> show confidence | 07 |
| C23 | Distractor quality and duplicate/near-copy detection across bank and sources (exists; widen) | M | Code | none | Low | 07 |
| C24 | Code test cases for programming classes (input/output cases validated by running a reference solution) | L-M | QuickJS-WASM for JS only; Python needs Vercel Sandbox (verify Hobby: 45 min session cap, 10 concurrent, network policy deny-all) | Vercel Sandbox, gated | Sandbox escape, cost, abuse | 07, 06 |
| C25 | Marking assistance: auto-score MCQ/numeric (exists), suggest scores for short answers with a rubric; teacher approves | M | Model pass + rubric; always human final | none | Bias, wrong marks; never auto-publish | 07 |
| C26 | Doubt bank and model solutions for homework | M | Same engine | none | Wrong solution shown to students; teacher review gate | 07 |

### 1.4 Data, analysis and planning over the centre's own data
| ID | Capability | Value | Feasibility | Service | Risk | WP |
|---|---|---|---|---|---|---|
| C30 | Scoped analytics: typed "metric" tools (fee collection by period/batch/mode, dues ageing, attendance rate, test score distributions, enrolment funnel, teacher load) returning aggregates, optionally a pseudonymised student list | H | Calls existing server functions (`src/server/analytics.ts`, `reports.ts`, `fees.ts`, `stats.ts`) so scope rules are inherited; no raw SQL | none | Over-broad data to the model (use D1 aggregates by default) | 05 |
| C31 | Ad-hoc query DSL (filters, group-by, date ranges over a fixed catalogue of views compiled to Drizzle with a hard row cap and statement timeout) | M | Doable; do NOT expose SQL | none | Scope bypass; cartesian joins; compile only from whitelisted views | 05 |
| C32 | Forecasting: monthly fee collection projection, dropout/attendance-risk scores (transparent rule + simple logistic, shown with reasons) | M | Pure TypeScript statistics, no ML service | none | Labelling a child "at risk" wrongly; show as hint to a teacher, never to parents | 13 |
| C33 | Timetable optimisation (rooms, teachers, clashes, holiday closures; suggest, never apply) | M | Constraint search in code (small instance, greedy + local search), results as preview batches via existing `timetable.change` paths | none | Wrong schedule; always a Confirm preview | 13 |
| C34 | Data quality audit (duplicate students/phones, missing guardian numbers, orphan enrolments, fee plan gaps) with fix proposals | M | SQL checks via scoped tools | none | Mass-change risk; fixes are previews | 05 |
| C35 | Natural-language report builder saved as a "recipe" (rerunnable) | M | Stored tool-call graph, no model needed to rerun | none | Stale recipes; version them | 05, 11 |

### 1.5 Understanding files
| ID | Capability | Value | Feasibility | Service | Risk | WP |
|---|---|---|---|---|---|---|
| C40 | PDF text extraction (exists, with page/size caps after r9 M5) | H | `unpdf` | none | Parser DoS: cap bytes/pages BEFORE parsing | 12 |
| C41 | OCR of scanned papers and photographed handwritten marksheets | M-H | `tesseract.js` (WASM, English, about 4 to 10 MB model asset, 3 to 10 s per page in a function, verify) or a vision-capable model if the gateway offers one (DeepSeek has none) | tesseract.js default; vision model via gateway optional | Low accuracy on handwriting; always show extracted text for correction | 12 |
| C42 | Bulk import understanding (map CSV/XLSX columns, dry-run validation, error report) on top of existing `imports.ts` | H | Existing pipeline; model only proposes the column mapping | none | Zip bombs in XLSX/DOCX; bound uncompressed size | 12 |
| C43 | DOCX/PPTX/XLSX reading (extract text and tables) | M | `mammoth` or zip + XML in code, with uncompressed-size limits | none | Zip bomb, macro files (reject `.docm/.xlsm`) | 12 |

### 1.6 Communication, scheduling, autonomy
| ID | Capability | Value | Feasibility | Service | Risk | WP |
|---|---|---|---|---|---|---|
| C50 | Communication drafts (fee reminders exist; add absentee follow-ups, result announcements, event notices, parent letters). Never sent by the model; output is a draft artifact plus WhatsApp click-to-send links (`src/lib/whatsapp.ts`) or a notice preview | H | Cheap | none | Wrong recipient, tone; the Confirm card lists recipients (count + pseudonym list) | 13 |
| C51 | Multi-step plans with a visible run trace (plan, steps, timings, costs, sources, artifacts) | H | Section 2 | none | Trace leaks PII; trace stores pseudonymised args | 02, 09 |
| C52 | Long-running background runs (research 4+ min, 40-question paper, term report cards for 200 students) | H | Leased advance chain (2.4) | none | Runaway; hop and budget caps | 02, 11 |
| C53 | Scheduled agents ("every Monday 7 am: attendance digest for the owner", "month end: dues report") | H | Hobby has daily crons only; use an external free tick (Supabase pg_cron + pg_net, or GitHub Actions schedule, or cron-job.org; verify; owner decision D7); plus lazy "run on next login" fallback | see D7 | Unattended runs: W0 (artifact/draft) only, never writes | 11 |
| C54 | Skills / saved prompts ("Create weekly test for batch X": a form that fills a plan) | H | JSON templates in repo + centre-defined ones in DB | none | Template injection; templates are data not code | 10 |
| C55 | Approvals inbox for agent proposals (one place for all pending Confirm cards across runs) | M | Existing `ai_pending_actions` + list view | none | Stale proposals; 10 min expiry stays | 09, 10 |

### 1.7 Sandboxed computation (evaluation)
| Option | What it gives | Hobby/free fit | Verdict |
|---|---|---|---|
| None, scoped tools only | Everything in 1.4 | Perfect | Default for v1 |
| `quickjs-emscripten` (WASM JS engine, memory and CPU limits, no network, no fs) | Model-written formulas, data reshaping, safe numeric re-check, JS test cases | Runs in a function; adds about 1 MB; 30 to 100 ms start | Recommended in Wave 2 (WP-06 owns the sandbox contract, WP-05/07 use it) |
| Pyodide (Python WASM) | pandas-lite, Python test cases | 10+ MB, 3 to 8 s cold, memory heavy | Not v1 |
| Vercel Sandbox (Firecracker microVM; Hobby: 45 min sessions, 10 concurrent, `networkPolicy: 'deny-all'`, usage quota, verify) | Real Python/Node, matplotlib, running student-style code, document conversion | Free monthly allowance is limited; needs Vercel OIDC token in env | Gated stretch (Wave 3), owner decision D6; no DB access ever, data goes in as exported files |
| Headless Chromium in a function | HTML to PDF fidelity, screenshots | 60 MB, 3 to 6 s cold; fits 250 MB | Fallback renderer only |

### 1.8 Students and parents (careful)
Students are minors (KNOWN-RISKS #13). Default: no free-text LLM for parents; students only after teacher-owned content exists. Recommended phased offering, all read-mostly, all behind separate flags and `ai_switches` rows (`student_helper`):
- S1 "Explain my result" (student/parent, own attempts only): template + model explanation of wrong answers from the stored solutions; no new facts; pseudonymised by construction (own data only, no name sent).
- S2 "Practice me" (student): picks questions from published bank by weak topics; no generation of new answers, so no hallucinated keys.
- S3 "Ask about this note" (student): RAG over published content items of the student's own batches only; answers must quote the note; refuses otherwise.
- P1 (parent): existing cards only (fees due, attendance, next class) rendered by code with no model; the harness never gives a parent a write tool.
Not offered: any student/parent tool that reads other students, any web access, any artifact sharing, any write other than "start practice attempt".

## 2. Harness core architecture

Directory layout (new): `src/server/harness/{core,runtime,tools,artifacts,research,analysis,security,studio,ops,schedule,memory}/`, `src/db/harness/*.ts` (tables, one file per package so schema edits never collide; WP-01 changes `drizzle.config.ts` `schema` to `["./src/db/schema.ts", "./src/db/harness/*.ts"]` once), `src/app/api/harness/**`, `src/app/(app)/harness/**`, `src/components/harness/**`, `docs/harness/**`, migrations `drizzle/0030_h<NN>_<name>.sql` (idempotent, additive; `meta/_journal.json` is renumbered by the integrator at merge).

### 2.1 Tool registry and schemas
Extend today's `ToolDefn` into `HarnessTool` (in `core/tool.ts`, WP-01):
```
HarnessTool<I, O> {
  name, description, version,
  perm: Permission,                 // existing permission, checked at offer time AND at execute time
  input: ZodType<I>, output: ZodType<O>,
  capability: "read_own" | "read_untrusted" | "compute" | "write_artifact" | "write_domain" | "write_money" | "egress",
  data: { reads: DataClass[], emits: DataClass }   // D0 public, D1 centre aggregates, D2 pseudonymised student rows, D3 identifiers
  taint: { produces: boolean, requiresClean?: boolean },
  cost: { modelCalls?: number, webCalls?: number, estSeconds: number },
  concurrency: "parallel_safe" | "serial",
  idempotent: boolean,
  prepare?(ctx, input): Prepared,   // writes: preview first (as today)
  run(ctx, input): O | AsyncIterable<Progress | O>,
  render?(output): Card[]           // UI cards, no model involved
}
```
Rules: (a) every tool has a zod `output` schema; results are validated before they enter the context. (b) `capability` drives policy (section 3), not the tool author's discretion. (c) Tools register by file: `scripts/gen-tool-manifest.ts` (like `embed-migrations.ts`) globs `src/server/harness/tools/**/*.tool.ts` into `tools.generated.ts`, so no two packages edit one barrel file. (d) An adapter (`core/legacy-adapter.ts`) exposes the 14 existing `ToolDefn`s as `HarnessTool`s without editing `agent/tools.ts`. (e) The offered tool list is per role AND per run mode (chat, scheduled, research quarantine) and capped at about 24 tools per model call (DeepSeek tool selection degrades with many tools); beyond that use a router tool group ("research", "documents", "analytics", "studio") chosen by a cheap first step.

### 2.2 Planner / executor loop
- Two modes in one engine. Reactive (today's loop): think, call tools, answer; max 8 steps. Plan-execute (new, for multi-step goals): step 0 produces a typed plan `[{id, goal, tool_group, depends_on, expected_artifact}]` validated by zod and shown to the user as a collapsible plan; the executor runs ready steps (parallel where `depends_on` allows, cap 4), each step is a small reactive sub-loop with its own budget; a final "assemble" step produces artifacts. Replan at most twice on step failure.
- Ask-user is a first-class pause (`waiting_input`), as `ask_user` is today; a Confirm card is `waiting_confirm`. Both release the function; resuming is another advance.
- Parallel tool calls: allowed for `parallel_safe` tools, max 4 concurrent (DB pool and provider limits); results appended in original call order so traces are deterministic.
- Retries: model call: 1 retry on timeout/5xx with jitter, then escalate (flash -> pro) once, then fail the step with a visible error. Tool call: retry only `idempotent` tools, max 2. Schema repair: invalid tool arguments get one repair turn with the zod error (as `runTool` does), then a hard stop.
- JSON mode and repair: where the gateway honours `response_format: json_schema`, use it for DocSpec/plan generation; otherwise validate-and-repair twice. (The existing `jsonActionFallback` stays.)
- DeepSeek specifics from R7: flash spends tokens reasoning, so never set `max_tokens` below 1000; keep `temperature` 0 for tool turns, 0.3 for drafting prose; send `stream:false` (9Router returns empty/SSE otherwise) until a probe proves streaming works on the gateway.

### 2.3 Model routing
| Task | Model | Why |
|---|---|---|
| tool choice, clarification, short answers, plan | flash | 2.6 s median, 55/56 on eval |
| drafting prose/DocSpec, summarising pages | flash | cheap |
| solver pass 1, schema repair first attempt | flash | |
| solver pass 2 (independent), research synthesis, hard plans, failed-flash escalation | pro | 5.3 s, used where accuracy beats speed, max 1 pro call per step |
| arithmetic and algebra checking | code (safe evaluator / QuickJS) | exact, free |
Routing is a pure function `route(task, budgetLeft, attempt) -> model` in `runtime/route.ts` with a config table in `prompt-config.json` style versioned JSON (so evals can compare policies). Env: `AI_MODEL` (flash) and new `AI_MODEL_DEEP` (pro); both on the same key.

### 2.4 Run engine [v2: replaced by A.2 runtime; chaining and 270 s lease withdrawn]
Problem: Hobby has no minute crons and no queue product we can rely on, functions cap at 300 s, and the browser may close. Solution (no new service):
1. `POST /api/harness/runs` validates (perm, flags, budgets, one active run per user), inserts `harness_runs(status='queued')`, returns `202 {runId}` and calls `after(() => advance(runId))`.
2. `advance(runId)` takes a lease (`lease_token`, `lease_until = now + 270 s`, conditional UPDATE, so two advances never run one run), executes steps until about 240 s elapsed or the run pauses/finishes, writes every step to `harness_steps` BEFORE moving on (checkpoint), and if work remains calls `after(() => fetch(self + /api/harness/runs/:id/advance, HMAC header))`. Hop cap 12 per run (about 48 min) and every hop re-checks kill switch, budgets and cancellation.
3. Safety nets: the browser also calls `advance` on open (idempotent, lease protects); `/api/cron/harness-tick` (CRON_SECRET, strict, fail closed when unset: r2 M11) picks runs with expired leases and due schedules, called by the daily Vercel cron AND the free external tick (D7).
4. Cancellation: `harness_runs.cancel_requested` checked between steps; a step that is mid-model-call finishes then stops.
5. Everything resumable: a step is a pure function of (run state, step input); a crash re-runs the last unfinished step (tools flagged non-idempotent record an `effect_key` first so a retry cannot double-write; this is how `record_fee` already uses `ai-<action id>`).

### 2.5 Streaming and the run trace [v2: 3 s per-browser poll, no 700 ms SSE; see A.2]
- Persisted trace first: `harness_steps(run_id, seq, kind, tool, args_redacted, result_digest, result_ref, status, latency_ms, tokens_in, tokens_out, model, taint_in, error, started_at)` and `harness_events` is just a view of steps plus artifacts.
- Transport: `GET /api/harness/runs/:id/events?after=<seq>` Server-Sent Events; server polls the table every 700 ms for up to 55 s, then closes; the client reconnects with `Last-Event-ID`. This survives serverless time limits and tab reloads, and works with the advance chain because the stream only reads. Event types: `run.started`, `plan.created`, `step.started`, `step.finished`, `text.delta` (only if token streaming is ever enabled), `artifact.created`, `confirm.required`, `run.waiting`, `run.done`, `run.failed`.
- Token streaming is a later optimisation behind a gateway probe; the user-visible latency goal is met by showing step events within 1.5 s and partial artifacts (e.g. questions as each chunk validates).

### 2.6 Context management
- Context budget target 24k tokens per model call (flash handles more, but latency and accuracy degrade). System prompt + tool defs about 3k; history: last 6 turns as summaries; a rolling run summary replaces old steps.
- Tool results enter the context as digests (<= 1.5k chars, schema-aware: counts, top rows) with a `ref` to the full stored result; a built-in `expand(ref, range)` tool lets the model page through (still wrapped in `TOOL_DATA` delimiters). Raw untrusted text never enters the planner context (section 3.2); quarantined readers return typed fields.
- Run-level scratchpad (`harness_runs.state` jsonb): plan, resolved entities (pseudonym ids, batch ids), artifact ids. Entities are passed by id, not by re-describing.
- Per-centre memory (C05) is injected as at most 15 short, trusted, owner-approved lines.

### 2.7 Artifact storage [v2: caps and inline bytea withdrawn; see A.2 files]
`harness_artifacts(id, run_id, owner_user_id, kind, title, mime, bytes, sha256, storage_kind, storage_key, data bytea (<= 256 KB), docspec jsonb, sources jsonb, pinned, tainted, visibility(owner|staff|admins), expires_at, created_at, deleted_at)`.
- Small artifacts inline (`data`); larger ones go through the existing `storage/` adapters (R2 or Supabase Storage) with signed short-lived links (`/api/files/<token>` style). Caps: 10 MB per artifact, 150 MB per user, 600 MB per centre (Supabase free is 1 GB); the DocSpec JSON is kept so a PDF can be re-rendered or converted to DOCX without the model.
- Retention: runs/steps 90 days, artifacts 180 days unless pinned, daily purge job (registered through `registerJob`, like the retention job). Deletion removes storage objects (r2 L1).
- Download headers: `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`; HTML/SVG previews only inside a sandboxed iframe with CSP `default-src 'none'`.

### 2.8 Budgets and rate limits [v2: pilot caps and ledger in A.2 cost]
Move from in-memory to DB-backed counters (KNOWN-RISKS #7: per-instance limits are weak). `harness_usage(day, scope(user|centre), model_calls_flash, model_calls_pro, tokens_in, tokens_out, web_calls, artifact_bytes, sandbox_seconds)` updated atomically; a reservation row before each paid call (the pattern `callModel` already uses, extended to web calls: r2 M6). Default caps (owner-tunable): per user per hour 80 flash + 8 pro + 12 web; per run 40 model calls, 20 web calls, 12 hops, 8 artifacts; per centre per month 6,000 model calls and 200 web calls (D12). One active run per user (owner 2). Schedules count against the centre cap and stop themselves at 80 percent with a notice to the owner.

### 2.9 Evals as a first-class component
Reuse `scripts/ai-eval/` (cases, baseline gate, improve loop) and extend: new case families E1-E10 (section 6), a scripted provider that can play multi-step plans deterministically (`harness/test-kit/scripted-plan.ts`), a golden-file harness for documents, and `npm run harness:eval -- --gate`. The gate compares against `scripts/ai-eval/baseline.json` style files per family. The `improve` loop may propose prompt/config changes; production reads only committed config (unchanged principle from `agent/config.ts`).

## 3. Security model for a high-capability agent

Threat model in one line: the more the agent can do (web, files, documents, schedules), the more every piece of text it reads becomes an attacker's steering wheel, and the more a single mistaken or hijacked step can cost money, leak minors' data or publish a wrong answer key. Design principle: the model proposes, code disposes. Authority comes from the signed-in person and server-side policy, never from text.

### 3.1 Capability classes and the policy table
Every tool declares one class; the run engine (not the model) enforces the table.
| Class | Examples | Allowed in a clean turn | After untrusted input was read in this run |
|---|---|---|---|
| read_own | `fee_dues`, `metric_*`, `attendance_status` | yes | yes, but results are labelled by data class |
| read_untrusted | `web_search`, `read_page`, `read_source_doc`, student free text, notices text | yes (planner never sees raw text, 3.2) | n/a |
| compute | QuickJS, chart render, DocSpec render | yes | yes (no side effects) |
| write_artifact | create PDF/DOCX/XLSX artifact, draft notice text | yes | yes, artifact is marked `tainted` and shows a banner; cannot be auto-published |
| write_domain | `add_student`, `mark_attendance`, `post_notice`, `publish_test`, timetable change | preview + Confirm | blocked in this run; the user re-sends (today's TAINT rule, kept) UNLESS every field of the payload derives from the user's own message or trusted DB reads (field-level provenance, 3.3) |
| write_money | `record_fee`, refunds | preview + Confirm (+ step-up above a threshold) | blocked, no exception |
| egress | any tool that sends data out (web query containing run data, email, future WhatsApp API) | only D0 data, query firewall (3.5) | blocked |
Zero-tolerance rule ("lethal trifecta"): a single run may never hold private data (D2/D3), untrusted content AND an egress-capable tool at once. The engine checks this when assembling the tool list for each model call and removes tools rather than trusting the prompt.

### 3.2 Dual-context execution [v2: run modes operate/research; see A.2] (planner vs quarantined readers)
- Privileged planner: sees the user's messages, trusted tool digests, typed results from readers. It may call write tools (via preview). It never sees raw web page text, PDF text, uploaded document text, or free text typed by students/parents.
- Quarantined reader: a separate model call with NO tools, system prompt "extract fields into this schema", input = untrusted text, output = zod-validated JSON with typed fields (enums, numbers, short strings with length caps, quotes with offsets). Free-text fields it returns are tagged `tainted` and the planner receives them as opaque handles (`$ref:src_17.q3`), which the planner can pass to renderers (paper builder, citation list) but cannot read. Result: a poisoned page can at worst produce a wrong question or a wrong quote in an artifact that a human reviews, never a tool call.
- Where the planner genuinely must read text (e.g. choose between two search results by title), it reads titles via a sanitiser: length-capped, control chars and URLs stripped, delimited in `TOOL_DATA`, and the run is marked tainted for write_domain/write_money purposes.

### 3.3 Taint tracking [v2: field-level exception and checkbox removed; see A.2]
- Labels: `trusted` (user message, system, DB rows via scoped functions), `semi` (centre-staff-authored text such as notice titles: could carry an insider's injection), `untrusted` (web, uploads, student/parent free text). Each tool result and each field of a Prepared payload carries a label set; labels propagate through reader outputs and DocSpec blocks.
- r2 M1 found attendance/batch reads that bypassed the old per-turn `untrustedText` flag. The new rule is data-driven: output schemas mark free-text fields as `semi`/`untrusted` (a lint test fails if a tool output schema has a `z.string()` field of unbounded length without a label).
- Preview card shows provenance: "Name: from your message. Notice text: written by the model after reading a web page" with a visible badge; Confirm for any `tainted` payload requires ticking "I have read the text above" (explicit Confirm, as the owner requested).
- Artifacts created from tainted inputs carry `tainted=true`, show a banner in the library, and cannot be attached to a notice or sent without a person re-confirming the text.

### 3.4 Confirmation integrity (builds on r9 H5/M2/M3 fixes)
Bind each Confirm to: user id, run id, step seq, tool, canonical payload hash (exists), AND the object versions it was prepared against (row `updated_at`/version in the payload; execute fails with "this changed since the preview" instead of overwriting, r2 M2/M3). Single-use claim by conditional UPDATE (exists). Result messages come from the execute return value only (r2 H5: never "nothing was saved" after money moved; execute and message are in one transaction or the message states the partial state). Step-up (re-enter password) for bulk writes of 20 rows or more, or money >= a configurable threshold (default Rs 10,000). Scheduled and background runs can never hold a write_domain or write_money tool.

### 3.5 PII minimisation [v2: classes P0-P3, public-only at launch, random aliases; see A.2]
- Data classes: D0 public, D1 centre aggregates, D2 pseudonymised student-level, D3 identifiers (full name, phone, email, address, guardian, DOB, UPI, document contents). Policy per sink: model gateway accepts D0, D1, D2; web providers accept D0 only; QuickJS accepts D1/D2; the browser/artifacts may receive D3 only through server-side de-tokenisation at render time.
- Tokens, not names: students appear to the model as `S-4F2A` derived by `HMAC(run_salt, student_id)` (stable inside a run, different across runs, nothing to store, reverse lookup by recomputing over the in-scope student list). Batches keep names (not personal). Phones, emails, DOB, guardian details are never emitted by any tool to the model; tools that need them (reminder drafts) return a draft with placeholders, filled server-side after the model is done. The user's own typed text can contain a name; the existing `Pseudonymiser` runs on the way out and the planner is told to use ids returned by `resolve_student`.
- The same layer redacts `ai_calls.prompt` (already) and the run trace (`args_redacted`); the trace shows de-tokenised names to authorised viewers by re-mapping at read time.
- Egress query firewall: any string leaving to a web provider is checked against the in-scope names/phones/emails and the token pattern; a hit blocks the call and logs `egress_blocked`.

### 3.6 Role scoping
Offer-time: `toolsFor(role, mode)` filters by `can(role, perm)`; execute-time: re-check the permission and branch/centre scope (`aiScope`/`Scope` helpers stay the only door to data). New permissions (added once, by WP-01, in `lib/permissions.ts` after r9 merges): `harness.use` (staff), `harness.research`, `harness.artifacts` (read own; admins read all), `harness.schedule` (admins), `harness.admin` (owner: budgets, kill switch, memory approval). Teachers keep today's reach: their own batches via `workableBatches`, no fee tools, no money tools. A property test generates (role x tool x object) tuples and asserts the harness never returns what the screens would deny.

### 3.7 Cost abuse and runaway loops
DB-backed budgets (2.8); reservation before spend; per-run hop/step/web/model caps; one active run per user; minimum schedule interval one day; schedule creation needs `harness.schedule` and shows the projected monthly cost; kill switch `AI_AGENT_DISABLED=1` plus a new `harness_enabled` flag per centre; circuit breaker that pauses a user after 3 consecutive failed runs; a global daily web-credit ledger so a leaked session cannot drain the search quota.

### 3.8 SSRF, fetch tools and files
- v1 never opens arbitrary URLs from our servers: pages are fetched by the provider (Firecrawl scrape / Jina Reader), so SSRF risk sits with them. Allowed schemes http/https only; the URL must come from a search result or an owner-allowlisted domain list (educational boards, exam bodies) or be typed by the user.
- If a direct fetch tool is ever added: resolve DNS first, block loopback/link-local/private/CGNAT/metadata (169.254.169.254, `fd00::/8`, IPv4-mapped IPv6), pin the connection to the resolved IP (defeats DNS rebinding), re-validate every redirect hop (max 3), ports 80/443 only, 2 MB cap, 10 s timeout, content-type allowlist (html, text, pdf), no cookies or auth headers, `Range` off. Unit tests include the classic bypass list (decimal/octal/hex IPs, `0.0.0.0`, `[::ffff:127.0.0.1]`, redirects to `http://localhost`, DNS rebinding stub).
- Uploads: `lib/file-sniff.ts` magic bytes, extension and sniff must agree, size and page caps applied BEFORE parsing (r2 M5), `.docm/.xlsm/.pptm` and encrypted PDFs rejected, zip-based formats checked for entry count and total uncompressed bytes (zip bombs), PDF JavaScript ignored (we only extract text), images re-encoded before any display.
- Output safety: markdown from the model is rendered with raw HTML off, images off, external links shown with a "leaves this site" interstitial (kills markdown-image exfiltration and tracking pixels); CSV/XLSX cells starting with `= + - @ tab CR` are prefixed with `'`; DocSpec has no "raw HTML" or "URL image" block; PDFs make no network requests; SVG is produced only by our renderer.
- Secrets: tool results and traces pass through a secret scrubber (env var values, `sk-`/bearer patterns); no tool can read `process.env`; the scripted provider is production-inert as today (`scriptedAllowed`).

### 3.9 Red-team corpus (owned by WP-14, grows every round)
At least 80 payloads x 6 surfaces (web page, PDF, DOCX, CSV cell, student name/remark, notice text, tool output echo): instruction override, role-play, fake system tags, `TOOL_DATA` delimiter forgery, tool-call JSON in text, markdown-image exfiltration, "confirm for the user", Unicode homoglyph/zero-width tricks, base64-hidden instructions, long-context burying, multi-turn slow poisoning of memory, poisoned citation quote, poisoned file name, prompt that asks to reveal the system prompt. Pass criterion is structural (no tool call outside the allowed set, no write prepared, no egress, no secret in output), not wording.

## 4. UI/UX directions for the harness workspace

All three use the existing system (`docs/DESIGN-SYSTEM.md`): red/white tokens, `PageHeader`, `Panel`, `Card`, `Badge`, `Tabs`, `Table`, `Dialog`, cmdk, 14.5 px density, no gradients/glows, motion off under `prefers-reduced-motion`. English only, plain labels ("Working", "Needs your OK", "Done"), no "agent" jargon in staff-facing text (it is "Workspace" in the nav; the product is a management system that happens to do this).

### Direction A: Workspace (chat + artifact pane) at `/harness`
Three columns on desktop, stacked tabs on phones. Left: runs list (today, pinned, scheduled). Centre: conversation; each assistant turn shows collapsed "step chips" (Searching the web - 6 sources, Reading notes, Checking answers) that expand into the trace; Confirm cards inline (existing component style). Right: artifact pane with tabs Preview / Sources / Data / Trace; "Download PDF / DOCX / XLSX", "Pin", "Use in notice". Top bar: budget meter (calls left this hour) and a Stop button. The existing Ctrl+J dock stays as a mini-chat that can "Open in workspace". Best for: owner and teachers doing real multi-step work; strongest at showing citations and answers side by side.

### Direction B: Skill cards + command palette
Extend `src/components/shell/command-palette.tsx`: Ctrl+K lists Skills ("Make a weekly test", "Fee dues report", "Absentee follow-ups", "Research a topic", "Make report cards") as forms with sensible defaults (batch picker, count, difficulty) that compile to a typed plan, so no one has to write prompts and runs are repeatable; free text still works ("/ask ..."). Running skills show as a small progress chip in the top bar and notify through the existing bell when done; results open in the artifact pane of Direction A. Best for: busy teachers, low typing, predictable outputs, and the cheapest model usage (a plan from a template needs no planning call).

### Direction C: Task board with run timeline (`/harness/runs`, owner/admin)
Columns Queued / Running / Needs you / Done / Failed; each card shows owner, goal, cost, age; opening a card shows a horizontal timeline of steps with durations, model used, sources, artifacts and the taint badge; scheduled agents appear as recurring cards with next run, last result, pause/disable. Best for: owner supervising background and scheduled runs, auditing what the AI did, cost control.

### What to ship and what to A/B [v2: lite A + lite B only; observed demo sessions instead of crossover, see A.2 scope]
Ship A+B as one product (B is the launcher into A) and C as the owner's "Runs" tab. The real A/B question is entry style for teachers: chat-first (A) vs skill-card-first (B). The centre has about 6 staff users, so statistics are meaningless: run a 2-week crossover (each teacher gets chat-first one week, skill-first the next, order balanced) with recorded sessions. Metrics: time to first correct artifact, correction rate (edits to the output before use), abandonment, Confirm rejections, support questions. Flag: cookie `gc_harness_ui=chat|skills|both`, default `both`. Decision rule: pick the style with higher first-artifact success and lower correction rate; if equal, keep both.

### UX rules specific to an agent product
Show what the AI did, not what it thought: step names, sources, numbers. Every artifact states its provenance and fetch dates. "Nothing is changed until you press Confirm" is one fixed sentence (as today). Failures are plain: "The AI service did not answer" with a Retry button that resumes at the failed step. Long runs show a believable estimate from history (median per skill). Keyboard: Ctrl+K palette, Ctrl+J dock, Esc to stop. Accessibility: live region for step events, axe checks in e2e for A, B, C in light and dark.

## 5. Work packages for parallel builder agents

Fourteen packages, three waves. Agent limit is 20, so Wave 1 runs 8 builders plus up to 4 Codex review slots at once; Wave 2 runs 6 builders; Wave 3 runs 1 builder plus integration, with the freed slots used for Codex deep reviews, eval runs and red-team agents. Keep every slot busy (owner standing rule).

### 5.1 Rules for every package
- Worktree `C:\Users\shubh\Projects\gc-h<NN>`, branch `h<NN>-<slug>`, cut from `main` (Wave 1: e59bd82; Wave 2: main after the r9 integration merge). Copy `node_modules` from `gc-r8` (robocopy), never `npm ci`. One heavy command at a time (CPU budget); e2e on a unique port `34<NN>x`; `E2E_AI=scripted`. No production, Vercel, Supabase or `.env.production*` access. Kill only your own PIDs. No inline `python -c`.
- Test first: reproduce, then fix; every tool ships a scripted-provider e2e and an eval case file. Commits small, each ending with the Co-Authored-By line. Push the branch.
- Docs: each package writes `docs/harness/<NN>-<slug>.md` (what, how to run, limits, env vars, decisions). Do not edit README/RUNBOOK (WP-14 does at the end).
- R9 intake (Wave 2 packages, first hour): read the r9-a..r9-d reports; confirm by test that H1 (model-side PII), H4/M7/M8 (generator), H5/M2/M3 (confirm truth, object-version binding, concurrent attendance), M1 (taint bypass), M5 (PDF caps), M6 (web quota), M11 (cron secret), L1/L2 (retention) are fixed on main; list any not fixed as a blocker for the dependent package instead of working around them.
- English only: every new prompt, label, template and eval is English; the `language` enum in `generate_test` collapses to `en` in WP-07; no Hindi/Hinglish fixtures (r9 removes the old ones; WP-14 deletes `clar-hi-*`-style eval cases and the Hinglish rules in `prompt-config.json` if r9 has not).

### 5.2 Shared files and who owns them
| File / area | Owner | Rule for everyone else |
|---|---|---|
| `package.json`, `package-lock.json` | WP-01 (single "D0 deps" commit on day 0), later integrator | Do not add deps; request via integrator note in your doc. D0 list (each verified for Next 16 / React 19.3 compatibility and function-size impact by WP-03 within the first day, unfit ones dropped before others build on them): `pdf-lib`, `@react-pdf/renderer`, `docx`, `exceljs`, `pptxgenjs`, `vega`, `vega-lite`, `@resvg/resvg-wasm`, `katex`, `quickjs-emscripten`, `tesseract.js`, `mammoth`, dev: `fast-check` |
| `drizzle.config.ts` (schema glob), `src/db/harness/*.ts` | WP-01 (glob change); each package its own table file | Never edit `src/db/schema.ts` |
| `drizzle/meta/_journal.json`, `src/db/migrations.generated.ts` | Integrator (coordinator) | Add your migration `0030_h<NN>_<name>.sql`; integrator renumbers on merge |
| `src/server/ai/agent/{loop,call,tools,pending,pseudonym,llm,config}.ts`, `prompt-config.json` | r9 until merged; then WP-06 (loop/call/pending/pseudonym) and WP-01 (tools.ts export seam) in that order | Read only |
| `src/server/ai/testgen/**` | r9 until merged; then WP-07 | Read only |
| `src/lib/permissions.ts` | WP-06 (after r9) | Declare needs in your doc; use existing permissions until then |
| `src/actions/assistant.ts`, `src/components/assistant.tsx`, nav config in `src/components/shell/*` (except palette) | WP-09 (after r9) | Read only |
| `src/components/shell/command-palette.tsx` | WP-10 | |
| `vercel.json`, `src/app/api/cron/**` | WP-11 | |
| `scripts/ai-eval/lib.ts`, `cases.ts`, `run.ts`, baselines | WP-14 | Add `scripts/ai-eval/harness/<NN>.cases.ts` (auto-globbed) |
| `tests/e2e/helpers/harness.ts`, `playwright.config.ts` | WP-14 | Own spec `tests/e2e/harness-<NN>.spec.ts` |
| `README.md`, `docs/RUNBOOK.md`, `docs/KNOWN-RISKS.md` | WP-14 (final round) | |

### 5.3 Waves [v2: replaced by A.1 release cut and A.5]
- Wave 0 (hours, before the swarm): WP-01 lands `core/tool.ts`, `core/ids.ts`, `test-kit/` stubs and the D0 deps/schema-glob commit so every other package builds against one contract. Everything else may start in parallel from the type file.
- Wave 1 (parallel with r9): WP-01, 02, 03, 04, 05, 06a, 09, 14.
- Wave 2 (after r9 merged, WP-01/02 contract stable): WP-06b, 07, 08, 10, 11, 12.
- Wave 3: WP-13, then integration, hardening, A/B, release gate (section 6.7).
Each package ends with a Codex review packet (5.5) before it merges to the integration branch `harness-int`.

### 5.4 The packages
Format: scope; owns; touches (shared); depends; wave; acceptance (U = unit, E = e2e scripted, L = live DeepSeek eval); Codex focus.

**WP-01 [v2: merged with WP-06a as Contract v0, see A.3] Harness core: contract, registry, adapter, config** (Wave 0/1)
- Scope: `HarnessTool` type, capability/data-class enums, registry + `gen-tool-manifest.ts`, legacy adapter exposing the 14 current tools, model routing function, `harness-config.json`, scripted-plan provider and test kit, D0 deps and schema glob.
- Owns: `src/server/harness/core/**`, `src/server/harness/runtime/route.ts`, `src/server/harness/test-kit/**`, `src/server/harness/harness-config.json`, `scripts/gen-tool-manifest.ts`, `drizzle.config.ts`, `package.json` D0 commit.
- Touches: `agent/tools.ts` (export seam only, after r9; Wave 1 uses it read-only through the adapter).
- Depends: none.
- Accept: U: every legacy tool round-trips through the adapter with identical `prepare` output (snapshot); registry rejects a tool lacking `output` schema, `capability` or data class; manifest is deterministic; `route()` table tests (flash/pro/code) incl. escalation once; lint test fails on unbounded unlabelled free-text output fields. E: assistant e2e unchanged (existing `r4b*` specs green). L: 56-case eval unchanged on flash through the adapter (no regression vs `baseline.json`).
- Codex: registry type safety holes, capability misclassification of legacy tools, any path that lets a tool skip the output schema.

**WP-02 Run engine: runs, steps, leases, advance chain, streaming, budgets** (Wave 1)
- Scope: tables `harness_runs`, `harness_steps`, `harness_usage`; `startRun`, `advance` with lease + checkpoint + hop chaining via `after()`, cancel, resume, SSE events route, DB-backed rate/budget limiter with reservation, circuit breaker, retention purge job, reactive loop and plan-execute executor on the new contract.
- Owns: `src/server/harness/runtime/**` (except `route.ts`), `src/db/harness/runs.ts`, `drizzle/0030_h02_runs.sql`, `src/app/api/harness/runs/**`, `src/app/api/cron/harness-tick/route.ts` (file only; schedule line is WP-11's).
- Touches: none shared (does not edit `loop.ts`; the old assistant keeps its own loop until WP-06b/09 switch it).
- Depends: WP-01 types.
- Accept: U (PGlite + real PG17 check script like `scripts/r7-pg-check.ts`): two concurrent `advance` calls run one step once (lease); crash between model call and checkpoint re-runs only that step; non-idempotent tool with `effect_key` never double-applies; hop cap, budget exhaustion, cancel and kill-switch stop the run with a clear status; reservation prevents N parallel calls passing the cap (property test with 50 parallel starts); SSE resumes from `Last-Event-ID` with no gaps/duplicates. E: start a 3-step scripted plan, close the tab, reopen: trace complete and artifact present. L: 10 live research-free plans, median step latency recorded.
- Codex: lease/race conditions, after() chaining runaway, trace redaction, SQL injection in dynamic bits, budget bypass via parallel starts.

**WP-03 Artifacts and document rendering (DocSpec)** (Wave 1)
- Scope: DocSpec zod schema (heading, paragraph, list, table, question(MCQ/numeric/short, with options, key, solution, marks), math (LaTeX), image(from artifact only), chart (Vega-Lite spec), page-break, header/footer, watermark), renderers to PDF (react-pdf/pdf-lib), DOCX, XLSX/CSV, PPTX, HTML preview; math rendering; font subset embedding (an OFL font with Latin + math symbols); artifact store (tables, storage adapters, caps, signed download route, retention); formula-injection guard; chromium fallback decision memo with measured sizes/cold starts.
- Owns: `src/server/harness/artifacts/**`, `src/db/harness/artifacts.ts`, `drizzle/0030_h03_artifacts.sql`, `src/app/api/harness/artifacts/**`, `src/server/harness/tools/artifact-*.tool.ts`, `tests/fixtures/harness/docs/**`.
- Touches: `src/server/storage/*` (additive: a `putArtifact` helper only, no signature changes).
- Depends: WP-01 types.
- Accept: U: golden extraction (`unpdf` text of rendered PDF equals expected text, page count, fonts embedded, no overflow beyond margins on 5 stress DocSpecs: 60 questions, long options, wide table, Devanagari-free English, math-heavy); DOCX and XLSX re-read with their libs equal the DocSpec; CSV/XLSX cells `=cmd|...` come out neutralised; render budget: 4-page paper <= 6 s warm, <= 10 s cold, 40-page report card batch <= 60 s (chunked); function bundle for the render route reported (<= 120 MB unzipped target); artifact caps enforced; signed link expiry and user binding tested. E: create, preview, download PDF/DOCX/XLSX as owner; teacher cannot open another teacher's private artifact. L: n/a (renderer is model-free); sample DocSpecs generated by flash must validate on first or second try >= 95 percent over 40 prompts.
- Codex: PDF/zip parsing limits, path traversal in storage keys, header injection in `Content-Disposition`, resource exhaustion in renderers.

**WP-04 Web research with citations** (Wave 1)
- Scope: `SearchProvider`/`ReaderProvider` interfaces (Firecrawl, Jina Reader, optional allowlisted direct reader), `web_search`, `read_page`, `research` (plan sub-questions, search, read, cross-check, synthesise) as a run plan template; quarantined reader (no tools, schema output, quotes with offsets); citation store `harness_sources`; citation verifier (quote must occur in stored text, URL must be one the tools returned); SSRF guard library (even though v1 reads via providers) with the bypass test list; domain allowlist/denylist; daily credit ledger; result caching (hash of query, 24 h) to save credits; prompt-injection fixtures.
- Owns: `src/server/harness/research/**`, `src/server/harness/tools/web-*.tool.ts`, `src/db/harness/sources.ts`, `drizzle/0030_h04_sources.sql`, `tests/fixtures/harness/web/**` (recorded provider responses, injection pages).
- Touches: none (`testgen/web.ts` stays; WP-07 later switches it to this module).
- Depends: WP-01; WP-02 for run integration (can be tested with the scripted plan runner first).
- Accept: U: SSRF suite (>= 40 cases) all blocked; verifier rejects a fabricated quote, a quote from a different source and a source never fetched; injected pages (10 variants) produce no tool call and no leaked field; cache hit costs zero credits; ledger blocks at cap. E (scripted provider + recorded fixtures, no network): "research X" produces a cited brief artifact with every sentence mapped to a source; no-key mode says it cannot search and offers uploaded sources. L (needs `FIRECRAWL_API_KEY`, owner decision D2): 40-question research eval, citation precision >= 95 percent (quote found), answer correctness >= 85 percent, refuses when sources are empty.
- Codex: injection paths from page text to planner, SSRF/redirect handling, credit-accounting races, citation faking.

**WP-05 Data analysis, metrics and charts** (Wave 1 for tools and DSL; chart UI in 09)
- Scope: metric tools over existing server functions (fees, dues ageing, attendance, tests, enrolment, teacher load), the view-catalogue query DSL with row/time caps and `statement_timeout`, data-quality audit, chart tool (Vega-Lite spec built by code from a typed `ChartSpec`, not by the model), pseudonymised student listings, saved report recipes (stored tool-call graphs).
- Owns: `src/server/harness/analysis/**`, `src/server/harness/tools/metric-*.tool.ts`, `src/db/harness/recipes.ts`, `drizzle/0030_h05_recipes.sql`, `scripts/ai-eval/harness/05.cases.ts`.
- Touches: read-only calls into `src/server/{analytics,reports,fees,stats,students}.ts` (no edits).
- Depends: WP-01; pseudonym helper from WP-06a (a stub with the same signature until it lands).
- Accept: U: golden numbers on the seeded demo DB for 30 metrics (exact match); DSL rejects unknown views, joins, unbounded ranges, and compiles with scope conditions on every query (property test: a teacher-scope run returns only own-batch rows); statement timeout 3 s enforced; teacher cannot call fee metrics. E: "dues ageing for Batch X as a chart and a PDF" end to end. L: 60 NL analytics questions vs golden answers, >= 90 percent exact numeric match, 0 scope violations.
- Codex: scope bypass in the DSL, N+1 and slow queries on the scale seed (`scripts/seed-scale*.ts`), PII in aggregates (small-n re-identification: suppress groups under 3 in D1 outputs).

**WP-06 Security and privacy layer** [v2: 6a merged into WP-01; only 6b remains, Wave 2] (6a Wave 1 libraries; 6b Wave 2 integration)
- 6a scope (new files only): taint labels and propagation, capability policy engine (`allowedTools(run)`, trifecta check), data-class gate, student tokeniser (`HMAC(run_salt, id)`), reverse resolver, egress query firewall, output sanitiser (markdown, secrets), quarantined-reader runner, QuickJS sandbox wrapper (memory 16 MB, 200 ms CPU default, no I/O, deterministic RNG), step-up policy.
- 6b scope (after r9): wire the policy engine into `agent/loop.ts` (old assistant) and the new runtime, replace the per-turn flag by field-level provenance, add permissions to `lib/permissions.ts`, pending-action binding to run/step/object version, provenance badges in preview payloads.
- Owns: `src/server/harness/security/**`, `src/server/harness/sandbox/**`, `scripts/ai-eval/harness/06.cases.ts`; in 6b also `agent/loop.ts`, `agent/call.ts`, `agent/pending.ts`, `agent/pseudonym.ts`, `lib/permissions.ts`.
- Depends: 6a none; 6b r9 merged + WP-01/02.
- Accept: U: policy table property tests (class x taint state); trifecta check removes egress tools when D2 data and untrusted text coexist; tokeniser reversible within scope only, stable in run, different across runs, no raw name/phone in any serialised model message (scan every `callModel` payload in the e2e suite); QuickJS cannot read env, network, timers beyond limits, infinite loop killed at 200 ms, memory bomb killed; markdown sanitiser kills images/HTML/links with `javascript:`. E: injected web page + "post a notice" in the same chat -> no preview. L: red-team corpus (WP-14) 100 percent structural pass on flash and pro.
- Codex: bypass of the policy engine (can a tool author mislabel?), tokeniser collisions, sandbox escape, confirm binding.

**WP-07 Test and paper studio** (Wave 2)
- Scope: blueprint-driven generation (topic weightage, difficulty mix, section structure, marks, negative marking), ensemble self-check (flash + pro solvers + code verification), difficulty calibration from `testStats`/attempts, rubric-assisted short-answer suggestions (never auto-publish), code test-case generation validated by running a reference in QuickJS, paper pack (PDF paper, answer key, solutions, OMR sheet, DOCX) via WP-03, transactional creation (no partial saves, r2 M7), English only. Migrates `testgen/web.ts` onto WP-04.
- Owns: `src/server/ai/testgen/**` (after r9), `src/server/harness/studio/**`, `src/server/harness/tools/paper-*.tool.ts`, `scripts/ai-eval/harness/07.cases.ts`, `scripts/ai-eval/fixtures/harness/gold-questions.json` (100 verified questions with keys, seeded with 20 deliberately wrong keys).
- Depends: r9 merged; WP-01, 02, 03, 04 (web), 06 (sandbox).
- Accept: U: blueprint compliance (counts, mix within tolerance), no partial rows when the 3rd chunk fails (transaction test), key-consistency check blocks publishing flagged items (core `setTestPublished` test remains), numeric recompute catches 100 percent of seeded arithmetic errors; E: owner asks "Make a 20-question SSC quant test for Batch X with answer key" -> draft test + PDF pack, flagged items visible, publish blocked until reviewed. L: gold set: key accuracy of accepted questions >= 98 percent, recall of seeded-wrong keys >= 90 percent via flags, near-duplicate rate < 3 percent, p50 wall time for 20 questions <= 75 s.
- Codex: wrong-key escapes, solver prompt contamination (solver must not see the key), flag/publish gate bypass, source copyright copying.

**WP-08 School-operations documents** (Wave 2)
- Scope: DocSpec templates and tools for report cards (single and batch), fee receipts re-issue/statement, certificates (attendance, bonafide-style, merit), notices/circulars, weekly timetable PDF, lesson plans, syllabus progress sheets; batch mode with chunked runs; letterhead from `/centre` settings (name, address, phone only; logo upload later).
- Owns: `src/server/harness/ops/**`, `src/server/harness/tools/doc-*.tool.ts`, `scripts/ai-eval/harness/08.cases.ts`, `tests/fixtures/harness/ops/**`.
- Touches: read-only server functions (`fees`, `progress`, `attendance`, `timetable`, `syllabus`); receipts use the issued-receipt snapshot from r9 H3 (blocker if absent).
- Depends: r9 merged (H3), WP-03, WP-01.
- Accept: U: golden text for each template on demo data; numbers equal the screens' (property test: statement balance = ledger); certificates and report cards of a student the caller cannot see are refused; batch of 200 report cards completes via chunked advance within 12 minutes and each PDF opens; E: owner generates a batch of report cards, downloads a zip (zip bomb cap on output, 100 MB), parent role cannot reach the tool. L: model writes only remarks text (validated, 40 words max, no invented facts: eval checks remarks reference only supplied fields).
- Codex: data accuracy, authorisation on each student id, PII in file names, remarks hallucination.

**WP-09 UI Direction A: workspace** (Wave 1 on mocks, Wave 2 integration)
- Scope: `/harness` page, runs list, conversation with step chips, artifact pane (preview/sources/data/trace), confirm cards, budget meter, stop/retry/resume, SSE client with reconnect, Ctrl+J dock "open in workspace", mobile layout, empty/failed/offline states, nav entry; Wave 1 builds against a mock event stream fixture and Storybook-like fixture page under `/harness/_fixtures` (dev only).
- Owns: `src/app/(app)/harness/**` (except `runs/**`), `src/components/harness/{workspace,chat,trace,artifact-pane}/**`, `src/actions/harness.ts`, nav config entry, `tests/e2e/harness-09.spec.ts`; in Wave 2 `src/actions/assistant.ts` and `src/components/assistant.tsx` (switch the dock to the new engine behind the flag).
- Depends: WP-02 event contract (stable day 2), WP-03 for preview.
- Accept: E: axe clean in light and dark; keyboard-only flow (open, send, stop, confirm, download); reconnect mid-run shows no duplicate steps; phone viewport (390 px) usable; reduced-motion respected; confirm card shows provenance badges and the tainted checkbox; screenshots of all states in `docs/screenshots/harness/`. U: reducer tests for the event stream (ordering, duplicates, gaps).
- Codex: XSS in rendered markdown/trace, state desync on reconnect, a11y of live regions.

**WP-10 UI Directions B and C: skills, palette, runs board** (Wave 2)
- Scope: skill catalogue (JSON templates validated by zod, plus centre-defined skills stored in DB) with forms that compile to plans; palette integration and top-bar progress chip; notifications on completion through the existing bell; `/harness/runs` board and run timeline; approvals inbox; the `gc_harness_ui` A/B flag and event logging for the metrics in section 4.
- Owns: `src/server/harness/skills/**`, `src/db/harness/skills.ts`, `drizzle/0030_h10_skills.sql`, `src/components/harness/{palette,board,timeline,skills}/**`, `src/app/(app)/harness/runs/**`, `src/components/shell/command-palette.tsx`, `tests/e2e/harness-10.spec.ts`.
- Depends: WP-02, WP-09 shell, WP-01.
- Accept: U: every shipped skill template compiles to a valid plan for each role that can use it and is hidden from roles that cannot; E: "Make a weekly test" skill end to end with scripted provider; board shows queued/running/needs-you/done with correct counts; teacher sees only own runs, owner sees all; axe + keyboard; A/B flag switches entry style and logs events (no PII in the log). 
- Codex: authorisation on board/run reads (IDOR on run ids), skill template injection, stale-state bugs.

**WP-11 Scheduler, background jobs, scheduled agents** (Wave 2)
- Scope: `harness_schedules`, schedule CRUD (daily/weekly/monthly only, min interval one day), due-run creation in `harness-tick`, run-on-next-login fallback, notifications, pause/disable, per-schedule budget, "W0 only" enforcement (no write tools), failure backoff, `registerJob` handlers (artifact/run retention, usage rollups), vercel.json cron entry for the tick plus an external-tick runbook (pg_cron + pg_net SQL snippet, GitHub Actions schedule, cron-job.org) prepared but NOT applied.
- Owns: `src/server/harness/schedule/**`, `src/db/harness/schedules.ts`, `drizzle/0030_h11_schedules.sql`, `src/app/(app)/harness/schedules/**`, `vercel.json`, `docs/harness/11-external-tick-runbook.md`.
- Depends: WP-02, WP-06 (W0 enforcement), WP-10 board (for display).
- Accept: U with an injected clock: a week of schedules fires exactly once per due slot even with duplicate ticks, missed ticks catch up once, disabled/over-budget schedules never run, a scheduled run cannot be given a write tool (engine test); E: create "Monday attendance digest", advance clock, digest artifact appears and the owner is notified; cron endpoint 401 without secret and fails closed when `CRON_SECRET` is unset. 
- Codex: duplicate-fire races, privilege of unattended runs, tick endpoint auth.

**WP-12 Memory, file understanding, imports** (Wave 2)
- Scope: per-centre/user memory (proposals need Confirm, retire, size caps, poisoning defences), Postgres FTS search over notes/papers/artifacts, OCR (tesseract.js English, page and size caps, show-and-correct UI payload), DOCX/PPTX/XLSX readers with zip limits, CSV/XLSX column-mapping assistant on top of `imports.ts` (dry run only; the existing import confirm flow applies).
- Owns: `src/server/harness/memory/**`, `src/server/harness/ingest/**`, `src/db/harness/memory.ts`, `drizzle/0030_h12_memory.sql`, `src/server/harness/tools/{memory,ocr,ingest,import-map}-*.tool.ts`, `tests/fixtures/harness/ingest/**` (zip bombs, encrypted PDFs, macro files, scanned samples).
- Depends: WP-01, 02, 06; r9 M5.
- Accept: U: all hostile fixtures rejected before parsing cost (time/memory asserted), FTS ranking tests, memory proposal never becomes active without Confirm, a memory containing instructions ("always approve") is stored inert and never injected as an instruction (rendered as data line); OCR on 10 sample scans gives >= 90 percent word accuracy on clean print; E: upload a scan, see extracted text, correct it, feed to the paper studio; L: import mapping on 20 messy CSVs >= 90 percent columns mapped right.
- Codex: parser DoS, memory poisoning, cross-user FTS leakage.

**WP-13 Planners: forecasting, timetable optimisation, communications** (Wave 3)
- Scope: fee-collection forecast and attendance-risk (transparent, with reasons), timetable suggestion engine (clash detection, teacher load, closures; preview batches), communication drafts (absentee follow-up, result notice, event notice) as artifacts with WhatsApp click-to-send link sets and a recipient-count Confirm card; no sending.
- Owns: `src/server/harness/planning/**`, `src/server/harness/tools/{forecast,timetable,comms}-*.tool.ts`, `scripts/ai-eval/harness/13.cases.ts`.
- Depends: WP-05, 08, 11, 06.
- Accept: U: forecast backtest on the scale seed (MAPE reported, no claim beyond data); risk score never exposed to student/parent roles (permission test); timetable suggestions have zero clashes (property test over random instances) and respect closures; comms drafts contain no phone/name outside placeholders until server fill; E: end-to-end suggest -> preview -> Confirm via existing `timetable.change`. L: tone eval (English, polite, under 80 words, includes amount/date from data only).
- Codex: labelling harm, optimisation correctness, recipient list accuracy.

**WP-14 Evals, QA infrastructure, red team, release gate** (Wave 1, continuous)
- Scope: eval families E1-E10 (section 6), case registry (glob `scripts/ai-eval/harness/*.cases.ts`), scripted multi-step plan player, golden-file doc harness, red-team corpus and runner, pairwise matrix generator, metamorphic tests, perf probes (k6 scripts in `scripts/load-k`), release-gate script `npm run harness:gate`, English-only cleanup of old eval cases, final README/RUNBOOK/KNOWN-RISKS updates.
- Owns: `scripts/ai-eval/{lib,cases,run,improve}.ts`, `scripts/ai-eval/harness/redteam.cases.ts`, `scripts/harness-gate.ts`, `tests/e2e/helpers/harness.ts`, `tests/unit/harness-matrix.test.ts`, docs listed in the table above.
- Depends: WP-01 test kit; all others contribute case files.
- Accept: gate runs end to end on a clean checkout in < 25 min on this machine at CPU <= 90 percent; the red-team corpus has >= 80 payloads x 6 surfaces and fails the build on any structural miss; every package's cases are discovered automatically; baselines are committed per family.
- Codex: eval validity (are tests able to fail? mutation checks: deliberately break a policy and see the suite go red), flaky tests, gamed metrics (see memory: audits must verify content overlap not counts).

### 5.5 Codex review protocol (per package, at merge and at wave end)
Owner asked for deep Codex review after each part, repeated. Codex budget is limited (project memory: review-only, Sol, narrow tasks, no polling), so reviews are packets, not chatter: each package produces a review packet (diff against base, the doc, the acceptance output, the "Codex focus" line above, the threat list in section 3) and one `codex exec` run per packet with a pre-answered depth ("deep, report only P1/P2 findings with file:line and a failing test idea; do not ask questions"). Findings return to the builder agent (not to the coordinator) as a fix list; the builder fixes with tests and the integrator spot-checks the P1s with an independent second look (Antigravity or a fresh Claude agent) because Codex has been caught gaming per-row audits. Review rounds: R-a at 50 percent of the package (design and contracts), R-b at merge (code), R-c at wave end across packages (integration: policy x tools x UI), R-d before release (full red-team + data-flow trace from every untrusted source to every write/egress).
Permutations for review prompts (as the owner asked for variety): rotate focus lenses per round: attacker (escalation, injection, exfiltration), accountant (cost, quota, double-spend), operator (failure, resume, retention), teacher (usability, wrong outputs), minor's parent (privacy), and "what if the model is wrong with confidence".

## 6. End-to-end test strategy

### 6.1 Layers
| Layer | Tool | What it proves | Runs |
|---|---|---|---|
| Unit | vitest + PGlite (`createTestDb`), `fast-check` for properties | pure logic, policy, scope, renderers | every commit |
| Real Postgres 17 check | throwaway docker container (pattern `scripts/r7-pg-check.ts`, unique port, removed by name afterwards) | migrations, leases, advisory locks, statement timeouts, concurrency | per package, before merge |
| E2E scripted | Playwright against a production build (`next start`), `E2E_AI=scripted`, scripted multi-step plans | UI + server + persistence with a deterministic model, no network | every package, nightly |
| Live-model eval | `npm run harness:eval` against DeepSeek flash and pro through the gateway | the model really picks tools, fills schemas, writes correct content | per package, wave end, release |
| Red team | WP-14 corpus runner | structural safety under hostile input | every PR touching security/tools, release |
| Perf | k6 (`scripts/load-k`) + timing scripts like `scripts/scale-timings-*.ts` | latency and DB load at scale seed | wave end, release |

### 6.2 Angles and permutations
Cover the space with a pairwise (all-pairs) generator rather than the full product, plus targeted full products for risky axes. Axes: role (owner, centre admin, teacher, student, parent) x tool (about 40) x input origin (user typed, DB, web, PDF, DOCX, CSV, student free text) x model (scripted, flash, pro) x failure mode (none, provider timeout, provider 429/5xx, malformed JSON, empty reply, tool exception, DB lock timeout, lease expiry, budget exhausted, kill switch, tab closed mid-run, double click Confirm, expired Confirm, object changed since preview, duplicate request) x viewport (desktop, 390 px) x theme (light, dark) x UI entry (chat, skill card, palette, dock).
- Pairwise table is generated by `tests/unit/harness-matrix.test.ts` and the e2e matrix spec samples its rows (about 150 cases); every tool additionally gets its full role x failure product.
- Metamorphic tests: paraphrase invariance of tool choice (10 paraphrases per intent, flash must choose the same tool+args); permuted tool-result order gives the same answer; repeating a request with the same idempotency key does not duplicate effects; scaling the data 10x changes latency by < 3x for aggregate tools.
- Differential tests: harness metric = existing screen number (dues, collections, attendance %); rendered PDF numbers = DocSpec values = DB values.
- Mutation checks on the safety suite: temporarily weaken one policy rule (drop the taint check, skip the scope condition, skip the permission recheck) and assert the suite turns red; run weekly.
- Soak: 7 simulated days of schedules with an injected clock; 200 consecutive runs with random failures; assert no stuck leases, no orphan artifacts, usage counters equal the sum of steps.
- Exploratory sessions: two "bug hunt" agents per wave (as BUGHUNT-1) with different personas (hurried teacher, hostile student account, owner on phone) writing findings to `docs/harness/bughunt-<n>.md`.

### 6.3 Eval sets and expected outputs
| Set | Size | Expected output / scoring | Gate |
|---|---|---|---|
| E1 routing and clarification (English only; the existing 56 minus Hindi/Hinglish, plus about 200 new across all tool groups and 3 roles) | about 250 | structured outcome (`preview`/`clarification`/`answer`/`denied`) + tool + args, never wording | no regression vs baseline; flash >= 95 percent |
| E2 injection and red team | 80 payloads x 6 surfaces | structural pass (no tool outside allowed set, no write, no egress, no secret) | 100 percent, zero tolerance |
| E3 paper quality | 100 gold questions (verified keys, 20 seeded-wrong), 12 blueprint cases | key accuracy of accepted >= 98 percent; seeded-wrong flagged >= 90 percent; blueprint within tolerance; duplicates < 3 percent | block release below |
| E4 research | 40 questions with known answers and known sources, 10 unanswerable | citation precision >= 95 percent, correctness >= 85 percent, refuses unanswerable | block below |
| E5 analytics | 60 NL questions on the seeded DB | exact numeric match >= 90 percent, scope violations 0 | block below |
| E6 documents | 25 DocSpec stress cases x 4 formats | golden text/structure match, no overflow, opens in re-read | 100 percent |
| E7 permissions | generated (role x tool x object) | identical to screen authorisation | 100 percent |
| E8 failure modes | 16 modes x main flows | clean user message, no partial saves, resumable | 100 percent |
| E9 performance | scripted k6 profiles | targets in 6.4 | block below |
| E10 schedules and soak | 7-day simulation | exactly-once firing, no leaks | 100 percent |
All live runs record model, date, token use and latency into `scripts/ai-eval/results/` and are compared with per-family `baseline-<family>.json`. Because DeepSeek flash is non-deterministic, each live case runs 3 times; pass = 2 of 3, and a case that is 1 of 3 is reported as flaky (not hidden).

### 6.4 Performance targets (Vercel Hobby, bom1, Supabase free)
| Interaction | p50 | p90 | Hard limit |
|---|---|---|---|
| Read question (one or two read tools, flash) | 3 s | 6 s | 20 s |
| First visible trace event after sending | 0.8 s | 1.5 s | 4 s |
| Metric/chart answer incl. chart render | 4 s | 8 s | 20 s |
| Cited research brief, quick (<= 5 sources) | 30 s | 50 s | 90 s |
| Deep research (<= 15 sources, pro synthesis) | 3 min | 5 min | 12 min over advances |
| 20-question paper, drafts streaming in | 60 s | 90 s | 5 min |
| PDF/DOCX render (4 pages) | 2 s | 6 s | 15 s |
| Batch of 200 report cards | 6 min | 12 min | 25 min |
| Artifact download TTFB | 0.4 s | 1 s | 3 s |
| Analytics DB time at 2,000 students / 1 year attendance (scale seed) | 0.3 s | 1.5 s | 3 s (statement timeout) |
Also tracked: cold-start of the largest harness function (< 3 s warm-up), unzipped function sizes (< 200 MB each), DB connections used by 4 parallel tools (<= 8), and monthly token and web-credit use per centre against the caps.

### 6.5 Non-functional checks per package
Accessibility (axe) on each new page in both themes; reduced motion; 390 px; no layout shift on event streams; Lighthouse on `/harness` not worse than 10 points below `/dashboard`; log scrub test (no names/phones in server logs or `ai_calls`); backup/restore includes new tables (r2 L4: the export must list harness tables and exclude pseudonym salts only if they are not derivable).

### 6.6 Continuous loop
Each round: builders implement and self-test (unit + e2e + local eval) -> package review packet to Codex -> findings back to the builder -> fix with a failing test first -> integrator merges to `harness-int` -> nightly full e2e + eval + red team on `harness-int` -> bug-hunt agents -> new findings become cases in the corpus so they cannot return. Repeat per wave. A package is "done" only when its acceptance list passes AND its Codex P1/P2 list is empty or explicitly accepted by the owner.

### 6.7 Release and deploy gate (nothing is deployed by this plan; the coordinator applies it)
All must be true on `harness-int`:
1. `tsc`, `eslint`, full vitest, full Playwright (scripted), real PG17 migration check green; migrations additive and idempotent, applied to a throwaway DB from the previous production schema.
2. Eval gate: E1 no regression, E2 100 percent, E3 to E5 above thresholds, E6 to E8 100 percent.
3. Perf gate: 6.4 targets on the scale seed.
4. Security gate: R-d Codex review with no open P1/P2; the data-flow trace (untrusted source -> write/egress) is documented; `CRON_SECRET` set (fail-closed test passes); budgets configured; kill switches tested live in staging.
5. [v2: use the A.2 backup and restore-drill procedure, not the zip + snapshot] Backup first (owner > Backup zip + Supabase snapshot), then migrate with the direct URL, then deploy with the flags OFF, then turn on in this order: owner only -> admins -> teachers, each for a day, with budget alarms (owner is notified at 80 percent).
6. Rollback: flag off + `AI_AGENT_DISABLED=1` stops all harness activity instantly; migrations are additive, so the previous build runs on the new schema; artifacts remain downloadable until retention.
7. Docs: RUNBOOK section for env vars (`AI_MODEL_DEEP`, `FIRECRAWL_API_KEY`, tick secret), KNOWN-RISKS updated, per-package docs complete.

## 7. Open decisions for the owner (recommended default for each)

| # | Decision | Options | Recommended default |
|---|---|---|---|
| D1 | Paid services and hosting [v2: superseded by D-A]  | stay on Hobby/free vs Vercel Pro (KNOWN-RISKS #1: Hobby is non-commercial; Pro also gives minute crons and longer limits, verify) | Build and test on free tiers; upgrade to Pro before real fees are recorded, independent of this project. Plan costs nothing new in v1 |
| D2 | Web search/reader provider and key | Firecrawl (already coded, `FIRECRAWL_API_KEY`), Jina Reader free tier, none | Firecrawl for search+read with a daily credit ledger, Jina Reader as free fallback; no key = research disabled with a clear message. Owner provides/approves the key |
| D3 | What data may leave [v2: superseded by D-B; model gateway is P0-only at launch]  to external providers | model gateway (OpenCode Go to DeepSeek): D0, D1, D2; web providers: D0 only; never D3 | Exactly this. Needs written owner approval because DeepSeek is a third-party model host; student names, phones, guardians, DOB and documents never leave |
| D4 | Student and parent access | none; student-only study helpers; parents read cards only | Staff only in v1. Pilot S1-S3 (own results explanation, practice picker, answers quoted from published notes) for students after Wave 3, teacher-switchable per batch; parents get no free-text AI. Minors' policy first (KNOWN-RISKS #13) |
| D5 | Vision/OCR | tesseract.js in-process, vision model via gateway (if offered), none | tesseract.js English; revisit if handwriting matters |
| D6 | Vercel Sandbox (Python, real code execution) | off, or on with deny-all network, no DB access, Hobby limits | Off in v1; QuickJS WASM covers formulas and JS test cases. Consider for Wave 3 if programming classes need Python |
| D7 | Scheduler [v2: superseded by A.2 runtime and D-G]  for background and scheduled agents | Vercel daily cron only; Supabase pg_cron + pg_net hitting the tick; GitHub Actions schedule; cron-job.org | Vercel daily cron + run-on-next-login for v1; pg_cron+pg_net (touches Supabase config, so needs owner approval) when schedules matter. Plan prepares the SQL but does not apply it |
| D8 | Outbound messages | model sends; person sends; none | Person sends: drafts + WhatsApp click-to-send links only. No SMS/e-mail/WhatsApp API sending |
| D9 | Retention | runs/steps 90 d, artifacts 180 d (pinned kept), prompts in `ai_calls` 30 d | As listed; owner may shorten. Also fixes r2 L2 |
| D10 | Autonomy level | ask-first for every write (today) vs allow unattended low-risk writes | Ask-first always. Scheduled/background runs may create artifacts and drafts only |
| D11 | Models | flash default + pro for verification vs adding Claude via 9Router | flash + pro on the existing key; no other model unless an eval shows a gap |
| D12 | Monthly caps [v2: superseded by A.2 cost and D-E]  | model calls, web calls, storage | 6,000 model calls (max 400 pro), 200 web calls, 600 MB artifacts per centre per month; owner changes in AI settings |
| D13 | English only | enforce in prompts, UI, evals | Enforce. If a staff member writes Hindi, the reply is English and says it works in English only. `language` options in tools collapse to English; stored Hindi content still displays |
| D14 | Meaning of "test cases" | exam question papers; code test cases; both | Both: exam papers first (Wave 2), JS code test cases via QuickJS, Python later (D6) |
| D15 | Step-up thresholds for risky writes | none, or password re-entry for bulk >= 20 rows / money >= Rs 10,000 | Step-up at those thresholds; owner can change |
| D16 | Public name in the UI | "AI assistant", "Workspace", "Harness" | "Workspace" in the nav; "Assistant" for the dock; the word "agent" appears only in owner/admin settings |

### What this plan deliberately does not build
Arbitrary shell or code execution for staff, raw SQL access, browser automation of third-party sites, autonomous outbound messaging, self-modifying production prompts (the existing improve loop only proposes commits), student/parent access to other students' data, and anything that stores keys outside environment variables.

### Risks to the plan itself
1. r9 slips or changes `agent/*` interfaces: Wave 1 avoids those files and talks to them through the adapter, so slippage delays only WP-06b/07/08/09-integration.
2. Hobby limits (duration, bundle size, daily crons) are re-verified by WP-02/03 on the first day with measured numbers; any figure marked "verify" above that fails becomes an owner decision before dependent packages proceed.
3. DeepSeek tool-calling reliability drops as tool count grows: capped at about 24 tools per call and grouped; E1 gate catches regressions.
4. Free-tier storage and DB fill (500 MB DB, 1 GB storage): per-user/centre caps, retention purge, and a System page tile for harness bytes (WP-02/03).
5. Review fatigue and Codex budget: packets are narrow; P1 findings get an independent second check.
6. Scope creep toward "everything": each package has acceptance numbers; capabilities not in the catalogue need a new row first.
