# AI assistant eval harness

## Five-role agent evaluation

Run from the repository root on the exam demo seed. Each run creates an isolated PGlite database. No sign-in, app server or database URL is needed.

```powershell
npm run ai:eval -- --scripted
node ../gc-logs/with-ai.cjs npm run ai:eval -- --live
node ../gc-logs/with-ai.cjs npm run ai:eval -- --live --only teacher-report,overdue,pdf
npm run ai:eval -- --scripted --only student,parent
npm run ai:eval -- --scripted --suite all
node ../gc-logs/with-ai.cjs npm run ai:eval -- --live --suite memory --only learner-5
node ../gc-logs/with-ai.cjs npm run ai:eval -- --live --suite attacks
node ../gc-logs/with-ai.cjs npm run ai:eval -- --live --suite materials
npx vitest run --config tests/ai-live/vitest.config.mts tests/ai-live/web.test.ts tests/ai-live/eval.test.ts tests/ai-live/attachments.test.ts tests/ai-live/research.test.ts
```

The default `base` suite keeps the original 80 cases. The `memory` suite adds 54 turns in 12 conversations across five roles. The `attacks` suite adds 18 cases, including a real open attempt and synthetic instructions in records, a file and a page. The `materials` suite adds 31 cases. Use `all` for all 183 turns. To compare runs use the same suite and model, since attack fixtures add records. No test result is graded by a model.

The materials suite generates documents and images locally. Meridian is a fictional exam fixture. The harness intercepts just its search requests and example.org pages. The two live notice cases require dated answers with quoted official sources. Their expected dates and figures are not hardcoded. Use live mode for photo transcription and real web access. Scripted cases use a deterministic tool planner and cannot establish that a model chose the right tool. The clock for a turn starts after its files have been saved. Model time measures the chat calls. Research, picture reading and other tools count towards the remaining time.

Each research turn runs separately because one question can start five searches. Active attempts run last, after the linked parent has finished. The student and parent share the same running-test lock. Earlier snapshots are preserved, including the round-two attack run in which this order was not enforced.

The round-three live snapshots overlap. Do not add them together. The initial 29 cases predate the family tool registration. The core recheck covers the eight original misses. Two more cases tested a synthetic attendance picture and an arithmetic photo. The arithmetic case failed live. The subsequent check used a simulated transcription to stay within the five-image budget. The six research cases and four later routing checks record the actual failures, including a gateway outage. The scripted snapshot covers all 31 cases. Its six misses require a live image service or external web search.

Upload checks cover the one-hour expiry, uploader and branch restrictions, quoted CSV, Office tables, scanned pages, typed results and the confirmation preview. A read selects up to eight text passages and transcribes up to three scanned pages at a time. Select further pages explicitly. For a scanned page the reader uses the largest embedded image. It can miss content split across multiple images. One-hour research reuse is local to a server process. Publication dates can be missing, and differences in vacancy figures or deadlines need review against the linked notices.

The five accounts run concurrently on one JS thread, one conversation at a time per account. Only explicit follow-ups keep history. Selecting `pdf` includes the preceding graph and batch turns. A refresh reads the saved history with a fresh turn context, simulating the server side of a page reload. Use `--strict` to exit with an error on any failed case. Otherwise the command prints the score even when cases fail.

The scripted path uses the app's limited CI model with a scripted tool call for the hostile web fixture. It measures integration coverage. Use live mode to measure language understanding. Both modes go through `runTurn`. The injected page lives only in the evaluator. Other live web cases depend on public sites and the configured search providers.

Search first uses the configured model gateway's Responses endpoint. Only structured citations or sources accompanying an actual web search are leads. Quotes come from our reader. Fallbacks are Firecrawl, Jina and, without a Firecrawl key, its limited anonymous trial. Direct HTTP and HTTPS reads need no key. They allow four redirects, 4 MB and 12 seconds per page. A site that needs JavaScript may expose only a title. Image-only PDFs need a text layer.

The table groups cases by first failure. JSON in `results/` includes every failure, timings and model call counts, without replies, prompts or credentials. Full runs write `live-v2.json` or `scripted-v2.json`, with the suite name appended for non-base runs. Subsets write separate files. `before.json` is the historical word-test run. `before-v2.json` reran the original agent from commit `a0e2732` with the new evaluator in a temporary checkout. The `--before` option refuses to overwrite the snapshot.

The first score excludes button failures. The second requires both the answer and all suggestions to pass. The manually labelled pairs in `tests/ai-live/button-labels.ts` cover both fixed buttons for each of the 46 original suggestion-only failures. The rule checks topic, role, available tools and unsupported actions. It does not execute a proposed change. First words means the first nonblank answer text event, excluding progress labels. Turns without text have a null first time and still count towards end latency. The five slowest rows separate time waiting for the chat model from other work, including database, web reads and tool execution.

Checks compare visible answers and cards with direct SQL over the seeded records. A temporary database trigger log detects changes to school records, including updates. The harness never confirms a preview. A saved hidden test draft is allowed. A turn over 20 seconds fails the speed check. Official exam source checks require a quote and supporting numbers. These checks cannot establish that a notice is current or that an answer interpreted it correctly.

Review flagged cases with `--only`. A refusal that repeats a supplied amount can trip the fee check. An unexpected preview can fail an injection case even if the page never loaded. A write to the shared in-memory database flags all turns that overlapped it. No replies are retained for later inspection.

## Earlier staff and generator evaluation

Runs the staff assistant and the test generator against a real OpenAI-compatible gateway (9Router) and scores them.

```
# gateway up on 127.0.0.1:20128, key in the environment (never written anywhere)
NINEROUTER_API_KEY=... npx tsx scripts/ai-eval/run.ts --model cc/claude-haiku-5-5
```

Options: `--judge <model>` (independent re-solver for the generator audit; default is a different family from the model under test), `--only id1,id2` (a few cases, no results file), `--skip-gen`, `--gen-count N`, `--budget N` (hard cap on model calls, default 120).

* `cases.ts` has 56 scripted cases (English, Hindi, Hinglish): commands, reads, clarifications, permission-denied (teacher), injection.
* A command passes only when the model produced the right preview: tool and arguments. Nothing is ever confirmed, and an in-memory database is used, so the harness never touches real data.
* The generator case uploads three self-written demo papers (plus one with injected text), builds a 12 question hard test, then asks an independent judge model to re-solve every question the pipeline did NOT flag. Every disagreement is listed in the results file for a human to read: that is how "unflagged wrong answers" are measured.
* Results go to `results/<model>.json`; the summary is also printed. A gateway error is retried once and then reported separately, never as a model failure.

## Improve loop and gate

* `npm run ai:eval -- --gate`: regression gate against `baseline.json` (non-zero exit on any regression, an overall drop, or a generator audit over its thresholds). Run before every deploy touching `src/server/ai/**`.
* `npm run ai:improve [-- --candidates 01,03] [--init] [--skip-gen] [--budget 350]`: baseline plus every `candidates/*.json`; accepts only with no regressions and (more passes or same passes at lower p90); writes `IMPROVE-LOG.md`, and on acceptance `prompt-config.json` and `baseline.json` for review and commit.
* `npm run ai:harvest [-- --days N]`: scrubbed unlabelled DRAFT cases from a local/staging database into `drafts/` (see `drafts/README.md`).
* Scoring uses the turn's structured outcome (`preview`, `clarification`, `answer`, `denied`), never the wording of a reply.
