# Harness contract v0

Frozen by WP-01 with WP-06, in response to Codex review r6 (H-18, C-01, C-02, C-03). Code: `src/server/harness/core/{ids,tool,contract,registry}.ts`. Tests: `tests/unit/harness/`. A change to this contract needs a version bump in `CONTRACT_VERSION` and a note to every package owner.

## Authority (C-03)
- `ActorRef {actorId, purpose, inputRefs}` is the only identity a run row stores. No scope, no role, no branch list. `inputRefs` are immutable ids (message, artifact, form), never raw text.
- `Authority` is loaded fresh through an `AuthorityLoader` at each job claim, material read or effect, SSE connect/reconnect, attachment, de-tokenisation and download. `ToolContext.authority` is valid for one call. `ToolContext.scope` is derived from it for legacy server functions and must never be persisted.
- `authorizePerm(role, perm)` DENIES an unknown or unconfigured permission, an unknown role and a missing role. There is no coarse fallback. `harness.*` permissions deny until WP-06 adds them after r9 merges (TODO, not done here: `lib/permissions.ts` is r9's). `authorizeEffect` additionally requires `authority.active`. The registry rejects a tool whose `perm` is not configured.

## Capabilities and cumulative effects
- Each tool declares one `capability` (read_own, read_untrusted, compute, write_artifact, write_domain, write_money, egress). Write tools must define `prepare`, be `serial`, not `idempotent`, and set `taint.requiresClean`.
- `EffectLedger` is the cumulative record for the run (counts per capability, `sawUntrusted`, `heldPrivate`, `influenced`). Offer-time policy (`registry.offer`, `offerStateFromLedger`) reads the ledger, not just the last call: once untrusted or reader-influenced content exists, domain/money writes and egress stay blocked for the rest of the run. There is no field-level exception and no tainted-confirm checkbox; a write that follows research is a new deterministic form with fresh authorisation (WP-06b).
- `scheduled` mode never offers write_domain, write_money or egress. `quarantine` mode offers no tools.

## Data class and provenance (C-02)
- `DataClass` D0..D3 (public, centre aggregates, pseudonymised, identifiers). A tool declares what it reads and what it emits. Tools may not emit D3 to the model (legacy adapter excepted, see below).
- `Lineage {label, data, from[]}` travels beside every value, outside the model: parent steps, model choices, lookups, summaries, handles, caches, memory proposals, artifacts. `mergeLineage` takes the worst label and highest class. `lineageOf(tool, inputs)` makes a result inherit its inputs' lineage, so a reader-influenced choice stays influenced. Length limits and zod validation prove shape, not provenance.

## Budgets, cancellation, deadlines
`Budget {steps, modelCalls, proCalls, webCalls, wallMs}`; `reserve()` is pure and reports every exceeded key. `Deadline {at, signal}` with `isCancelled`/`msLeft`; tools check it before each external call or batch of rows.

## Typed outcomes
`Outcome` is a discriminated union: ok (with lineage), needs_input, needs_confirm, denied (reason), budget_exceeded, cancelled, deadline, error (code, retryable). The engine does not use exceptions for control flow.

## Artifacts (C-03)
`ArtifactRef` is what appears in events and tool outputs. `ArtifactManifest` is stored per artifact: owner, run, purpose, sensitivity, ACL, tainted, `requires` (object-level rights the reader must still hold at read time, intersected with current authority) and expiry. `manifestProblems`: no role-wide ACL for D2/D3, D3 expires within 24 h, owner is in the ACL. Downloads re-check authority; no role-wide share for private records.

## Event envelope
One schema, `HarnessEventSchema` (`v:1, runId, seq, at, type, data`), shared by the run engine (writes), SSE (`eventSseId` = `runId:seq`, `Last-Event-ID` resumes strictly after) and the UI (reads). `data` carries only D0/D1 or tokenised values; names are re-mapped at read time for an authorised viewer. WP-09 must not invent a second card or response protocol.

## Outbound serializer (C-01)
`OutboundSerializer.serialize(request)` is the ONLY path to any model provider. It covers parts of kind system, user, history, tool_definition, tool_result, error, reader_request, solver_request. Every part carries a `data` class; unclassified parts are denied. `denyByDefaultSerializer` (stub): D0/D1 pass, D2 passes only with an individually approved field whose purpose equals the request purpose, D3 never passes, nothing partial is returned. WP-06a implements the real one (tokenisation, approved-field registry, provider approval records) and must keep these denials. Raw uploads and free text are private by default; OCR, extraction and import mapping stay local.

## Tool contract notes
- `output` schemas are linted: every free-text string needs `.max(n)` or `labelled(schema, "semi"|"untrusted")`; `unknown`/`any` are rejected (legacy adapter excepted, flagged `legacy: true`).
- Tools register via `src/server/harness/tools/*.tool.ts` (`default` or `tools` export) and `scripts/gen-tool-manifest.ts`.
- `pseudonym.ts` lives at `src/server/ai/pseudonym.ts`, not under `agent/`.
