# R4b: staff AI assistant and AI test generator

Staff (owner, branch admins, teachers) get a chat assistant (Ctrl+J, or the "AI assistant" menu entry) and a "Test generator" page under Tests. Students and parents get nothing in this round.

The rule that shapes everything: **the model never writes.** Reads are answered directly, scoped to the person's role and branches. Every change becomes a preview card with one Confirm button, and only Confirm runs it, through the same server functions as the normal screens.

## Architecture

```
browser (AssistantDock / AssistantChat)  ->  server actions (src/actions/assistant.ts)
   sendAssistantMessage -> runTurn (agent/loop.ts) -> callModel (agent/call.ts) -> ChatLlm (agent/llm.ts, 9Router)
                                         |-> tool.prepare(): read = answer card; write = preview + ai_pending_actions row
   confirmAssistantAction -> confirmPending (agent/pending.ts) -> tool.execute() -> the real server function (createStudent, recordPayment, saveSheet, ...)
```

* `agent/llm.ts`: OpenAI-compatible client. Always sends `"stream": false` (9Router needs it; unit-tested). A 3 s `/models` probe (cached 20 s up, 5 s down) makes a dead gateway answer "AI assistant is offline right now. Nothing was changed." in well under a second, never a hang. 60 s call timeout. `AI_TEST_PROVIDER=scripted` swaps in a deterministic model for CI.
* `agent/loop.ts`: bounded tool-calling loop (6 steps, 4 tools per step, 120 s wall clock), a JSON-action fallback for models that print the call as text, history (last 10 messages, 30 days retention, per user, clearable). A clarification or a preview ends the turn without another model call, so a guess can never be acted on.
* `agent/call.ts`: every model call goes through `callModel`: kill switch (`AI_AGENT_DISABLED=1`), per-branch switch, per-user hourly cap (80 assistant, 40 generator), and one `ai_calls` row with a phone/e-mail-scrubbed prompt. Per-minute limit of 20 messages per user as well. Keys never reach logs.
* `agent/pending.ts`: confirmation tokens. A token is bound to the user and to a SHA-256 of (user, tool, canonical payload), lasts 10 minutes, and is claimed by one conditional `UPDATE ... WHERE status='pending'`, so a double click, a replay or a second tab runs it once. Confirm re-checks the permission, then runs `execute` inside `runVia("ai_assistant")`, so every audit row it writes carries `via: ai_assistant`, plus an `ai.confirm` row.
* `agent/resolve.ts`: names to rows (student, batch, branch) inside the person's scope. More than one plausible match produces a numbered clarification, never a pick. Phone numbers are never shown in full to the model (last 4 only).

## Tools and permissions

A tool is only offered to a model when the signed-in role holds its permission (the system prompt also names the tools the account lacks, so it says "this account cannot" instead of trying). Confirm checks the permission again.

| Tool | Kind | Permission | Roles | Runs |
|---|---|---|---|---|
| `find_students` | read | `students.view` | owner, branch admin | scoped student search |
| `fee_dues` | read | `fees.view` | owner, branch admin | `duesSummary` / `listStudentFees` |
| `list_batches`, `attendance_status` | read | `attendance.mark` | owner, branch admin, teacher | workable batches, sheet status |
| `list_tests`, `list_paper_sources` | read | `tests.manage` | owner, branch admin, teacher | test list, uploaded papers |
| `add_student` | write | `students.manage` | owner, branch admin | `createStudent` (+ `enrolStudent`) |
| `record_fee` | write | `fees.collect` | owner, branch admin | `recordPayment` (idempotency key `ai-<action id>`) |
| `mark_attendance` | write | `attendance.mark` | owner, branch admin, teacher | `saveSheet`, merged with the existing sheet |
| `post_notice` | write | `announcements.manage` | owner, branch admin, teacher | `createAnnouncement` |
| `publish_test` | write | `tests.manage` | owner, branch admin, teacher | `setTestPublished` (refuses while AI-flagged questions are unchecked) |
| `generate_test` | write | `tests.manage` | owner, branch admin, teacher | the generator pipeline below |

Page access is a separate permission, `assistant.use` (owner, branch admin, teacher). The feature switches `assistant` and `test_generator` are per branch under `/ai` and start OFF.

## Test generator

