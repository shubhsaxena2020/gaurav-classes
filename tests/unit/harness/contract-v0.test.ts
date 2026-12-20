import { describe, expect, it } from "vitest";
import {
  ArtifactManifestSchema, authorizeEffect, authorizePerm, CLEAN, denyByDefaultSerializer, emptyLedger, eventSseId, HarnessEventSchema, isCancelled, isKnownPermission, manifestProblems,
  mergeLineage, msLeft, OutboundDenied, parseSseId, recordEffect, reserve, type Authority, type OutboundRequest,
} from "@/server/harness/core/contract";
import { newArtifactId, newRunId } from "@/server/harness/core/ids";
import { lineageOf } from "@/server/harness/core/tool";
import { bigBudget, fakeCtx, stubTool } from "@/server/harness/test-kit";

const AID = "00000000-0000-4000-8000-000000000001";
const auth = (over: Partial<Authority> = {}): Authority => ({ actorId: AID, role: "super_admin", active: true, branchIds: [], all: true, loadedAt: 0, ...over });

describe("permissions: deny unknown, no coarse fallback", () => {
  it("denies a permission that is not configured (WP-06b added the five harness.* keys; any other key still denies)", () => {
    for (const p of ["harness.bogus", "harness.", "harness", "", "nope", "__proto__", "constructor", "toString"]) {
      expect(isKnownPermission(p)).toBe(false);
      for (const r of ["super_admin", "branch_admin", "teacher", "student", "parent"]) expect(authorizePerm(r, p)).toBe(false);
    }
  });
  it("denies missing role and unknown role", () => {
    expect(authorizePerm(undefined, "assistant.use")).toBe(false);
    expect(authorizePerm(null, "assistant.use")).toBe(false);
    expect(authorizePerm("janitor", "assistant.use")).toBe(false);
  });
  it("matches the configured matrix for known permissions", () => {
    expect(authorizePerm("teacher", "assistant.use")).toBe(true);
    expect(authorizePerm("student", "assistant.use")).toBe(false);
  });
  it("authorizeEffect needs an active, existing actor", () => {
    expect(authorizeEffect(auth(), "assistant.use")).toBe(true);
    expect(authorizeEffect(auth({ active: false }), "assistant.use")).toBe(false);
    expect(authorizeEffect(null, "assistant.use")).toBe(false);
    expect(authorizeEffect(auth(), "harness.bogus")).toBe(false);
  });
});

describe("outbound serializer stub: fail closed", () => {
  const req = (parts: OutboundRequest["parts"]): OutboundRequest => ({ provider: "gateway", purpose: "assistant_turn", parts });
  it("passes D0/D1 and strips classification metadata", () => {
    const out = denyByDefaultSerializer.serialize(req([{ kind: "system", text: "hi", data: "D0" }, { kind: "tool_result", text: "totals", data: "D1" }]));
    expect(out.parts).toEqual([{ kind: "system", text: "hi" }, { kind: "tool_result", text: "totals" }]);
  });
  it("denies D3 in every part kind, even with an approval", () => {
    for (const kind of ["system", "user", "history", "tool_definition", "tool_result", "error", "reader_request", "solver_request"] as const) {
      expect(() => denyByDefaultSerializer.serialize(req([{ kind, text: "Asha Verma 98765", data: "D3", approval: { field: "x", purpose: "assistant_turn" } }]))).toThrow(OutboundDenied);
    }
  });
  it("denies D2 without a matching approval and allows it with one", () => {
    expect(() => denyByDefaultSerializer.serialize(req([{ kind: "tool_result", text: "S-4F2A", data: "D2" }]))).toThrow(/approved field/);
    expect(() => denyByDefaultSerializer.serialize(req([{ kind: "tool_result", text: "S-4F2A", data: "D2", approval: { field: "f", purpose: "other" } }]))).toThrow(OutboundDenied);
    expect(() => denyByDefaultSerializer.serialize(req([{ kind: "tool_result", text: "S-4F2A", data: "D2", approval: { field: "", purpose: "assistant_turn" } }]))).toThrow(OutboundDenied);
    expect(denyByDefaultSerializer.serialize(req([{ kind: "tool_result", text: "S-4F2A", data: "D2", approval: { field: "students[].pending", purpose: "assistant_turn" } }])).parts).toHaveLength(1);
  });
  it("denies unclassified parts and never returns a partial request", () => {
    expect(() => denyByDefaultSerializer.serialize(req([{ kind: "user", text: "ok", data: "D0" }, { kind: "user", text: "?", data: undefined }]))).toThrow(/unclassified/);
    expect(() => denyByDefaultSerializer.serialize(req([{ kind: "bogus" as never, text: "x", data: "D0" }]))).toThrow(OutboundDenied);
  });
});

