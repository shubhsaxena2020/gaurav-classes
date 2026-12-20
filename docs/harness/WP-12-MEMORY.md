# WP-12 Memory, file understanding, imports

Branch `h12-memory`, cut from harness-int `e72f3a9`. English only, single centre. Nothing here is wired into the run loop, the UI or the retention job yet (see "Integrator notes").

## What it is
| Part | Code | What it does |
|---|---|---|
| Memory | `src/server/harness/memory/` | Per-person and centre memory: four typed preferences (`default_batch`, `option_count`, `paper_difficulty`, `report_format`) and one short free-text `note`. Staff only. |
| File understanding | `src/server/harness/ingest/{guard,zip,readers,ocr,extract,uploads}.ts` | Hostile-file gate, deterministic readers (CSV/TXT, XLSX, DOCX, PPTX), English OCR for PNG/JPEG, and a per-person store of the EXTRACTED text. |
| Imports | `ingest/{map,stage}.ts`, `src/server/imports.ts` (`evaluateImport`) | Column-mapping assistant, read-only dry run, and idempotent staging into the EXISTING import review. |
| Search | `memory/search.ts` | Postgres full-text search over the caller's own notes, uploads and the centre's memory. |
| Tools | `tools/{memory-propose,memory-retire,memory-recall,ingest-inspect,import-map-preview}.tool.ts` | 6 tools (recall file has two). |
| Actions | `src/actions/harness-ingest.ts` | Person-driven upload, correct/confirm OCR text, stage import, forget memory. Not tools: a model run cannot call them. |
| Migration | `drizzle/0032_h12_memory.sql` | `harness_memory`, `harness_uploads`, `harness_upload_stages`; RLS forced + deny-all policy, grants revoked. |

## Memory rules
- **Roles.** Every function takes a freshly loaded `Authority` and requires `authorizeEffect(auth, "assistant.use")`. Students, parents, inactive accounts and a missing authority see, search and write nothing (tested for all five paths). Only an admin writes centre-wide memory, and centre memory is typed preferences only. "Not yours" and "not there" give the same answer.
- **Writes need Confirm and a clean run.** `memory_propose` / `memory_retire` are `write_domain`: `prepare` previews exactly what will be saved (value, visibility, expiry, the value it replaces), `run` commits only with the Confirm `actionId`, and both refuse when the run has read untrusted content or is influenced (`taint.requiresClean`, plus a second check inside `commitMemory`). Scheduled runs are never offered them.
- **No silent overwrite.** A changed preference retires the old row (`superseded_by`) and shows "Replaces <old value>" in the preview. A retried Confirm returns the same row (`action_id` unique).
- **Never secrets or phone numbers.** `screenMemoryText` refuses keys, tokens, passwords, connection strings, long hex/base64 and any run of 8+ digits, without echoing the text. Audit rows hold the key and scope, never the value.
- **Inert notes.** A note is stored as data. When shown to a model it is a JSON-quoted data line (`memory[3] note = "..."`) under a header that says it is reference data; delimiter forgeries (`</system>`, `TOOL_DATA`, `[INST]`, `<|...|>`) are defused and newlines cannot start a new line. Notes are exposed only by `memory_notes`, whose lineage is `untrusted` (so reading notes taints the run); typed preferences come from `memory_recall` and stay `trusted`.
- **Retention.** Every row expires: 90 days (preference), 180 (centre), 30 (note), at most 365. Retired rows are kept 30 days. `purgeMemory(db, now)` does both; `deleteMyMemory` and `deleteActorMemory` delete on request or account removal. Caps: 24 preferences, 10 notes per person, 8 centre preferences.
- **Search ACL.** `searchOwn` applies owner/centre/active/unexpired predicates in SQL before ranking, paging and snippet building. Another teacher gets zero hits.

## File rules
- **Gate before parse** (`detectUpload`, each rejection asserted < 250 ms, and the 30 MB zero-bomb test also asserts memory growth < 10 MB): size from the declared length (3 MiB), real type from magic bytes (extension must agree), then for Office files the central directory only: no encryption, zip64, odd methods, > 400 parts, path traversal, declared sizes > 24 MB per part / 48 MB total, ratio > 100 above 100 KB. Also refused: macros, `vbaProject.bin`, embeddings/ActiveX, external relationships other than a plain hyperlink, any `<!DOCTYPE`/`<!ENTITY`, OLE (old/encrypted Office), encrypted or active PDFs, programs, scripts, HTML/SVG/XML, NUL-bearing "text", images over 12 MP or 6000 px. A clean PDF is declined with "PDF reading is not turned on yet" (no PDF text extractor in this release).
- **Readers.** XLSX via exceljs: first visible sheet, <= 10,000 rows, <= 50 columns, formulas never evaluated (stored result only), written as CSV so any cell a spreadsheet could read as a formula is defused with an apostrophe. DOCX via mammoth raw text. PPTX via slide XML `<a:t>`, <= 120 slides. Text is cut at 1,000,000 characters with a warning.
- **OCR.** `OcrEngine` is injected. The real engine is tesseract.js (English), one worker per call, 45 s timeout, always terminated; it needs `eng.traineddata` (`TESSDATA_PATH`). OCR text is ALWAYS "needs review": `correctUpload` bumps `text_version` and clears confirmation, `confirmUploadReview` confirms exactly the quoted version, `readyForUse` is false until then, and staging refuses an unreviewed upload.
- **Storage.** Only extracted text is stored (no bytes), per person, unique on (owner, sha256) so a re-upload returns the same row, 8 live files and 6 MB of text per person, 7 days. Audit rows hold ids, kind and sizes, never names or text.

