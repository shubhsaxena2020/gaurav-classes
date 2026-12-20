/**
 * Read-only identity preflight (R14 RI-02). Run it BEFORE scripts/migrate.ts; migrate.ts also runs it itself and refuses to write when it fails:
 *   npx tsx --env-file=.env.production.local scripts/preflight.ts        (same as: npm run db:preflight)
 * Both actual connections (the migration URL and the runtime DATABASE_URL / POSTGRES_URL) must reach the database pinned in RELEASE_EXPECTED_DB_ID
 * ("<system_identifier>/<database>"). Works on a database still at ledger 0021. Exits 1 on anything missing, mismatched or unreadable.
 */
import { runPreflight } from "../src/db/preflight";

runPreflight()
  .then((problems) => {
    if (problems.length) {
      for (const p of problems) console.error(`FAIL ${p}`);
      console.error(`preflight FAILED (${problems.length}): nothing was written`);
      process.exit(1);
    }
    console.log("preflight ok: both connections reach the pinned database");
  })
  .catch((e) => {
    console.error(`preflight FAILED: ${(e as Error).message}`);
    process.exit(1);
  });
