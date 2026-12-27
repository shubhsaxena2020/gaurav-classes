import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
  test: { include: ["tests/ai-live/**/*.test.ts"], testTimeout: 60_000, maxWorkers: 1 },
});
