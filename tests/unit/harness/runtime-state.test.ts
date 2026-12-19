import { describe, expect, it } from "vitest";
import { canTransition, isTerminalStatus, istDay, LIMITS, pollDelayMs, POLL_BASE_MS, POLL_MAX_MS, RUN_STATUSES, StartRunSchema, TERMINAL_STATUSES } from "@/server/harness/runtime/state";
import { FencedError, NotSentError, StopSignal } from "@/server/harness/runtime/errors";

describe("WP-02 state machine (pure)", () => {
  it("terminal states have no way out; everything else can be stopped", () => {
    for (const t of TERMINAL_STATUSES) for (const s of RUN_STATUSES) expect(canTransition(t, s)).toBe(false);
    for (const s of RUN_STATUSES.filter((x) => !isTerminalStatus(x))) expect(canTransition(s, "killed")).toBe(true);
  });
  it("paused and awaiting_input only go back through queued (resume); nothing jumps to running except a claim", () => {
    expect(canTransition("paused", "running")).toBe(false);
    expect(canTransition("paused", "queued")).toBe(true);
    expect(canTransition("queued", "running")).toBe(true);
    expect(canTransition("completed", "queued")).toBe(false);
  });
  it("poll cadence: 3 s base, backs off, capped at 15 s, never below base", () => {
    expect(pollDelayMs(0)).toBe(POLL_BASE_MS);
    expect(pollDelayMs(2)).toBeGreaterThan(POLL_BASE_MS);
    expect(pollDelayMs(99)).toBe(POLL_MAX_MS);
    expect(pollDelayMs(-5)).toBe(POLL_BASE_MS);
  });
  it("lease outlasts the unit, and the unit leaves room to finalise (H-06)", () => {
    expect(LIMITS.leaseMs).toBeGreaterThan(LIMITS.unitMs);
    expect(LIMITS.unitMs + LIMITS.finalizeMs).toBeLessThanOrEqual(LIMITS.leaseMs);
    expect(LIMITS.maxHops).toBe(12);
  });
  it("start input rejects empty and oversized plans and bad step ids", () => {
    const step = { id: "s1", name: "t" };
    expect(StartRunSchema.safeParse({ actor: { purpose: "chat" }, plan: [] }).success).toBe(false);
    expect(StartRunSchema.safeParse({ actor: { purpose: "chat" }, plan: Array.from({ length: 21 }, (_, i) => ({ id: `s${i}`, name: "t" })) }).success).toBe(false);
    expect(StartRunSchema.safeParse({ actor: { purpose: "chat" }, plan: [{ id: "S 1", name: "t" }] }).success).toBe(false);
    expect(StartRunSchema.safeParse({ actor: { purpose: "chat" }, plan: [step] }).success).toBe(true);
  });
  it("IST day rolls at 18:30 UTC", () => {
    expect(istDay(new Date("2026-12-20T18:29:00Z"))).toBe("2026-12-20");
    expect(istDay(new Date("2026-12-20T18:31:00Z"))).toBe("2026-12-21");
  });
  it("errors carry codes", () => {
    expect(new FencedError("killed")).toBeInstanceOf(StopSignal);
    expect(new NotSentError().name).toBe("NotSentError");
  });
});
