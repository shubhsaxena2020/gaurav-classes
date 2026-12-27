import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "../src/db/schema";
import { migrateDbUrl } from "../src/db/url";
import { seedExam } from "../src/db/seed-exam";

async function main() {
  const url = migrateDbUrl();
  if (!url) throw new Error("Set a database URL for an empty, migrated pitch database.");
  const client = postgres(url, { max: 1, max_pipeline: 1, prepare: false });
  try {
    await seedExam(drizzle(client, { schema }));
    console.log("Sample exam centre loaded.");
  } finally {
    await client.end();
  }
}
main().catch((error) => {
  console.error(error.message.split("\n")[0]);
  process.exitCode = 1;
});
