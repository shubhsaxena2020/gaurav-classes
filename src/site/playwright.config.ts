import { defineConfig } from "@playwright/test";

export default defineConfig({
  testMatch: "site.spec.ts",
  workers: 1,
  use: {
    baseURL: "http://localhost:3311",
    channel: "chrome",
    launchOptions: { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] },
  },
});
