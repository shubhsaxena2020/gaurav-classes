import { describe, expect, it } from "vitest";
import { harnessConfig, HarnessConfigSchema } from "@/server/harness/core/config";
import { resolveModelName, route } from "@/server/harness/runtime/route";

const pro1 = { proCallsLeft: 1 };
const pro0 = { proCallsLeft: 0 };

describe("route()", () => {
  it("routes by task table", () => {
    expect(route("tool_choice", pro1).tier).toBe("flash");
    expect(route("research_synthesis", pro1).tier).toBe("pro");
    expect(route("arithmetic_check", pro1).tier).toBe("code");
  });
  it("flash: retry once on flash, escalate to pro exactly once, then stop", () => {
    expect(route("plan", pro1, 0)).toMatchObject({ tier: "flash", escalated: false });
    expect(route("plan", pro1, 1)).toMatchObject({ tier: "flash" });
    expect(route("plan", pro1, 2)).toMatchObject({ tier: "pro", escalated: true });
    expect(route("plan", pro1, 3).tier).toBe("stop");
    expect(route("plan", pro1, 99).tier).toBe("stop");
  });
  it("no pro budget: no escalation, pro tasks stop", () => {
    expect(route("plan", pro0, 2).tier).toBe("stop");
    expect(route("solver_second", pro0, 0).tier).toBe("stop");
    expect(route("plan", pro0, 0).tier).toBe("flash");
  });
  it("pro tasks retry on pro once, never downgrade", () => {
    expect(route("hard_plan", pro1, 1)).toMatchObject({ tier: "pro" });
    expect(route("hard_plan", pro1, 2).tier).toBe("stop");
  });
  it("code tasks never call a model; unknown tasks and bad attempts stop", () => {
    expect(route("arithmetic_check", pro1, 1).tier).toBe("stop");
    expect(route("mystery", pro1).tier).toBe("stop");
    expect(route("plan", pro1, -1).tier).toBe("stop");
    expect(route("plan", pro1, 1.5).tier).toBe("stop");
  });
  it("every configured task resolves on attempt 0 with budget", () => {
    for (const t of Object.keys(harnessConfig.routing)) expect(route(t, pro1, 0).tier).not.toBe("stop");
  });
});

describe("config and model names", () => {
  it("config validates and sampling floors max tokens", () => {
    expect(HarnessConfigSchema.safeParse(harnessConfig).success).toBe(true);
    expect(HarnessConfigSchema.safeParse({ ...harnessConfig, sampling: { ...harnessConfig.sampling, minMaxTokens: 500 } }).success).toBe(false);
    expect(harnessConfig.sampling.stream).toBe(false);
  });
  it("env overrides defaults", () => {
    expect(resolveModelName("flash", {})).toBe("deepseek-v4.1-flash");
    expect(resolveModelName("pro", { AI_MODEL_DEEP: " custom-pro " })).toBe("custom-pro");
    expect(resolveModelName("flash", { AI_MODEL: "" })).toBe("deepseek-v4.1-flash");
  });
});
