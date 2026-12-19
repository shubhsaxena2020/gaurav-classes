import { describe, expect, it } from "vitest";
import { applyEvent, applyEvents, emptyRun, statusBadge, toEnvelope } from "@/components/harness/workspace/reducer";

const RUN = "run_00000000-0000-4000-8000-000000000001";
const at = "2026-12-20T10:00:00.000Z";
const ev = (seq: number, type: string, data: unknown) => ({ v: 1, runId: RUN, seq, at, type, data });
const script = [
  ev(1, "run.started", { purpose: "skill:weekly_test", mode: "chat" }),
  ev(2, "plan.created", { steps: [{ id: "a", goal: "Read" }, { id: "b", goal: "Save" }] }),
  ev(3, "step.started", { stepId: "a", title: "Read" }),
  ev(4, "step.progress", { stepId: "a", message: "Reading", pct: 50 }),
  ev(5, "tool.finished", { stepId: "a", tool: "demo.a", status: "ok", ms: 120 }),
  ev(6, "step.started", { stepId: "b", title: "Save" }),
  ev(7, "message", { text: "Create draft test: Weekly Maths\nQuestions: 20" }),
  ev(8, "tool.finished", { stepId: "b", tool: "demo.b", status: "needs_confirm", ms: 5 }),
  ev(9, "confirm.required", { pendingId: "p1", title: "Save", expiresAt: "2026-12-20T10:10:00.000Z", changes: [{ label: "Would create draft test", value: "Weekly Maths" }, { label: "Questions", value: "20" }] }),
];

describe("workspace reducer (contract v0 events only)", () => {
  it("folds a run in order: plan first, then steps, then a confirm card with the typed changes", () => {
    const v = applyEvents(emptyRun(RUN), script);
    expect(v.lastSeq).toBe(9);
    expect(v.purpose).toBe("skill:weekly_test");
    expect(v.steps.map((s) => [s.id, s.state])).toEqual([["a", "done"], ["b", "waiting"]]);
    expect(v.steps[0].ms).toBe(120);
    expect(v.confirm).toMatchObject({ pendingId: "p1", stepId: "b", changes: [{ label: "Would create draft test", value: "Weekly Maths" }, { label: "Questions", value: "20" }] });
    expect(v.terminal).toBeNull();
  });

  it("drops duplicates and returns the same object (no re-render)", () => {
    const v = applyEvents(emptyRun(RUN), script);
    expect(applyEvent(v, script[3])).toBe(v);
    expect(applyEvents(v, script).lastSeq).toBe(9);
    expect(applyEvents(v, script).messages).toHaveLength(1);
  });

  it("sorts a shuffled batch into seq order", () => {
    const shuffled = [...script].reverse();
    expect(applyEvents(emptyRun(RUN), shuffled)).toEqual(applyEvents(emptyRun(RUN), script));
  });

  it("H9-13: a seq gap breaks the view (no further events are applied) instead of silently skipping", () => {
    let v = applyEvents(emptyRun(RUN), script.slice(0, 3));
    v = applyEvent(v, script[4]); // seq 5, but 4 is missing
    expect(v.broken).toBe(true);
    expect(v.lastSeq).toBe(3);
    const after = applyEvent(v, script[3]);
    expect(after).toBe(v);
  });

  it("H9-13: an invalid envelope breaks the view, never consumes a slot, and never renders its content", () => {
    let v = applyEvents(emptyRun(RUN), script.slice(0, 2));
    v = applyEvent(v, ev(3, "step.started", { stepId: 7 }));
    expect(v.broken).toBe(true);
    expect(v.lastSeq).toBe(2);
    const unknown = applyEvent(applyEvents(emptyRun(RUN), script.slice(0, 2)), ev(3, "ui.card", { html: "<script>" }));
    expect(unknown.broken).toBe(true);
    expect(JSON.stringify(unknown)).not.toContain("script");
  });

  it("H9-13: another run's event is never applied and marks the view out of sync", () => {
    const v = applyEvents(emptyRun(RUN), script.slice(0, 2));
    const o = applyEvent(v, { ...script[2], runId: "run_00000000-0000-4000-8000-000000000002" });
    expect(o.broken).toBe(true);
    expect(o.lastSeq).toBe(2);
  });

  it("clears the confirm card when the step restarts after Confirm, and finishes with a result", () => {
    let v = applyEvents(emptyRun(RUN), script);
    v = applyEvents(v, [ev(10, "step.started", { stepId: "b", title: "Save" }), ev(11, "message", { text: "Saved." }), ev(12, "tool.finished", { stepId: "b", tool: "demo.b", status: "ok", ms: 9 }), ev(13, "run.completed", { summary: "2 steps" })]);
    expect(v.confirm).toBeNull();
    expect(v.steps.map((s) => s.state)).toEqual(["done", "done"]);
    expect(v.terminal).toEqual({ kind: "completed", text: "2 steps" });
  });

  it("maps failed and cancelled terminals and clears pending cards", () => {
    const v = applyEvents(emptyRun(RUN), script);
    expect(applyEvent(v, ev(10, "run.cancelled", {})).confirm).toBeNull();
    expect(applyEvent(v, ev(10, "run.cancelled", {})).terminal?.kind).toBe("cancelled");
    const f = applyEvent(v, ev(10, "run.failed", { code: "kill_switch", message: "Run stopped: killed (kill_switch)" }));
    expect(f.terminal).toMatchObject({ kind: "failed", code: "kill_switch" });
  });

  it("keeps artifacts by id and records tainted", () => {
    const art = { artifactId: "art_00000000-0000-4000-8000-000000000009", kind: "pdf", bytes: 10, name: "paper.pdf" };
    let v = applyEvents(emptyRun(RUN), script.slice(0, 2));
    v = applyEvent(v, ev(3, "artifact.created", { artifact: art, sensitivity: "D1", tainted: true }));
    v = applyEvent(v, ev(4, "artifact.created", { artifact: art, sensitivity: "D1", tainted: false }));
    expect(v.artifacts).toEqual([{ ...art, tainted: false }]);
  });

  it("toEnvelope rebuilds the shared envelope from a polled row", () => {
    expect(toEnvelope(RUN, { seq: 2, type: "message", at, data: { text: "x" } })).toEqual({ v: 1, runId: RUN, seq: 2, at, type: "message", data: { text: "x" } });
  });

  it("statusBadge says what the run is in plain English", () => {
    expect(statusBadge("awaiting_input").label).toBe("Needs you");
    expect(statusBadge("killed", "kill_switch").label).toContain("kill switch");
    expect(statusBadge("completed").tone).toBe("ok");
    expect(statusBadge("failed").tone).toBe("bad");
  });
});
