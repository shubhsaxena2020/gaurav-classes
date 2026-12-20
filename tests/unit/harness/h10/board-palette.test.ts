import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BOARD_COLUMNS, columnOf, groupRuns, parseRunParam, type BoardRun } from "@/components/harness/board/board-model";
import { harnessPaletteActions } from "@/components/harness/palette/actions";
import { SKILLS, compileSkill, skillsFor } from "@/components/harness/workspace/skills";
import { statusBadge } from "@/components/harness/workspace/reducer";
import { StartRunSchema } from "@/server/harness/runtime/state";
import { ROLES } from "@/lib/permissions";
import RunsBoardPage from "@/app/(app)/harness/runs/page";
import RunsBoardFixturePage from "@/app/(app)/harness/runs/fixture/page";

// Every status the WP-02 runtime reports (the ones `statusBadge` names, plus an unknown one that must not vanish).
const STATUSES = ["queued", "running", "paused", "awaiting_input", "completed", "cancelled", "killed", "denied", "budget_exceeded", "deadline", "hop_cap", "failed", "something_new"];
const run = (status: string, i: number): BoardRun => ({ runId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, purpose: "skill:weekly_test", status, stopReason: null, createdAt: "2026-12-18T04:30:00Z" });

describe("runs board model", () => {
  it("maps runtime statuses to the four columns; nothing is lost and nothing is invented", () => {
    expect(columnOf("queued")).toBe("queued");
    expect(columnOf("running")).toBe("running");
    expect(columnOf("awaiting_input")).toBe("needs_you");
    expect(columnOf("paused")).toBe("needs_you");
    for (const s of ["completed", "cancelled", "killed", "denied", "budget_exceeded", "deadline", "hop_cap", "failed", "something_new"]) expect(columnOf(s)).toBe("done");
    const runs = STATUSES.map(run);
    const g = groupRuns(runs);
    expect(BOARD_COLUMNS.map((c) => c.id)).toEqual(["queued", "running", "needs_you", "done"]);
    expect(g.queued).toHaveLength(1);
    expect(g.running).toHaveLength(1);
    expect(g.needs_you).toHaveLength(2);
    expect(g.done).toHaveLength(STATUSES.length - 4);
    expect(Object.values(g).flat()).toHaveLength(runs.length);
  });

  it("a run needing the person is badged 'Needs you' by the same function the workspace uses", () => {
    expect(statusBadge("awaiting_input").label).toBe("Needs you");
  });

  it("the ?run= value is only accepted as a uuid", () => {
    expect(parseRunParam("0F0E0D0C-0B0A-4908-8706-050403020100")).toBe("0f0e0d0c-0b0a-4908-8706-050403020100");
    for (const bad of [undefined, "", "1", "../x", "0f0e0d0c-0b0a-4908-8706-05040302010", "0f0e0d0c-0b0a-4908-8706-050403020100 ' or 1=1"]) expect(parseRunParam(bad)).toBeUndefined();
  });
});

describe("palette actions and skills by role", () => {
  it("each role sees exactly the skills the launcher allows, plus the board link", () => {
    for (const role of ROLES) {
      const labels = harnessPaletteActions(role).map((a) => a.label);
      expect(labels.filter((l) => l.startsWith("Start: "))).toEqual(skillsFor(role).map((s) => `Start: ${s.title}`));
      expect(labels).toContain("Open runs board");
    }
    // A teacher can set a test but never sees the fee skill; a student or parent sees no skill at all.
    expect(harnessPaletteActions("teacher").map((a) => a.label)).toEqual(["Start: Weekly test paper", "Open runs board"]);
    expect(harnessPaletteActions("super_admin").filter((a) => a.label.startsWith("Start: "))).toHaveLength(SKILLS.length);
    for (const r of ["student", "parent"] as const) expect(harnessPaletteActions(r).filter((a) => a.label.startsWith("Start: "))).toEqual([]);
  });

  it("palette links are same-origin paths into the workspace", () => {
    for (const a of harnessPaletteActions("super_admin")) expect(a.href).toMatch(/^\/harness(\/runs|\?skill=[a-z_]+)$/);
  });

  it("every shipped skill compiles to a valid run plan with its defaults, for each role that may use it", () => {
    for (const role of ROLES)
      for (const s of skillsFor(role)) {
        const values = Object.fromEntries(s.fields.map((f) => [f.id, f.default]));
        const input = compileSkill(s, values);
        expect(StartRunSchema.safeParse(input).success, `${role}/${s.id}`).toBe(true);
        expect(input.plan.length).toBeGreaterThan(0);
      }
  });
});

describe("dormant: the board pages 404 when HARNESS_ENABLED is not 1", () => {
  const saved = process.env.HARNESS_ENABLED;
  beforeAll(() => {
    delete process.env.HARNESS_ENABLED;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.HARNESS_ENABLED;
    else process.env.HARNESS_ENABLED = saved;
  });
  it("board and fixture both refuse before any session or database work", async () => {
    await expect(RunsBoardPage()).rejects.toThrow();
    await expect(RunsBoardFixturePage()).rejects.toThrow();
  });
});

describe("runs board render", () => {
  it("shows correct counts, labelled columns, links to the workspace and plain-English badges", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { RunsBoard } = await import("@/components/harness/board/runs-board");
    const html = renderToStaticMarkup(createElement(RunsBoard, { runs: ["queued", "running", "running", "awaiting_input", "paused", "completed"].map(run) }));
    const count = (id: string) => new RegExp(`data-testid="board-count-${id}"[^>]*>(\\d+)<`).exec(html)?.[1];
    expect([count("queued"), count("running"), count("needs_you"), count("done")]).toEqual(["1", "2", "2", "1"]);
    expect(html).toContain('aria-labelledby="col-needs_you"');
    expect(html).toContain('href="/harness?run=00000000-0000-4000-8000-000000000003"');
    expect(html).toContain("Needs you");
    expect(html).toContain("Weekly test paper");
    expect(html).not.toMatch(/<button/); // read-only: nothing on the board writes or approves
  });
});
