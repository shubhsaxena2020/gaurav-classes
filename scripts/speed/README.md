# Local document benchmarks

Run from the repository root after a production build. The server binds only to loopback and checks for the in-memory demo before seeding. It creates a fictional school with 400 students, 12 batches, 40 tests and a year of attendance. The ignored file `test-results/speed/local.json` contains short-lived local sessions. Keep it private.

```powershell
$env:DATABASE_URL=''
$env:POSTGRES_URL=''
$env:NODE_ENV='production'
node scripts/speed/server.mjs
```

When the server prints READY, use a second terminal at the same root. These commands use the local fixture only. Close other benchmarks while measuring.

```powershell
# One warm-up then seven samples each with 0, 2 and 30 ms added to each SQL call
foreach ($i in 0..24) {
  node scripts/speed/measure.mjs test-results/speed/run $i 1
  if ($LASTEXITCODE) { throw "Measurement failed at offset $i" }
}

# Full authenticated documents, including session checks and navigation
node scripts/speed/measure.mjs test-results/speed 0 25 test

# Python Playwright and installed Chrome
python scripts/speed/screens.py test-results/speed/screens owner-dashboard parent-parent-results
python scripts/speed/navigation.py

# Shut down this fixture
Remove-Item -LiteralPath test-results/speed/local.json
```

The measurement arguments are the output directory, zero-based route offset, number of routes, and optionally `test` (assert the per-page call budgets), `probe` (one measured visit), or `recheck` (seven visits with 2 ms added). The route keys for screenshots are the JSON filenames without the extension. The server also closes after one hour.

Times end when the document finishes streaming. Delays on concurrent queries overlap. Rows are driver results, including aggregate rows. Bytes count the HTML body before compression. Later requests, static assets and work after the response are excluded. Use a fresh fixture for each build. Compare full runs and record contention when interpreting timings.