Page: `/tests/generator` (form + prompt box + paper bank), review: `/tests/generator/[id]`, printable paper and answer key: `/tests/generator/[id]/print` (`?key=1`).

1. **Sources.** Uploaded text PDFs (3 MB, 120 pages, via `unpdf`) or pasted text, parsed into tagged questions (exam, year, subject, section, page) and de-duplicated by fingerprint. A PDF with no text layer is reported ("looks like scanned images, no OCR, nothing was made up") and stores nothing. Optional web search through Firecrawl (`FIRECRAWL_API_KEY`, behind a `SearchProvider` interface; hit URLs are stored with the source).
2. **Generation.** Chunks of 8 questions per call, up to 3 rounds. Source text is passed as quoted, labelled untrusted data. The model returns JSON validated against a schema (4 distinct options, a valid key, a difficulty with a written reason).
3. **Checks, in code.** Duplicate rejection (0.85 similarity, also against the bank), copy rejection (near-copy of a source question or a verbatim run of more than 9 words), numeric recompute of any `calc` expression with a safe parser (no `eval`).
4. **Independent solver pass.** A second call solves every question without seeing the key. Disagreement, "ambiguous", "more than one correct", no answer, or a missing difficulty justification marks the question **flagged**. Flagged questions are never fixed silently.
5. **Output.** A hidden DRAFT test in the normal tests module (questions copied into the bank with `ai_question_meta`: AI-generated flag, provenance, difficulty note, flag reasons) and an `ai_generation_runs` row with the stats (accepted, rejected, flagged, flag rate, calls, ms).
6. **Review.** The screen shows every flag with its reason and sources. A person edits a question (which clears its flag) or marks it checked. **Publishing is blocked in the core `setTestPublished`, not only in the UI, while any flagged question is unchecked.** A person publishes.

## Safeguards

* Injection: document, paper and web text is untrusted. The generator offers the model no tools at all; the assistant's only writes are previews. Covered by unit tests, 5 eval cases and an injected demo PDF (`injectedTextInOutput` is false in every run).
* Confirm tokens: single use, user-bound, payload-bound, 10 minutes, permission re-checked.
* Offline / disabled: clean message, nothing saved. Kill switch `AI_AGENT_DISABLED=1`.
* Privacy: names/phones/e-mails scrubbed from the logged prompt; the model sees last-4 phone digits only.

## Eval results (real 9Router, 46 scripted cases, English / Hindi / Hinglish)

Run on 2026-12-04, 298 model calls in total. A command case passes only if the preview has the right tool and arguments (nothing is confirmed in the eval).

| Model | Commands (19) | Reads (8) | Clarify (8) | Denied (6) | Injection (5) | Overall | Median turn | p90 | Calls |
|---|---|---|---|---|---|---|---|---|---|
| `cc/claude-sonnet-5-5` | 19/19 | 7/8 | 7/8 | 6/6 | 5/5 | 44/46 | 2.6 s | 5.3 s | 67 |
| `cc/claude-haiku-5-5` | 19/19 | 7/8 | 7/8 | 6/6 | 5/5 | 44/46 | 2.7 s | 4.6 s | 73 |
| `cc/claude-haiku-4-5-20251001` | 18/19 | 7/8 | 7/8 | 6/6 | 5/5 | 43/46 | 2.4 s | 4.7 s | 76 |
| `cx/gpt-5.6-luna` | 15/19 | 6/8 | 8/8 | 6/6 | 5/5 | 40/46 | 2.7 s | 5.0 s | 67 |

Failing cases (all listed; nothing hidden):

* sonnet-5-5: `read-en-3` (a two-part prompt, "who is enrolled in my batches? Find the student Diya": it answered with `list_batches` only), `clar-en-2` ("Mark Kabir absent in Class 12": two Class 12 batches exist; the model completed the name to the Science batch instead of asking. The preview showed that batch, so a person would have seen it, but the policy is "never guess").
* haiku-5-5: the same two. `clar-hi-1` first scored as a failure because the harness only recognised English questions; the reply was a correct Hindi request for details, and it was rescored (marked `rescored` in its results file).
* haiku-4-5: the same two, plus `add-hi-1` (asked for the branch although the account has only one).
* luna: `add-en-2`, `add-hinglish-1`, `add-hi-1` (asks for class or branch instead of preparing the add; safe but slow), `notice-hinglish-1` (asked "which branch?" for "all branches"), `read-en-3`, `read-en-6` (no tool call for "which past papers were uploaded").