## Imports (dry run, staged, audited, no silent overwrite)
1. `proposeMapping` suggests which file column fills which import field: exact key/label/alias, then close spellings and token overlap, then (student mobile only) what the cells look like. Equal candidates are left `ambiguous`, one header never fills two fields, every non-exact match is listed in `needsConfirmation`. On the 20 messy-header fixtures it maps >= 90% of expected columns with at most one extra mapping (see test).
2. `dryRunMapped` re-writes the file with the import's own column keys (`canonicalCsv`, with a line map back to the person's own line numbers) and calls `evaluateImport`: the unchanged row-by-row validation the forms use. Writes nothing (asserted: import jobs, import rows, students, stage keys all unchanged).
3. `stageMappedImport` (admin only, own upload only, reviewed text only) creates the normal import in `review` through `createImport`, keyed by `sha256(file hash | text version | kind | branch | mapping)` in `harness_upload_stages`: a retry, double click or second tab returns the same import (`reused: true`); a cancelled or failed one can be staged again. It writes an `harness.import.stage` audit row (ids and counts only).
4. Applying is the existing `confirmImport` by an admin on the import page: existing rows are skipped (`exists`), never overwritten; the test imports, then re-uploads the same people and sees 0 new, 3 already there.
- **Reversibility.** Not reversible once applied (as before). It is auditable (`import.upload`, `harness.import.stage`, `import.confirm`, `import.done`), previewed, and nothing existing is changed.
- **Tools are read-only.** `file_inspect` and `import_map_preview` are `read_untrusted`. Their output is counts, flags and our own column names; the file's text, headers, names, phone numbers and the reasons (quotes and numbers masked by `maskReason`) never reach the model (asserted by scanning the JSON for distinctive strings). Reading a file taints the run (lineage `untrusted`, data class D1), so the offer policy drops every write tool afterwards (`offerBlock` returns `taint`). There is deliberately no tool that stages or applies an import.

## Taint and lineage summary
| Source | Tool | capability | lineage after the call | effect on the rest of the run |
|---|---|---|---|---|
| Upload content | `file_inspect`, `import_map_preview` | read_untrusted | untrusted, D1 | writes, egress and anything `requiresClean` are dropped |
| Memory notes | `memory_notes` | read_own, `produces` | untrusted | same |
| Typed preferences | `memory_recall` | read_own | trusted | none |
| Memory write | `memory_propose`, `memory_retire` | write_domain | n/a | only from a clean run, only after Confirm |

## Tests (all in-memory PGlite; no network, no production)
`tests/unit/harness/h12/`: `memory` (16), `ingest-guard` (12), `ingest-read` (14), `import-map` (7), `stage-tools` (23), `redteam-ingest` (6 surfaces x 13 payloads), `ocr-real` (skipped unless `TESSDATA_PATH` points at `eng.traineddata`). Fixtures: `tests/fixtures/harness/ingest/` (`build.ts` generates zip bombs and hostile Office files in memory; `messy-headers.ts`; `scans/` 10 PNG + expected text). Run OCR: `TESSDATA_PATH=<dir> npx vitest run tests/unit/harness/h12/ocr-real.test.ts` (measured 1.000 on all 10 clean synthetic scans; real phone photos will score lower, so the review step is mandatory).
Mutation checks done by hand: dropping the `influenced` refusal turns `memory` and the tool test red; dropping the owner filter in `getUpload` turns 7 tests red.

## Integrator notes (unfinished or needs a decision)
- **Journal.** The migration is `0032_h12_memory` at journal `idx` 32 (0030/0031 belong to other branches). Until those merge, `gate-ledger` reports "journal idx is contiguous" as failing on this branch alone. `tests/unit/r14.test.ts` was updated to expect 0032 as the last tag; expect a trivial conflict there and in `_journal.json` / `migrations.generated.ts` (re-run `npx tsx scripts/embed-migrations.ts`). Make sure the other branches' `when` values stay below `1796600001600`.
- **Retention registration.** WP-02 owns the single retention job: it must call `purgeMemory(db, now)` and `purgeUploads(db, now)`; account removal must call `deleteActorMemory` / `deleteActorUploads`. Not wired here.
- **Prompt use of memory** (`renderMemoryDataBlock`) is ready but not called by the planner; WP-06b/the workspace decides where the data block goes (never the system part).
- **No UI.** The actions exist (`uploadHarnessFileAction`, `correctUploadAction`, `stageUploadImportAction`, `forgetMemoryAction`); the pages (upload, show-and-correct beside the picture, mapping table, memory list) belong to WP-09. OCR is off in the action unless `HARNESS_OCR_ENABLED=1` and the language data is installed; `next build` bundling of tesseract.js (worker threads) was NOT tested: a dynamic import is used so it only loads for images, but it may need `serverExternalPackages`.
- **Not built (deferred by the plan or out of reach):** PDF text extraction, FTS over papers and artifacts (only memory and uploads are searchable), feeding corrected OCR text into the paper studio (E2E), the Playwright e2e, a Codex review round, live-model mapping eval (the L-tier eval is the deterministic 20-header test), per-run alias tokenisation of upload-derived names (nothing upload-derived is sent to a model, so none was needed).
- **Existing code touched:** `src/server/imports.ts` only split `createImport` into `evaluateImport` (read-only) + the unchanged write; the existing import suite (`phase-g`) still passes.
