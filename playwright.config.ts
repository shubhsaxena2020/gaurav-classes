import { defineConfig, devices } from "@playwright/test";

const external = process.env.E2E_BASE_URL;
// PW_PORT (local only): another worktree may already hold 3217, so a run can pick its own port.
const port = process.env.PW_PORT ?? "3217";
const baseURL = external ?? `http://localhost:${port}`;

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  // PW_GPU=1 or E2E_GPU=1 (local only): render on the GPU instead of the SwiftShader CPU rasteriser, so a run does not load the CPU.
  use: { baseURL, trace: "retain-on-failure", actionTimeout: 20_000, navigationTimeout: 45_000, launchOptions: (process.env.PW_GPU || process.env.E2E_GPU) ? { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] } : undefined },
  // Against a deployed URL there is nothing to start; locally run the production build.
  webServer: external
    ? undefined
    : {
        command: `npx next start -p ${port}`,
        url: `http://localhost:${port}/api/health`,
        reuseExistingServer: true,
        timeout: 120_000,
        // `next start` is a production build, where the AI demo writer and the scripted chat model are off unless asked for (AI security L2-L4).
        env: { AI_PROVIDER: "demo", AI_TEST_PROVIDER: "scripted", AI_E2E_SCRIPTED: "1", CRON_SECRET: "e2e-cron-secret" },
      },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, grepInvert: /@mobile/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
});
