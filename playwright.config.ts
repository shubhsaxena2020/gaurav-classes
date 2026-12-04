import { defineConfig, devices } from "@playwright/test";

const external = process.env.E2E_BASE_URL;
const baseURL = external ?? "http://localhost:3217";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  // PW_GPU=1 (local only): render on the GPU instead of the SwiftShader CPU rasteriser, so a run does not load the CPU.
  use: { baseURL, trace: "retain-on-failure", actionTimeout: 20_000, navigationTimeout: 45_000, launchOptions: process.env.PW_GPU ? { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] } : undefined },
  // Against a deployed URL there is nothing to start; locally run the production build.
  webServer: external
    ? undefined
    : { command: "npx next start -p 3217", url: "http://localhost:3217/api/health", reuseExistingServer: true, timeout: 120_000 },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] }, grepInvert: /@mobile/ },
    { name: "mobile", use: { ...devices["Pixel 7"] }, grep: /@mobile/ },
  ],
});
