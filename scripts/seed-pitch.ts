import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "../src/db/schema";
import { migrateDbUrl } from "../src/db/url";
import { seedExam } from "../src/db/seed-exam";
import { createTestDb } from "../src/db";
import { preparedStore } from "../src/db/exam-transfer";

async function main() {
  const url = migrateDbUrl();
  if (!url) throw new Error("Set a database URL for an empty, migrated pitch database.");
  // Run the normal order and billing functions locally instead of sending every
  // stock check, lock, status change and savepoint over the network.
  const local = await createTestDb(false);
  await seedExam(local);
  const store = await preparedStore(local);
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false });
  try {
    await seedExam(drizzle(client, { schema }), store);
    console.log("Sample exam centre loaded.");
  } finally {
    await client.end();
  }
}
main().catch((error) => {
  console.error(error.message.split("\n")[0]);
  process.exitCode = 1;
});
