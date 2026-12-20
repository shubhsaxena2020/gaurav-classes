import { defineConfig } from "drizzle-kit";

export default defineConfig({
  // Harness packages each own one file under src/db/harness/; never edit src/db/schema.ts for harness tables.
  schema: ["./src/db/schema.ts", "./src/db/harness/*.ts"],
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://localhost:5432/gaurav" },
});
