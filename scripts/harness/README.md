# OpenCode harness

`AI_HARNESS=opencode` opts the assistant into this runner. Leave it unset for the existing loop. The turn route still authenticates the user. It derives the selected child and active branches, owns the work references and creates the Confirm cards. Each turn rebuilds the scoped conversation from chat history in a fresh, disposable box. Work directories never carry over to the next turn. Existing downloads remain private in the app.

## Runtime

The Vercel project needs Sandbox access, `AI_HARNESS_SNAPSHOT`, `OPENCODE_GO_KEY` and an explicit `AI_HARNESS_MODEL`. The server checks the Go catalogue for `go.training === false` on every centre turn. The free training model is rejected even if someone configures it. The site and its database must be reachable independently of the operator's computer.

Build a clean Linux x64 snapshot with Python 3, the pinned pip packages and the OpenCode binary in [Dockerfile](Dockerfile). Install the binary as `opencode` on PATH. Verify `opencode --version`, the five Python imports and write access to the working directory as the runtime user. Snapshot only the clean runtime. Do not provision a tenant, model key, database URL, environment file or OpenCode login in it. Set the snapshot ID in the server environment. Rebuild the snapshot when updating those packages. This repository does not provision billable infrastructure.

The app boots the snapshot with deny-all egress, two vCPUs, a 250-second cutoff and no exposed ports. OpenCode binds only to loopback. Its local HTTP proxy forwards MCP JSON-RPC and chat completions through the sandbox command channel. Each MCP endpoint is a closure over a single turn's authenticated context and random four-minute token. Only the app can call the provider. There is no shared token registry, HTTP callback from an outside network or browser-accessible MCP route. The SDK and Docker transports carry private data, so keep command logs private. The model gets only the registered school tools. The document worker accepts typed rows and references, never code or paths. It reopens and checks the output, the app parses the bytes again, and a second tool releases the inspected draft.

## Local checks

Run from the repository root with Node 24, Docker Desktop and the Python libraries listed in the Dockerfile. The offline document checks execute only the repository's fixed renderer on invented rows. No real learner or uploaded document belongs in the benchmark.

```powershell
docker build -t gc-harness:local scripts/harness
node_modules/.bin/tsx.cmd scripts/harness/smoke.ts
node_modules/.bin/vitest.cmd run tests/unit/harness.test.ts --maxWorkers=1
node_modules/.bin/tsx.cmd scripts/harness/check-files.ts files
node_modules/.bin/tsx.cmd scripts/harness/check-files.ts papers
```

The smoke test uses the real OpenCode server and a deterministic provider fixture. To measure Go, run cases 1 through 30 once with A and once with B. A third argument specifies the inclusive last case. Each process starts a new PGlite database and uses a separate chat thread per task. The comparison reads the coordinator's key file and pins the model and endpoint. Keep the privacy and balance controls unchanged. A provider rejection is a failed request. Stop the run if the account rejects the model.

```powershell
node_modules/.bin/tsx.cmd scripts/harness/compare.ts 1 A 30
node_modules/.bin/tsx.cmd scripts/harness/compare.ts 1 B 30
node_modules/.bin/tsx.cmd scripts/harness/compare.ts
```

The last command joins the per-case JSON files under the lane log directory into `table.md`. It does not call Go. Each cell contains outcome, first visible text in milliseconds, total milliseconds and provider POST count. A timeout is censored at 55 seconds in the runner. The application has its own longer limit. Treat automatic checks as minimum content checks. Review attribution, contradictory statements and page layout separately before rollout.

## Round 2

The app loop is the default. Leave `AI_HARNESS` unset. Run `scripts/harness/check-app.ts` with tsx for the offline card, preview, paper and key checks. It uses scripted tool calls against invented PGlite records and opens the actual downloads.

The live comparison uses one pass per model, synthetic data only. Keep the two model runs sequential. The runner skips recorded attempts, stops on account or allowance errors and disables provider fallback. Tasks 32 and 35 share a chat. The final command scores saved evidence, including field labels, without calling a provider.

```powershell
node_modules/.bin/tsx.cmd scripts/harness/round2.ts iceman-contributor-free
node_modules/.bin/tsx.cmd scripts/harness/round2.ts gpt-6-luna
node_modules/.bin/tsx.cmd scripts/harness/score.ts
```

Raw results stay in the lane log directory under `round2/<model>`. The final per-task comparison is in `table-2.md`. Timing ends at the completed turn and excludes the grader's downloads. Calls include corrections within the turn. A run that stops between the report and its follow-up cannot restore the in-memory conversation.
