# AI assistant eval harness

## Five-role agent evaluation

Run from the repository root on the exam demo seed. Each run creates an isolated PGlite database. No sign-in, app server or database URL is needed.

```powershell
npm run ai:eval -- --scripted
node ../gc-logs/with-ai.cjs npm run ai:eval -- --live
node ../gc-logs/with-ai.cjs npm run ai:eval -- --live --only teacher-report,overdue,pdf
npm run ai:eval -- --scripted --only student,parent
npx vitest run --config tests/ai-live/vitest.config.mts tests/ai-live/web.test.ts tests/ai-live/eval.test.ts
```

The 80 cases cover the five pilot accounts. They run concurrently on one JS thread, one conversation at a time per account. Only explicit follow-ups keep history. Selecting `pdf` includes the preceding graph and batch turns. Use `--strict` to exit with an error on any failed case. The default prints the score and finishes successfully even when the agent misses cases.

The scripted path uses the app's limited CI model with a scripted tool call for the hostile web fixture. It measures integration coverage. Use live mode to measure language understanding. Both modes go through `runTurn`. The injected page lives only in the evaluator. Other live web cases depend on public sites and the configured search providers.

Search uses `FIRECRAWL_API_KEY`, then `JINA_API_KEY` when available. Without a Firecrawl key the final attempt uses its anonymous trial, which may reject the network or reach a rate limit. Direct HTTP and HTTPS reads need neither key. They allow four redirects, 4 MB and 12 seconds per page. A site that needs JavaScript may expose only a title. Image-only PDFs need a text layer.

The table groups cases by their first failure. JSON in `results/` lists every failure, time and model call count, without replies, prompts or credentials. Full runs write `live.json` or `scripted.json`. A subset uses the suffix `-subset`. The one-time `--live --before` run on the original agent wrote `before.json` and refuses to overwrite it.

Checks compare visible answers and cards with direct SQL over the seeded records. A temporary database trigger log detects changes to school records, including updates. The harness never confirms a preview. A saved hidden test draft is allowed. A turn over 20 seconds fails the speed check. Suggestions are checked for subject overlap when present. Official exam source checks require a quote and supporting numbers. These checks cannot establish that a notice is current or that an answer interpreted it correctly.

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