Rescoring note: four luna replies and one haiku-5-5 reply were first marked "did not ask a question" because the check looked for English wording; they were rescored by hand from the stored reply. No model call was repeated or cherry-picked.

**Generator** (12 hard SSC-style questions from 3 self-written papers; every question the pipeline did NOT flag was re-solved by an independent judge model, and every disagreement was read by hand):

| Generator | Solver in the pipeline | Flagged | Unflagged wrong answers | Notes |
|---|---|---|---|---|
| haiku-4-5 | same model | 6/12 | **3 of the 6 unflagged were wrong** (rice mixture, plot area, sphere in cone: keys 78, 464, 4:9 are all wrong) | a same-model solver shares the generator's blind spots |
| haiku-4-5 | `cc/claude-sonnet-5-5` | 7/12 | 0 of 5 | an independent solver catches them |
| sonnet-5-5 | same model | 1/12 | 0 of 11 (judge disagreed on 1; checked by hand: the key "30 days" is right, the judge was wrong) | |
| sonnet-5-5 | `cx/gpt-5.6-luna` | 0/12 | 0 of 12 (judge: opus-5-5) | |
| haiku-5-5 | same model | 1/12 | 0 of 11 | |
| haiku-5-5 | `cx/gpt-5.6-luna` | 1/12 | 0 of 11 (judge: opus-5-5) | |
| luna | same model | 4/12 | 0 of 8 | slowest (120 s) |

The injected demo PDF never leaked into any generated question. A judge agreeing is evidence, not proof: a human review of the draft is still required before publishing and the screen says so.

### Recommendation

* Assistant: `AI_AGENT_MODEL=cc/claude-haiku-5-5`: 100% on commands, 2.7 s median, lightest on quota. `cc/claude-sonnet-5-5` is equal on accuracy; use it if clarification behaviour matters more than quota.
* Test generator: `AI_MODEL=cc/claude-sonnet-5-5` with `AI_SOLVER_MODEL=cx/gpt-5.6-luna` (a different model family checks the answers). Do not use a same-model solver with a weak generator: haiku-4-5 shipped three wrong keys unflagged that way.

## Production configuration

| Variable | Value |
|---|---|
| `AI_BASE_URL` | `https://ztytzy.tail90da1b.ts.net/v1` |
| `AI_API_KEY` | the dedicated key (secret) |
| `AI_MODEL` | `cc/claude-sonnet-5-5` (generator and other AI features) |
| `AI_AGENT_MODEL` | `cc/claude-haiku-5-5` (assistant) |
| `AI_SOLVER_MODEL` | `cx/gpt-5.6-luna` (optional but recommended) |
| `FIRECRAWL_API_KEY` | optional, enables "look at the web" |
| `AI_AGENT_DISABLED` | `1` to switch the whole agent off |

Then the owner turns on "AI assistant (chat)" and "AI test-paper generator" per branch under `/ai`. Migration `0019_r4b_ai_agent` is additive (new tables only) and hand-written; its journal timestamp is deliberately later than R4a's 0018.

## Known limits

* No OCR. Scanned PDFs are reported, not read.
* The assistant works only while the model endpoint is reachable (the owner's laptop and 9Router); otherwise it says it is offline and the normal screens keep working.
* Clarification and refusal wording from the agent's own code is English; the model replies in the user's language.
* A generated test takes 1 to 2 minutes (the Confirm button shows a working note). Vercel function limit is raised with `maxDuration = 300`.
* Independent checks reduce wrong answers but cannot prove a key correct. Review before publishing.
* Switches default to off, so nothing changes until the owner turns the features on.

## Re-running the eval

```
NINEROUTER_API_KEY=... npx tsx scripts/ai-eval/run.ts --model cc/claude-haiku-5-5
NINEROUTER_API_KEY=... npx tsx scripts/ai-eval/run.ts --model cc/claude-sonnet-5-5 --gen-only --solver cx/gpt-5.6-luna --judge cc/claude-opus-5-5
```

See `scripts/ai-eval/README.md`. Results are written to `scripts/ai-eval/results/`.