describe("lineage and cumulative effects", () => {
  it("merges to the worst label and highest data class", () => {
    const m = mergeLineage(CLEAN, { label: "semi", data: "D1", from: ["b"] }, { label: "untrusted", data: "D2", from: ["a", "b"] });
    expect(m).toEqual({ label: "untrusted", data: "D2", from: ["a", "b"] });
    expect(mergeLineage()).toEqual({ label: "trusted", data: "D0", from: [] });
  });
  it("a result inherits input lineage (reader-influenced choice stays influenced)", () => {
    const t = stubTool();
    const l = lineageOf(t, [{ label: "untrusted", data: "D0", from: ["src_1"] }]);
    expect(l.label).toBe("untrusted");
    expect(l.from).toContain("src_1");
    expect(lineageOf(t).label).toBe("trusted");
  });
  it("ledger accumulates and never forgets", () => {
    let l = emptyLedger();
    l = recordEffect(l, "read_untrusted", { label: "untrusted", data: "D0", from: [] });
    l = recordEffect(l, "compute", CLEAN);
    expect(l.sawUntrusted).toBe(true);
    expect(l.influenced).toBe(true);
    expect(l.counts.read_untrusted).toBe(1);
    expect(l.counts.compute).toBe(1);
    l = recordEffect(l, "read_own", { label: "trusted", data: "D2", from: [] });
    expect(l.heldPrivate).toBe(true);
    expect(l.sawUntrusted).toBe(true);
  });
});

describe("budgets, deadlines", () => {
  it("reserve is pure and reports every exceeded key", () => {
    const b = bigBudget();
    const ok = reserve(b, { modelCalls: 2, wallMs: 1000 });
    expect(ok.ok && ok.left.modelCalls).toBe(98);
    expect(b.modelCalls).toBe(100);
    const bad = reserve({ ...b, proCalls: 0, webCalls: 1 }, { proCalls: 1, webCalls: 2 });
    expect(bad).toEqual({ ok: false, exceeded: ["proCalls", "webCalls"] });
  });
  it("deadline and cancellation", () => {
    const ac = new AbortController();
    const d = { at: 1000, signal: ac.signal };
    expect(isCancelled(d, 999)).toBe(false);
    expect(isCancelled(d, 1000)).toBe(true);
    expect(msLeft(d, 400)).toBe(600);
    expect(msLeft(d, 5000)).toBe(0);
    ac.abort();
    expect(isCancelled(d, 0)).toBe(true);
    expect(isCancelled(fakeCtx().deadline, fakeCtx().now.getTime())).toBe(false);
  });
});

describe("artifact manifests", () => {
  const base = () => ({ artifactId: newArtifactId(), ownerActorId: AID, runId: newRunId(), purpose: "chat", sensitivity: "D1" as const, acl: { kind: "actors" as const, actorIds: [AID] }, tainted: false, requires: [], expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  it("accepts a normal manifest", () => {
    const m = ArtifactManifestSchema.parse(base());
    expect(manifestProblems(m)).toEqual([]);
  });
  it("refuses role-wide ACL for D2/D3, long-lived D3, and an owner outside the ACL", () => {
    const role = ArtifactManifestSchema.parse({ ...base(), sensitivity: "D2", acl: { kind: "role", role: "teacher" } });
    expect(manifestProblems(role)).toHaveLength(1);
    const long = ArtifactManifestSchema.parse({ ...base(), sensitivity: "D3", expiresAt: new Date(Date.now() + 3 * 86400_000).toISOString() });
    expect(manifestProblems(long)[0]).toMatch(/24 hours/);
    const other = ArtifactManifestSchema.parse({ ...base(), acl: { kind: "actors", actorIds: ["00000000-0000-4000-8000-000000000002"] } });
    expect(manifestProblems(other)[0]).toMatch(/owner/);
    expect(ArtifactManifestSchema.safeParse({ ...base(), sensitivity: "D9" }).success).toBe(false);
  });
});

describe("event envelope", () => {
  const e = (type: string, data: unknown, seq = 1) => ({ v: 1, runId: newRunId(), seq, at: new Date().toISOString(), type, data });
  it("parses each event type and rejects unknown types and bad data", () => {
    expect(HarnessEventSchema.safeParse(e("run.started", { purpose: "chat", mode: "chat" })).success).toBe(true);
    expect(HarnessEventSchema.safeParse(e("step.progress", { stepId: "s1", message: "x", pct: 50 })).success).toBe(true);
    expect(HarnessEventSchema.safeParse(e("run.cancelled", {})).success).toBe(true);
    expect(HarnessEventSchema.safeParse(e("run.exploded", {})).success).toBe(false);
    expect(HarnessEventSchema.safeParse(e("step.progress", { stepId: "s1", message: "x".repeat(501) })).success).toBe(false);
    expect(HarnessEventSchema.safeParse({ ...e("message", { text: "hi" }), seq: 0 }).success).toBe(false);
    expect(HarnessEventSchema.safeParse({ ...e("message", { text: "hi" }), v: 2 }).success).toBe(false);
  });
  it("SSE ids round-trip", () => {
    const ev = HarnessEventSchema.parse(e("message", { text: "hi" }, 7));
    expect(parseSseId(eventSseId(ev))).toEqual({ runId: ev.runId, seq: 7 });
    expect(parseSseId("garbage")).toBeNull();
  });
});
