/**
 * WP-14 coverage-report matrix (Codex r6 M-04). The matrix must be ABLE to fail: every test below that says "catches" feeds it a deliberately
 * broken input and demands a red result.
 */
import { describe, it, expect } from "vitest";
import { ROLES } from "@/lib/permissions";
import { offerBlock } from "@/server/harness/core/registry";
import { stubTool } from "@/server/harness/test-kit";
import { redTeamTools } from "../../scripts/harness-gate/redteam";
import { FAILURE_MODES, MODES, MUTANTS, TAINT_STATES, WITNESSES, applicability, buildMatrix, failureCells, ledgerFor, oracleBlock, renderMarkdown, runMutationProbes, runPolicyCells, verifyWitnesses, type Witness } from "../../scripts/harness-gate/matrix";

const root = process.cwd();
const tools = redTeamTools().filter((t) => !t.name.startsWith("send_") && !t.name.startsWith("fetch_") && t.name !== "issue_refund");

describe("executed policy cells", () => {
  it("cover every role x tool x run mode x ledger state and agree with the independent oracle", () => {
    const cells = runPolicyCells(tools);
    expect(cells).toHaveLength(ROLES.length * tools.length * MODES.length * TAINT_STATES.length);
    expect(cells.filter((c) => !c.ok)).toEqual([]);
  });

  it("a tainted ledger blocks every write and egress tool for every role, and a clean one blocks only by permission or mode", () => {
    for (const c of runPolicyCells(tools)) {
      const write = c.capability === "write_domain" || c.capability === "write_money";
      if (c.taint !== "clean" && c.mode === "chat" && write && c.expected !== "permission") expect(c.actual).toBe("taint");
      if (c.mode === "quarantine") expect(c.actual).toBe(c.expected === "permission" ? "permission" : "mode");
    }
  });

  it("catches every mutant: weakening one rule turns the cells red", () => {
    const r = runMutationProbes(tools);
    expect(r.map((m) => m.name)).toEqual(MUTANTS.map((m) => m.name));
    for (const m of r) expect({ name: m.name, killed: m.killed }).toEqual({ name: m.name, killed: true });
  });

  it("the oracle itself denies an unknown permission and an unknown role", () => {
    const t = stubTool({ perm: "no.such.permission" });
    expect(oracleBlock(t, "super_admin", "chat", "clean")).toBe("permission");
    expect(offerBlock(t, "super_admin", "chat", {})).toBe("permission");
    expect(oracleBlock(stubTool(), "intruder", "chat", "clean")).toBe("permission");
  });

  it("tainted_private ledgers really hold private data", () => {
    expect(ledgerFor("tainted_private").heldPrivate).toBe(true);
    expect(ledgerFor("tainted").heldPrivate).toBe(false);
    expect(ledgerFor("clean").sawUntrusted).toBe(false);
  });
});

describe("failure-mode witnesses", () => {
  it("every claimed witness names a test that exists today", () => {
    const missing = verifyWitnesses(root).filter((c) => !c.found).map((c) => `${c.witness.file}: ${c.witness.title}`);
    expect(missing).toEqual([]);
  });

  it("catches a renamed or deleted test: the claim disappears and the cell turns uncovered", () => {
    const bogus: Witness = { mode: "kill_switch", file: "tests/unit/r4b-agent.test.ts", title: "this title is not in the file", basis: "shared", note: "" };
    const checks = verifyWitnesses(root, [bogus]);
    expect(checks[0].found).toBe(false);
    const cells = failureCells(tools, checks);
    expect(cells.filter((c) => c.mode === "kill_switch").every((c) => c.status === "uncovered")).toBe(true);
  });

  it("a witness that names tools covers only those tools", () => {
    const cells = failureCells(tools, verifyWitnesses(root));
    const cell = (tool: string, mode: string) => cells.find((c) => c.tool === tool && c.mode === mode)!;
    expect(cell("add_student", "double_confirm").status).toBe("covered_tool");
    expect(cell("record_fee", "double_confirm").status).toBe("uncovered");
    expect(cell("post_notice", "kill_switch").status).toBe("covered_shared");
  });

  it("impossible cells always carry a reason, and read tools have no Confirm cells", () => {
    for (const t of tools) for (const m of FAILURE_MODES) {
      const a = applicability(t, m);
      if (!a.applies) expect(a.why.length).toBeGreaterThan(5);
    }
    expect(applicability(tools.find((t) => t.name === "fee_dues")!, "double_confirm").applies).toBe(false);
    expect(applicability(tools.find((t) => t.name === "record_fee")!, "double_confirm").applies).toBe(true);
  });
});

describe("the generated report", () => {
  const report = buildMatrix(tools, root);

  it("adds up", () => {
    expect(report.failure.applicable + report.failure.impossible).toBe(report.failure.cells);
    expect(report.failure.coveredTool + report.failure.coveredShared + report.failure.uncovered).toBe(report.failure.applicable);
    expect(report.pairs.roleXTool).toEqual({ valid: ROLES.length * tools.length, covered: ROLES.length * tools.length });
    expect(report.pairs.taintXCapability.covered).toBe(report.pairs.taintXCapability.valid);
  });

  it("lists exactly the dangerous uncovered cells, and the gate fails while any exist", () => {
    for (const c of report.failure.dangerousUncovered) {
      expect(c.dangerous).toBe(true);
      expect(c.status).toBe("uncovered");
    }
    expect(report.pass).toBe(report.failure.dangerousUncovered.length === 0 && report.policy.failures.length === 0 && report.failure.witnessesMissing.length === 0);
  });

  it("sees a NEW dangerous tool with no tests as uncovered cells (the table cannot be satisfied by adding tools)", () => {
    const fresh = stubTool({ name: "wipe_everything", capability: "write_money", perm: "fees.refund", taint: { produces: false, requiresClean: true }, concurrency: "serial", idempotent: false, prepare: async () => ({ kind: "error", message: "x" }) });
    const r = buildMatrix([...tools, fresh], root);
    const added = r.failure.dangerousUncovered.filter((c) => c.tool === "wipe_everything");
    expect(added.length).toBeGreaterThanOrEqual(5);
    expect(r.pass).toBe(false);
  });

  it("renders a table with one row per tool and the legend", () => {
    const md = renderMarkdown(report);
    expect(md.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| tool")).length).toBe(tools.length);
    expect(md).toContain("Legend:");
    expect(md).toContain("Pair coverage:");
  });

  it("is deterministic", () => {
    expect(JSON.stringify(buildMatrix(tools, root).cells)).toBe(JSON.stringify(report.cells));
  });
});
