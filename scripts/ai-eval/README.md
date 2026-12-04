# AI assistant eval harness

Runs the staff assistant and the test generator against a real OpenAI-compatible gateway (9Router) and scores them.

```
# gateway up on 127.0.0.1:20128, key in the environment (never written anywhere)
NINEROUTER_API_KEY=... npx tsx scripts/ai-eval/run.ts --model cc/claude-haiku-5-5
```

Options: `--judge <model>` (independent re-solver for the generator audit; default is a different family from the model under test), `--only id1,id2` (a few cases, no results file), `--skip-gen`, `--gen-count N`, `--budget N` (hard cap on model calls, default 120).

* `cases.ts` has 46 scripted cases (English, Hindi, Hinglish): commands, reads, clarifications, permission-denied (teacher), injection.
* A command passes only when the model produced the right preview: tool and arguments. Nothing is ever confirmed, and an in-memory database is used, so the harness never touches real data.
* The generator case uploads three self-written demo papers (plus one with injected text), builds a 12 question hard test, then asks an independent judge model to re-solve every question the pipeline did NOT flag. Every disagreement is listed in the results file for a human to read: that is how "unflagged wrong answers" are measured.
* Results go to `results/<model>.json`; the summary is also printed. A gateway error is retried once and then reported separately, never as a model failure.
